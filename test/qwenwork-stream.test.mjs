import assert from 'node:assert/strict'
import test from 'node:test'

import { createQwenWorkChatClient, streamQwenWorkChat } from '../src/qwenwork/chat-shim.js'
import { safeMessage } from '../src/qwenwork/errors.js'

const MOCK_CREDENTIAL = {
  token: 'mock-token-value',
  refreshToken: 'mock-refresh-value',
  user: { id: 'u1', name: 'tester' },
  loginDeviceId: 'dev-1',
}

function makeSseResponse(frames, status = 200) {
  const encoder = new TextEncoder()
  const payload = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
}

function makeEnvelope(inner, extra = {}) {
  return {
    statusCodeValue: 200,
    headers: { 'X-Model-Name': 'qwen-test' },
    body: JSON.stringify(inner),
    ...extra,
  }
}

function makeMockSignerFactory(signCalls) {
  let disposed = 0
  return {
    get disposed() {
      return disposed
    },
    async factory() {
      return {
        signInferRequest(bodyJson, meta) {
          const seq = signCalls.length + 1
          signCalls.push({ seq, bodyJson, meta })
          return {
            url: 'https://mock.qwenwork.local/algo/api/v1/infer',
            headers: {
              'content-type': 'application/json',
              'x-sign-seq': String(seq),
            },
            body: bodyJson,
          }
        },
        dispose() {
          disposed += 1
        },
      }
    },
  }
}

test('safeMessage redacts JWT, Bearer, and secret query parameters', () => {
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signature_part_123'
  const raw = new Error(
    `auth failed for ${fakeJwt}, header Bearer my-secret.token+abc==, url https://x.local/cb?token=abc123&refresh_token=ref456&secret=s3cr3t&ok=1`,
  )
  const sanitized = safeMessage(raw)

  assert.equal(sanitized.includes(fakeJwt), false)
  assert.match(sanitized, /\[redacted token\]/)
  assert.equal(sanitized.includes('my-secret.token+abc=='), false)
  assert.match(sanitized, /Bearer \[redacted\]/)
  assert.equal(sanitized.includes('abc123'), false)
  assert.equal(sanitized.includes('ref456'), false)
  assert.equal(sanitized.includes('s3cr3t'), false)
  assert.match(sanitized, /token=\[redacted\]/)
  assert.match(sanitized, /refresh_token=\[redacted\]/)
  assert.match(sanitized, /secret=\[redacted\]/)
  assert.match(sanitized, /ok=1/)

  const long = safeMessage('x'.repeat(800))
  assert.equal(long.length, 500)
})

test('streamQwenWorkChat yields text, reasoning, tool_calls, and trailing usage in-process', async () => {
  const signCalls = []
  const signer = makeMockSignerFactory(signCalls)
  const frames = [
    makeEnvelope({
      choices: [{ delta: { reasoning_content: '先想一下' } }],
    }),
    makeEnvelope({
      choices: [{ delta: { content: '你好，' } }],
    }),
    makeEnvelope({
      choices: [{
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'get_time', arguments: '{}' },
          }],
        },
      }],
    }),
    makeEnvelope({
      choices: [{ delta: {}, finish_reason: 'stop' }],
    }),
    makeEnvelope({
      choices: [{ delta: {} }],
      raw_usage: {
        data: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          prompt_tokens_details: { cached_tokens: 2 },
        },
      },
    }),
  ]

  const chunks = []
  for await (const chunk of streamQwenWorkChat(
    {
      model: 'pro',
      messages: [{ role: 'user', content: 'hi' }],
    },
    {
      credential: MOCK_CREDENTIAL,
      endpoint: 'https://mock.qwenwork.local',
      signerFactory: signer.factory,
      fetchImpl: async () => makeSseResponse(frames),
    },
  )) {
    chunks.push(chunk)
  }

  assert.equal(signCalls.length, 1)
  assert.equal(signer.disposed, 1)
  assert.equal(chunks.length, 5)

  assert.equal(chunks[0].choices[0].delta.reasoning_content, '先想一下')
  assert.equal(chunks[1].choices[0].delta.content, '你好，')
  assert.deepEqual(chunks[2].choices[0].delta.tool_calls[0].function, { name: 'get_time', arguments: '{}' })
  // stop with emitted tool_calls is normalized to tool_calls
  assert.equal(chunks[3].choices[0].finish_reason, 'tool_calls')
  assert.deepEqual(chunks[4].choices, [])
  assert.deepEqual(chunks[4].usage, {
    prompt_tokens: 10,
    completion_tokens: 5,
    total_tokens: 15,
    prompt_tokens_details: { cached_tokens: 2 },
  })
})

