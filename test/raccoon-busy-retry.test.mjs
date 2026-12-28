import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 只加载打包产物中的 RaccoonAdapter：宿主服务与其余渠道依赖全部替身化。
const tmpHome = mkdtempSync(path.join(tmpdir(), 'raccoon-busy-'))
const previousHome = process.env.HOME
process.env.HOME = tmpHome
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packPath = realpathSync(path.join(root, 'vendor/channel-pack/pack.js'))
const packUrl = pathToFileURL(packPath).href
const llmStub = `
export class LlmError extends Error { constructor(message, code) { super(message); this.code = code; } }
export class LlmAdapter {}
export const attributionHeaders = () => ({});
export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED';
export const QUOTA_EXCEEDED_CODE = 'QUOTA_EXCEEDED';
export const EMPTY_RESPONSE_CODE = 'EMPTY_RESPONSE';
export const isContextWindowExceededError = () => false;
export const isQuotaExceededError = () => false;
export const createUserMessage = (m) => m;
export const ReasoningEffortId = (v) => v;
export const ToolCallId = (v) => v;
`
const schemaStub = `
function mk() {
  const fn = function () { return mk(); };
  return new Proxy(fn, { get(_t, k) { if (k === 'then' || k === Symbol.toPrimitive) return undefined; if (k === 'toString') return () => ''; return mk(); }, apply() { return mk(); }, construct() { return mk(); } });
}
export default mk();
`
const stubs = {
  '@deepseek-ai/dsh-llm': llmStub,
  '@deepseek-ai/dsh-credentials': 'export const credentialRef = (x) => x;',
  '@deepseek-ai/cordis': 'export class Service { constructor(ctx, name) { this.ctx = ctx; this.name = name; } }',
  '@deepseek-ai/schemastery': schemaStub,
}
const dataUrls = new Map(Object.entries(stubs).map(([name, src]) => [name, `data:text/javascript;base64,${Buffer.from(src).toString('base64')}`]))
registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = dataUrls.get(specifier)
    if (url !== undefined) return { url, shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === packUrl) {
      const extra = '\nexport { RaccoonAdapter, resolveRaccoonBusyRetries };\n'
      return { format: 'module', source: readFileSync(packPath, 'utf8') + extra, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})
const { RaccoonAdapter, resolveRaccoonBusyRetries } = await import(packUrl)

after(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
})

const MODEL = 'sn-qwen4-max'
const cred = (token) => ({ access_token: token, expires_at: Date.now() + 3600000 })
const busy = () => new Response(JSON.stringify({
  error: { message: '当前使用人数较多，请稍后再试', type: 'rate_limit_error', code: 429 },
}), { status: 429, headers: { 'content-type': 'application/json' } })
const quota = () => new Response(JSON.stringify({
  error: { message: '积分不足', code: '402' },
}), { status: 402, headers: { 'content-type': 'application/json' } })
const serverError = () => new Response(JSON.stringify({
  error: { message: 'internal error', code: 500 },
}), { status: 500, headers: { 'content-type': 'application/json' } })
const okSse = () => new Response(
  'data: {"id":"t","choices":[{"delta":{"role":"assistant","content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
)

function setup(responder, tokens = ['tok-a']) {
  const accounts = tokens.map((token, index) => ({ id: String.fromCharCode(97 + index), token }))
  const requests = []
  const updates = []
  const fetchImpl = async (url, init) => {
    const authorization = new Headers(init?.headers).get('authorization')
    const token = String(authorization || '').replace(/^Bearer\s+/i, '')
    requests.push({ url, token })
    return responder(token, requests.length)
  }
  const accountPool = {
    async findAccountIdByCredential(_provider, token) {
      return accounts.find((account) => account.token === token)?.id
    },
    async updateModelRateLimit(accountId, modelId, until) {
      updates.push({ accountId, modelId, until })
    },
  }
  const adapter = new RaccoonAdapter({
    product: {
      id: 'raccoon',
      displayName: 'Raccoon',
      apiBase: 'https://example.invalid',
      llmApiPrefix: '/api',
      clientPlatform: 'web',
      fallbackModels: [{ id: MODEL, name: MODEL, contextWindow: 100000, maxTokens: 4096, supportsImage: false }],
    },
    fetchImpl,
    accountPool,
    async resolveCredential() { return cred(accounts[0].token) },
    async refresh() { return undefined },
    async nextAccount(_model, tried) {
      const account = accounts.find((item) => !tried.has(item.id))
      return account ? { accountId: account.id, credential: cred(account.token) } : undefined
    },
  })
  return { adapter, requests, updates }
}

async function collect(adapter, signal) {
  const chunks = []
  for await (const chunk of adapter.stream({
    model: MODEL,
    messages: [{ role: 'user', content: 'Reply with exactly OK.' }],
    maxTokens: 16,
    ...(signal ? { signal } : {}),
  })) chunks.push(chunk)
  return chunks
}

function withBusyRetries(t, value) {
  const saved = process.env.DSH_RACCOON_BUSY_RETRIES
  if (value === undefined) delete process.env.DSH_RACCOON_BUSY_RETRIES
  else process.env.DSH_RACCOON_BUSY_RETRIES = value
  t.after(() => {
    if (saved === undefined) delete process.env.DSH_RACCOON_BUSY_RETRIES
    else process.env.DSH_RACCOON_BUSY_RETRIES = saved
  })
}

