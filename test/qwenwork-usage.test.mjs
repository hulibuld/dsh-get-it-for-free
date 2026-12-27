import assert from 'node:assert/strict'
import test from 'node:test'

import { streamQwenWorkChat } from '../src/qwenwork/chat-shim.js'
import { parseQwenWorkFrame, parseRawUsage } from '../src/qwenwork/sse.js'
import { mapUsage, readStream } from '../src/stream.js'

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

async function mockSignerFactory() {
  return {
    signInferRequest(bodyJson) {
      return {
        url: 'https://mock.qwenwork.local/algo/api/v1/infer',
        headers: { 'content-type': 'application/json' },
        body: bodyJson,
      }
    },
    dispose() {},
  }
}

test('parses trailing usage-only frame with empty choices and inner.usage (#16)', async () => {
  const frames = [
    makeEnvelope({ choices: [{ delta: { content: '完成' } }] }),
    makeEnvelope({
      choices: [{ delta: {}, finish_reason: 'stop' }],
      raw_usage: {},
    }),
    makeEnvelope({
      choices: [],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 45,
        total_tokens: 165,
        prompt_tokens_details: { cached_tokens: 20 },
        completion_tokens_details: { reasoning_tokens: 15 },
      },
    }),
    // trailing zeroed placeholder must not clobber real usage
    makeEnvelope({
      choices: [],
      raw_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    }),
  ]

  async function* serialize() {
    for await (const chunk of streamQwenWorkChat(
      { model: 'pro', messages: [{ role: 'user', content: 'test usage' }] },
      {
        credential: MOCK_CREDENTIAL,
        endpoint: 'https://mock.qwenwork.local',
        signerFactory: mockSignerFactory,
        fetchImpl: async () => makeSseResponse(frames),
      },
    )) {
      yield JSON.stringify(chunk)
    }
  }

  const iter = readStream(serialize(), 'chat', new Map(), () => Date.now(), {})
  let step = await iter.next()
  while (!step.done) step = await iter.next()
  const outcome = step.value

  assert.equal(outcome.sawUsage, true)
  assert.deepEqual(outcome.usage, {
    inputTokens: 100,
    outputTokens: 45,
    cacheReadTokens: 20,
    reasoningTokens: 15,
    totalTokens: 165,
  })
})

test('parseQwenWorkFrame handles outer.usage, stringified raw_usage, and total_tokens-only mapUsage (#16)', () => {
  const outerUsageFrame = parseQwenWorkFrame(JSON.stringify({
    statusCodeValue: 200,
    body: '',
    usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 },
  }))
  assert.equal(outerUsageFrame.kind, 'chunk')
  assert.deepEqual(outerUsageFrame.rawUsage, {
    prompt_tokens: 30,
    completion_tokens: 12,
    total_tokens: 42,
  })

  const stringified = parseRawUsage(JSON.stringify({
    data: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
  }))
  assert.deepEqual(stringified, { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 })

  assert.deepEqual(mapUsage({ total_tokens: 99 }), {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 99,
  })
})