test('streamQwenWorkChat retries 502 with fresh signature and succeeds', async () => {
  const signCalls = []
  const signer = makeMockSignerFactory(signCalls)
  const seenSignSeqs = []
  let callCount = 0

  const fetchImpl = async (_url, init) => {
    callCount += 1
    seenSignSeqs.push(init.headers['x-sign-seq'])
    if (callCount === 1) {
      return new Response(JSON.stringify({ code: '502', message: 'bad gateway' }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      })
    }
    return makeSseResponse([
      makeEnvelope({ choices: [{ delta: { content: '重试成功' } }] }),
      makeEnvelope({
        choices: [{ delta: {}, finish_reason: 'stop' }],
        raw_usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }),
    ])
  }

  const chunks = []
  for await (const chunk of streamQwenWorkChat(
    {
      model: 'pro',
      messages: [{ role: 'user', content: 'ping' }],
    },
    {
      credential: MOCK_CREDENTIAL,
      endpoint: 'https://mock.qwenwork.local',
      signerFactory: signer.factory,
      fetchImpl,
      retryBaseDelayMs: 1,
    },
  )) {
    chunks.push(chunk)
  }

  assert.equal(callCount, 2)
  assert.equal(signCalls.length, 2)
  assert.deepEqual(seenSignSeqs, ['1', '2'])
  assert.equal(chunks[0].choices[0].delta.content, '重试成功')
  assert.equal(chunks[1].choices[0].finish_reason, 'stop')
  assert.deepEqual(chunks[1].usage, {
    prompt_tokens: 3,
    completion_tokens: 4,
    total_tokens: 7,
  })
  // usage already emitted on finish frame must not be duplicated
  assert.equal(chunks.length, 2)
})

test('streamQwenWorkChat does not retry HTTP 400 and exposes structured error', async () => {
  const signCalls = []
  const signer = makeMockSignerFactory(signCalls)
  let callCount = 0

  const fetchImpl = async () => {
    callCount += 1
    return new Response(
      JSON.stringify({
        code: '100400',
        message: 'Failed to convert request',
      }),
      {
        status: 400,
        headers: { 'content-type': 'application/json' },
      },
    )
  }

  await assert.rejects(
    async () => {
      const iter = streamQwenWorkChat(
        {
          model: 'pro',
          messages: [{ role: 'user', content: 'bad' }],
        },
        {
          credential: MOCK_CREDENTIAL,
          endpoint: 'https://mock.qwenwork.local',
          signerFactory: signer.factory,
          fetchImpl,
          retryBaseDelayMs: 1,
        },
      )
      for await (const _chunk of iter) {
        // consume
      }
    },
    error => {
      assert.equal(error.status, 400)
      assert.equal(error.code, 'INVALID_REQUEST')
      assert.equal(error.errorType, 'api_error')
      assert.match(error.message, /100400/)
      assert.match(error.message, /Failed to convert request/)
      return true
    },
  )

  assert.equal(callCount, 1)
  assert.equal(signCalls.length, 1)
  assert.equal(signer.disposed, 1)
})

test('createQwenWorkChatClient reuses signer session for same token and resets on dispose', async () => {
  const signCalls = []
  let factoryCalls = 0
  let disposed = 0
  const client = createQwenWorkChatClient({
    getCredential: async () => MOCK_CREDENTIAL,
    endpoint: 'https://mock.qwenwork.local',
    signerFactory: async () => {
      factoryCalls += 1
      return {
        signInferRequest(bodyJson, meta) {
          signCalls.push({ bodyJson, meta })
          return {
            url: 'https://mock.qwenwork.local/algo/api/v1/infer',
            headers: { 'content-type': 'application/json' },
            body: bodyJson,
          }
        },
        dispose() {
          disposed += 1
        },
      }
    },
    fetchImpl: async () => makeSseResponse([
      makeEnvelope({ choices: [{ delta: { content: 'ok' } }] }),
      makeEnvelope({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    ]),
  })

  for (let i = 0; i < 2; i += 1) {
    const out = []
    for await (const chunk of client.stream({
      model: 'pro',
      messages: [{ role: 'user', content: `hi-${i}` }],
    })) {
      out.push(chunk)
    }
    assert.equal(out[0].choices[0].delta.content, 'ok')
  }

  assert.equal(factoryCalls, 1)
  assert.equal(signCalls.length, 2)
  client.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(disposed, 1)
})
