import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCapy } from '../src/capy/provider.js'
import { createConcurrencyQueue } from '../src/capy/turn.js'
import { deepSeekHashV1, keccak256Variant, solvePowChallenge } from '../src/deepseek-web/pow.js'
import { createDeepSeekWeb } from '../src/deepseek-web/provider.js'
import { createDeepSeekWebSession, unwrapDeepSeekToken } from '../src/deepseek-web/session.js'
import { parseDeepSeekWebSse } from '../src/deepseek-web/stream.js'
import { cookieHeaderFor } from '../src/sdk/cdp-capture.js'

function streamFromStrings(chunks) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c))
      controller.close()
    },
  })
}

test('keccak256Variant(startRound=0) matches Node native SHA3-256 bit-for-bit', () => {
  for (const sample of ['', 'abc', 'hello deepseek', 'x'.repeat(200)]) {
    const expected = createHash('sha3-256').update(sample).digest('hex')
    const actual = keccak256Variant(sample, 0).toString('hex')
    assert.equal(actual, expected)
  }
})

test('solvePowChallenge solves DeepSeekHashV1 natively without WASM', () => {
  const salt = 's1_test_salt'
  const expireAt = 1783681627181
  const secretNonce = 37
  const targetHex = deepSeekHashV1(`${salt}_${expireAt}_${secretNonce}`).toString('hex')
  const encoded = solvePowChallenge({
    algorithm: 'DeepSeekHashV1',
    challenge: targetHex,
    salt,
    difficulty: 500,
    expire_at: expireAt,
    signature: 'sig-v1',
    target_path: '/api/v0/chat/completion',
  })
  const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
  assert.equal(decoded.answer, secretNonce)
  assert.equal(decoded.algorithm, 'DeepSeekHashV1')
  assert.equal(decoded.challenge, targetHex)
})

test('parseDeepSeekWebSse handles OpenAI delta, response/fragments, bare continuations, and biz_code errors', async () => {
  const sse = [
    'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"THINK","content":"think 1"}]}\n\n',
    'data: {"v":" think 2"}\n\n',
    'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"SEARCH","results":[{"title":"Doc","url":"https://example.org/doc","snippet":"summary"}]}]}\n\n',
    'data: {"p":"response/fragments","o":"APPEND","v":[{"type":"RESPONSE","content":"hello "}]}\n\n',
    'data: {"o":"APPEND","v":"world"}\n\n',
    'data: [DONE]\n\n',
  ]
  const events = []
  for await (const ev of parseDeepSeekWebSse(streamFromStrings(sse))) {
    events.push(ev)
  }
  assert.deepEqual(events[0], { type: 'reasoning-delta', text: 'think 1' })
  assert.deepEqual(events[1], { type: 'reasoning-delta', text: ' think 2' })
  assert.equal(events[2].type, 'search-sources')
  assert.equal(events[2].sources[0].url, 'https://example.org/doc')
  assert.deepEqual(events[3], { type: 'text-delta', text: 'hello ' })
  assert.deepEqual(events[4], { type: 'text-delta', text: 'world' })

  await assert.rejects(async () => {
    for await (const _ of parseDeepSeekWebSse(streamFromStrings(['data: {"data":{"biz_code":40002,"biz_msg":"Missing Token"}}\n\n']))) {
      // consume
    }
  }, /40002/)
})

test('solvePowChallenge rejects unknown algorithms and unwrapDeepSeekToken rejects anonymous null placeholders', () => {
  assert.throws(() => solvePowChallenge({ algorithm: 'UnknownAlgo' }), /暂不支持/)
  assert.equal(unwrapDeepSeekToken('{"value":"tok_123"}'), 'tok_123')
  assert.equal(unwrapDeepSeekToken('Bearer tok_456'), 'tok_456')
  assert.equal(unwrapDeepSeekToken('{"value":null,"__version":"0"}'), '')
  assert.equal(unwrapDeepSeekToken('{"value":"","__version":"0"}'), '')
  assert.equal(unwrapDeepSeekToken('null'), '')
  assert.equal(unwrapDeepSeekToken('{}'), '')
})