test('Raccoon 忙碌重试预算：默认 5、可禁用、限制在 0..10', () => {
  const saved = process.env.DSH_RACCOON_BUSY_RETRIES
  try {
    delete process.env.DSH_RACCOON_BUSY_RETRIES
    assert.equal(resolveRaccoonBusyRetries(), 5)
    for (const [raw, expected] of [['0', 0], ['2', 2], ['2.9', 2], ['99', 10], ['-1', 5], ['nope', 5]]) {
      process.env.DSH_RACCOON_BUSY_RETRIES = raw
      assert.equal(resolveRaccoonBusyRetries(), expected, `env=${raw}`)
    }
  } finally {
    if (saved === undefined) delete process.env.DSH_RACCOON_BUSY_RETRIES
    else process.env.DSH_RACCOON_BUSY_RETRIES = saved
  }
})

test('单账号短暂 429：退避后重试成功，不写冷却', async (t) => {
  withBusyRetries(t, undefined)
  const { adapter, requests, updates } = setup((_token, index) => index === 1 ? busy() : okSse())
  const started = Date.now()
  const chunks = await collect(adapter)
  const elapsed = Date.now() - started
  assert.deepEqual(requests.map((request) => request.token), ['tok-a', 'tok-a'])
  assert.equal(updates.length, 0, '429 busy 不应写冷却')
  assert.ok(elapsed >= 400 && elapsed < 2500, `退避应约 500–749ms，实际 ${elapsed}ms`)
  assert.ok(JSON.stringify(chunks).includes('OK'))
})

test('多账号遇到 429：先轮转未试账号，不等待也不写冷却', async (t) => {
  withBusyRetries(t, undefined)
  const { adapter, requests, updates } = setup((token) => token === 'tok-a' ? busy() : okSse(), ['tok-a', 'tok-b'])
  const started = Date.now()
  const chunks = await collect(adapter)
  const elapsed = Date.now() - started
  assert.deepEqual(requests.map((request) => request.token), ['tok-a', 'tok-b'])
  assert.equal(updates.length, 0)
  assert.ok(elapsed < 500, `有备用账号时不应退避，实际 ${elapsed}ms`)
  assert.ok(JSON.stringify(chunks).includes('OK'))
})

test('402 积分不足：仍冷却该账号至次日并切换下一号', async (t) => {
  withBusyRetries(t, '0')
  const { adapter, requests, updates } = setup((token) => token === 'tok-a' ? quota() : okSse(), ['tok-a', 'tok-b'])
  const chunks = await collect(adapter)
  assert.deepEqual(requests.map((request) => request.token), ['tok-a', 'tok-b'])
  assert.equal(updates.length, 1)
  assert.equal(updates[0].accountId, 'a')
  assert.equal(updates[0].modelId, MODEL)
  const remaining = updates[0].until - Date.now()
  assert.ok(remaining > 0 && remaining <= 25 * 3600 * 1000, '冷却应到次日 UTC+8 零点')
  assert.ok(JSON.stringify(chunks).includes('OK'))
})

test('持续 429：退避预算耗尽抛 RATE_LIMIT，不写任何持久冷却', async (t) => {
  withBusyRetries(t, '1')
  const { adapter, requests, updates } = setup(() => busy())
  const started = Date.now()
  let error
  try { await collect(adapter) } catch (caught) { error = caught }
  const elapsed = Date.now() - started
  assert.ok(error, '应抛错')
  assert.equal(error.code, 'RATE_LIMIT', `${error.code}: ${error.message}`)
  assert.deepEqual(requests.map((request) => request.token), ['tok-a', 'tok-a'])
  assert.equal(updates.length, 0)
  assert.ok(elapsed >= 400 && elapsed < 2500, `只等一次退避，实际 ${elapsed}ms`)
})

test('退避等待期间 abort：立即结束、不再发请求、不写冷却', async (t) => {
  withBusyRetries(t, '5')
  const { adapter, requests, updates } = setup(() => busy())
  const controller = new AbortController()
  const abortTimer = setTimeout(() => controller.abort(new Error('user stop')), 100)
  const started = Date.now()
  let error
  try { await collect(adapter, controller.signal) } catch (caught) { error = caught }
  clearTimeout(abortTimer)
  const elapsed = Date.now() - started
  assert.ok(error, '应抛错')
  assert.equal(error.code, 'RATE_LIMIT')
  assert.ok(elapsed >= 80 && elapsed < 1500, `abort 后应迅速退出，实际 ${elapsed}ms`)
  assert.equal(requests.length, 1, 'abort 后不应进入下一轮请求')
  assert.equal(updates.length, 0)
})

test('预算设 0：首轮失败即抛 RATE_LIMIT，不等待、不写冷却', async (t) => {
  withBusyRetries(t, '0')
  const { adapter, requests, updates } = setup(() => busy())
  const started = Date.now()
  let error
  try { await collect(adapter) } catch (caught) { error = caught }
  const elapsed = Date.now() - started
  assert.ok(error)
  assert.equal(error.code, 'RATE_LIMIT')
  assert.equal(requests.length, 1)
  assert.equal(updates.length, 0)
  assert.ok(elapsed < 300, `禁用等待后不应退避，实际 ${elapsed}ms`)
})

test('普通 500：不轮转、不等待、不写冷却', async (t) => {
  withBusyRetries(t, undefined)
  const { adapter, requests, updates } = setup(() => serverError(), ['tok-a', 'tok-b'])
  const started = Date.now()
  let error
  try { await collect(adapter) } catch (caught) { error = caught }
  const elapsed = Date.now() - started
  assert.ok(error)
  assert.equal(error.code, 'SERVER', `${error.code}: ${error.message}`)
  assert.equal(requests.length, 1)
  assert.equal(updates.length, 0)
  assert.ok(elapsed < 300, `非限流不应等待，实际 ${elapsed}ms`)
})