test('Capy and DeepSeek Web adapters expose all DSH-required host methods including prepareCall', () => {
  const required = [
    'providerInfo',
    'providerRetryPolicy',
    'imageRequestPricing',
    'imageRequestTarget',
    'listModels',
    'resolveModel',
    'prepareCall',
    'stream',
  ]
  const capy = createCapy({ env: {} })
  const ds = createDeepSeekWeb({ env: {} })
  try {
    for (const method of required) {
      assert.equal(typeof capy.adapter[method], 'function', `capy.adapter missing ${method}`)
      assert.equal(typeof ds.adapter[method], 'function', `deepseekWeb.adapter missing ${method}`)
    }
  } finally {
    void capy.dispose()
    void ds.dispose()
  }
})

test('concurrency semaphore holds slot until explicit release across stream lifecycle', async () => {
  const queue = createConcurrencyQueue(1)
  const order = []
  const release1 = await queue.acquire()
  order.push('acquired-1')
  const second = queue.acquire().then(rel => {
    order.push('acquired-2')
    rel()
  })
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(order, ['acquired-1'])
  release1()
  await second
  assert.deepEqual(order, ['acquired-1', 'acquired-2'])
})

test('cookieHeaderFor matches parent-domain cookies for subdomains and rejects unrelated suffixes', () => {
  const cookies = [
    { name: 'ds_session_id', value: 's1', domain: '.example.com' },
    { name: 'chat_pref', value: 'p1', domain: 'chat.example.com' },
    { name: 'evil', value: 'bad', domain: 'other-example.com' },
    { name: 'other', value: 'no', domain: 'example.org' },
  ]
  const header = cookieHeaderFor(cookies, 'chat.example.com')
  assert.equal(header, 'ds_session_id=s1; chat_pref=p1')
})

test('parseDeepSeekWebSse ignores response/status FINISHED and SEARCH content while unfolding BATCH patches', async () => {
  const sse = [
    `data: ${JSON.stringify({ p: 'response', o: 'BATCH', v: [
      { p: 'fragments', o: 'APPEND', v: [{ type: 'SEARCH', content: 'internal search note', results: [{ title: 'A', url: '/doc/a', snippet: 'S' }] }] },
      { p: 'fragments', o: 'APPEND', v: [{ type: 'RESPONSE', content: 'ok' }] },
    ] })}\n\n`,
    'data: {"p":"response/status","o":"SET","v":"WIP"}\n\n',
    'data: {"v":"FINISHED"}\n\n',
    'data: [DONE]\n\n',
  ]
  const events = []
  for await (const ev of parseDeepSeekWebSse(streamFromStrings(sse))) {
    events.push(ev)
  }
  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'search-sources')
  assert.equal(events[0].sources[0].url, '/doc/a')
  assert.deepEqual(events[1], { type: 'text-delta', text: 'ok' })
})

test('verifyCredentials rejects HTTP 200 HTML WAF challenge pages', async () => {
  const session = createDeepSeekWebSession({
    env: {},
    fetchImpl: async () => new Response('<html><body>Just a moment...</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  })
  await assert.rejects(
    () => session.verifyCredentials({ token: 'tok_waf_test' }),
    err => err instanceof Error && !err.authFailed && /非 JSON/.test(err.message),
  )
})

test('createChatSession sends agent:chat with web headers and handles multiple envelope shapes', async () => {
  const seen = []
  const env = { DSH_GET_IT_FOR_FREE_DATA_DIR: `/tmp/dsh-ds-test-${Date.now()}` }
  const session = createDeepSeekWebSession({
    env,
    fetchImpl: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body), headers: init.headers })
      return new Response(JSON.stringify({ biz_code: 0, biz_data: { chat_session_id: 'sess_abc_123' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  session.writeStore({ token: 'tok_live_test' })
  const id = await session.createChatSession()
  assert.equal(id, 'sess_abc_123')
  assert.deepEqual(seen[0].body, { agent: 'chat' })
  assert.equal(seen[0].headers['x-app-version'], '20241129.1')
})
