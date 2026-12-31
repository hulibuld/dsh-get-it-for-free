#!/usr/bin/env node
// t77 · 离线回归探针：Buddy 图片请求投影 / 错误码映射；TRAE 4011 退避与 reasoning-only 恢复
//
// 全部离线：fetchImpl、readImage、readImageRequest、accountPool 都是注入的桩。
// 运行：node scripts/probes/t77_buddy_images_and_trae_recovery.mjs

import { readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const tmpHome = mkdtempSync(path.join(tmpdir(), 't77-'))
process.env.HOME = tmpHome
// t77 asserts legacy llm_utils_chat plaintext JSON/SSE recovery; agent-v5 is covered in test/trae-v5.test.mjs
process.env.DSH_TRAE_V5 = '0'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const packPath = realpathSync(path.join(root, 'vendor/channel-pack/pack.js'))
const packUrl = pathToFileURL(packPath).href

const llmStub = `
export class LlmError extends Error { constructor(message, code, options) { super(message); this.code = code; this.failure = { message, code, ...(options?.status ? { status: options.status } : {}) }; this.status = options?.status; } }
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
  return new Proxy(fn, {
    get(_t, k) { if (k === 'then' || k === Symbol.toPrimitive) return undefined; if (k === 'toString') return () => ''; return mk(); },
    apply() { return mk(); },
    construct() { return mk(); },
  });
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
      const extra = '\nexport { BuddyAdapter, TraeAdapter, CODEBUDDY, requestImageTargetFor, projectRequestImage, httpErrorCode2, classifyTraeError, traeSoftRateCooldownMs, lowerTraeEffort, traeStreamErrorMessage };\n'
      return { format: 'module', source: readFileSync(packPath, 'utf8') + extra, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

let failed = 0
let passed = 0
const check = (name, ok, detail = '') => {
  if (ok) passed += 1
  else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`)
}
const { BuddyAdapter, TraeAdapter, CODEBUDDY, requestImageTargetFor, httpErrorCode2, classifyTraeError, traeSoftRateCooldownMs, lowerTraeEffort, traeStreamErrorMessage } = await import(packUrl)

// ─────────────────────────────────────────────────────────────────────────────
// ① 图片请求目标：字段名必须符合 dsh-attachment-local 0.3 的 validateTarget
// ─────────────────────────────────────────────────────────────────────────────
const BIG = { width: 6536, height: 9600 }
{
  const t = requestImageTargetFor(BIG.width, BIG.height, 640000, 2 * 1024 * 1024)
  check('target 带 imageTargetBytes 字段（0.3 validateTarget 必填）', typeof t.imageTargetBytes === 'number' && t.imageTargetBytes > 0)
  check('target 带 maxImageBytes 且 >= imageTargetBytes', typeof t.maxImageBytes === 'number' && t.maxImageBytes >= t.imageTargetBytes)
  check('保留旧字段 maxBytes（旧宿主兼容）', t.maxBytes === t.imageTargetBytes)
  check('6536×9600 被压到 640k 像素预算内', t.width * t.height <= 640000 && t.width > 0 && t.height > 0, `${t.width}×${t.height}=${t.width * t.height}`)
  check('宽高比保持（误差 < 1%）', Math.abs(t.width / t.height - BIG.width / BIG.height) < 0.01, (t.width / t.height).toFixed(4))
  // 0.3 validateTarget 的规则：四个键都是正整数，且 imageTargetBytes <= maxImageBytes
  const viaHostRule = [t.width, t.height, t.maxImageBytes, t.imageTargetBytes].every((v) => Number.isInteger(v) && v > 0) && t.imageTargetBytes <= t.maxImageBytes
  check('按宿主 0.3 validateTarget 规则校验通过', viaHostRule)
}

// ─────────────────────────────────────────────────────────────────────────────
// ② BuddyAdapter：大图只发请求副本（小图），不回退原图 base64；投影失败时占位而非原图
// ─────────────────────────────────────────────────────────────────────────────
const ORIGINAL_BYTES = Buffer.alloc(1_481_382, 0xab) // 原图 1.48MB（真实对象大小）
const SMALL_BYTES = Buffer.from('SMALL-REQUEST-COPY-JPEG-BYTES')
function sseOk(text) {
  return 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'
}
function makeBuddy({ readImageRequest, readImage }) {
  const adapter = new BuddyAdapter({
    product: { ...CODEBUDDY, id: 'buddy', displayName: 'Buddy' },
    fetchImpl: async (_url, init) => {
      adapter._sent = init.body
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sseOk('ok'))); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    readImage,
    readImageRequest,
    resolveCredential: async () => ({ access_token: 'tok', user_id: 'u1', domain: 'copilot.tencent.com' }),
    refresh: async () => undefined,
    accountPool: undefined,
  })
  adapter.remoteModels = [{ id: 'deepseek-v4.1-flash', name: 'DS', supportsImage: true, contextWindow: 1e6, maxOutputTokens: 128000 }]
  adapter.remoteMeta = new Map(adapter.remoteModels.map((m) => [m.id, m]))
  return adapter
}
const bigRef = { attachmentId: 'sha256:big', mediaType: 'image/webp', width: BIG.width, height: BIG.height }
const bigMsg = { role: 'user', content: [{ type: 'text', text: '看这张图' }, { type: 'image', attachment: bigRef }] }
{
  const calls = []
  const adapter = makeBuddy({
    readImage: async () => { throw new Error('readImage(原图) 不应被调用') },
    readImageRequest: async (ref, target) => { calls.push({ ref, target }); return { data: SMALL_BYTES, mediaType: 'image/jpeg' } },
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [bigMsg], maxTokens: 32 })) chunks.push(c)
  const body = JSON.parse(adapter._sent)
  const bodyText = JSON.stringify(body)
  check('Buddy 调用了 readImageRequest（投影）', calls.length === 1)
  check('传给宿主的 target 是 0.3 字段名', calls[0]?.target?.imageTargetBytes === 2 * 1024 * 1024 && calls[0]?.target?.maxImageBytes === 2 * 1024 * 1024)
  check('请求体里是请求副本（小图 base64），不是原图', bodyText.includes(SMALL_BYTES.toString('base64')) && !bodyText.includes(ORIGINAL_BYTES.subarray(0, 64).toString('base64')))
  check('请求体不含 6536×9600 原始像素数据（原图从未被内联）', !bodyText.includes(ORIGINAL_BYTES.toString('base64').slice(0, 80)))
  check('图片消息仍是 image_url 部件', JSON.stringify(body).includes('data:image/jpeg;base64,'))
  check('流正常结束（finish）', chunks.some((c) => c.type === 'finish'))
  check('未被内联原图撑大（<64KB）', adapter._sent.length < 64000, `${adapter._sent.length} bytes`)
}
{
  // 投影失败：宿主 readImageRequest 抛错（模拟 validateTarget 拒绝）
  let originalRead = 0
  const adapter = makeBuddy({
    readImage: async () => { originalRead += 1; return { data: ORIGINAL_BYTES, mediaType: 'image/webp' } },
    readImageRequest: async () => { throw new Error('invalid image target') },
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [bigMsg], maxTokens: 32 })) chunks.push(c)
  const body = JSON.parse(adapter._sent)
  const bodyText = JSON.stringify(body)
  check('投影失败时不调用 readImage 回退原图', originalRead === 0, `readImage calls=${originalRead}`)
  check('投影失败时请求体不含原图 base64', !bodyText.includes(ORIGINAL_BYTES.toString('base64').slice(0, 80)) && !bodyText.includes('data:image/webp'))
  check('投影失败时用文本占位替代图片', bodyText.includes('request-size copy unavailable'))
  check('投影失败时不中断整个会话（仍有 finish）', chunks.some((c) => c.type === 'finish'))
}

// ─────────────────────────────────────────────────────────────────────────────
// ③ Buddy 错误码映射：11115/413101 → CONTEXT_WINDOW_EXCEEDED；11133/400101 → INVALID_REQUEST
// ─────────────────────────────────────────────────────────────────────────────
const body11115 = JSON.stringify({ code: 11115, msg: 'prompt is too long: 100001 tokens > 100000 maximum', extError: { code: '413101' } })
const body11115escaped = '{"code":11115,"msg":"prompt is too long: 100001 tokens \\u003e 100000 maximum","extError":{"code":"413101","message":"the request parameters were rejected by the model provider"}}'
const body11133 = JSON.stringify({ code: 11133, msg: 'Invalid request parameters', extError: { code: '400101', message: 'the request parameters were rejected by the model provider' } })
check('11115/413101 → CONTEXT_WINDOW_EXCEEDED', httpErrorCode2(400, body11115) === 'CONTEXT_WINDOW_EXCEEDED', httpErrorCode2(400, body11115))
check('11115（JSON 转义 \\u003e 形态）→ CONTEXT_WINDOW_EXCEEDED', httpErrorCode2(400, body11115escaped) === 'CONTEXT_WINDOW_EXCEEDED', httpErrorCode2(400, body11115escaped))
check('11133/400101 仍归 INVALID_REQUEST', httpErrorCode2(400, body11133) === 'INVALID_REQUEST', httpErrorCode2(400, body11133))
check('纯英文 prompt is too long ... > 仍识别', httpErrorCode2(400, 'prompt is too long: 150000 tokens > 100000 maximum') === 'CONTEXT_WINDOW_EXCEEDED')
check('429 仍 RATE_LIMIT', httpErrorCode2(429, '{}') === 'RATE_LIMIT')
check('500 仍 SERVER', httpErrorCode2(500, 'boom') === 'SERVER')

// ─────────────────────────────────────────────────────────────────────────────
// ④ TRAE 错误分类：4011/4017/3004 → soft-rate（即使文案含 quota 字样）；4008 → quota-exceeded
// ─────────────────────────────────────────────────────────────────────────────
check('纯文本 4011 → soft-rate', classifyTraeError(400, "We're sorry, your requests have exceeded the rate limit. Please wait and try again later. (code=4011)") === 'soft-rate')
check('JSON {"code":4011} → soft-rate', classifyTraeError(400, '{"code":4011,"message":"rate limit exceeded: quota per minute"}') === 'soft-rate')
check('4017 → soft-rate', classifyTraeError(400, '{"code":4017,"message":"temporarily restricted"}') === 'soft-rate')
check('3004 → soft-rate', classifyTraeError(400, '{"code":3004,"message":"shared queue is busy"}') === 'soft-rate')
check('4008 → quota-exceeded', classifyTraeError(400, '{"code":4008,"message":"Your requests have exceeded the quota."}') === 'quota-exceeded')
check('纯 429 → soft-rate', classifyTraeError(429, 'too many requests') === 'soft-rate')
check('1005+plan → hard-plan', classifyTraeError(400, '{"code":1005,"message":"current plan does not cover this model"}') === 'hard-plan')
check('4011 的冷却时长是 2 分钟而非 60 秒/1 小时', traeSoftRateCooldownMs(400, '(code=4011) rate limit', undefined) === 2 * 60 * 1000)
check('4011 带 Retry-After 时尊重上游给的秒数', traeSoftRateCooldownMs(429, '(code=4011)', 30000) === 30000)
check('流内 4011 的错误文案说明是限流、非积分/非登录', /限流/.test(traeStreamErrorMessage(4011, 'x', 'm')) && !/额度已用完/.test(traeStreamErrorMessage(4011, 'x', 'm')))

// ─────────────────────────────────────────────────────────────────────────────
// ⑤ TRAE 4011：同账号先短暂退避重试，成功后不再触达账号池轮换/冷却
// ─────────────────────────────────────────────────────────────────────────────
function traeSse(events) {
  return events.map(([name, data]) => `event:${name}\ndata:${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('')
}
const E4011 = traeSse([['error', { code: 4011, message: "We're sorry, your requests have exceeded the rate limit. Please wait and try again later." }]])
const EOK = traeSse([['output', { response: 'ok' }], ['done', { finish_reason: 'stop' }]])
const TRAE_CRED = { access_token: 'tok', refresh_token: 'r', expires_at: String(Date.UTC(2030, 0, 1)), uid: '2257778399777275', machine_id: '2154645497785437', device_id: '2154645497785437', enterprise_id: '' }
function makePool() {
  return {
    updated: [],
    async findAccountIdByCredential() { return 'acc-A' },
    async updateModelRateLimit(id, model, until) { this.updated.push({ id, model, until }) },
    async getAvailableAccount() { throw new Error('4011 同账号重试成功后不应轮换到其它账号') },
    rateLimitedUntilFor() { return 0 },
  }
}
{
  const pool = makePool()
  let sends = 0
  const adapter = new TraeAdapter({
    fetchImpl: async () => {
      sends += 1
      const status = sends === 1 ? 200 : 200
      const body = sends === 1 ? E4011 : EOK
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close() } }), { status, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    accountPool: pool,
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 32 })) chunks.push(c)
  check('4011 流内错误：同账号短暂退避后重试成功（2 次发送）', sends === 2, `sends=${sends}`)
  check('同账号重试成功 → 未轮换、未给账号写冷却', pool.updated.length === 0)
  check('重试成功后正常产出文本', chunks.some((c) => c.type === 'text-delta' && c.text === 'ok') && chunks.some((c) => c.type === 'finish'))
}
{
  // 4011 持续 → 同账号重试后轮换恰好 1 次，并最终以 RATE_LIMIT 而不是 QUOTA_EXCEEDED 收场
  const pool = {
    updated: [],
    rotates: 0,
    async findAccountIdByCredential() { return 'acc-A' },
    async updateModelRateLimit(id, model, until) { this.updated.push({ id, model, until }) },
    async getAvailableAccount() { this.rotates += 1; return null },
    rateLimitedUntilFor() { return Date.now() + 120000 },
  }
  let sends = 0
  const adapter = new TraeAdapter({
    fetchImpl: async () => {
      sends += 1
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(E4011)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    accountPool: pool,
  })
  let error
  try {
    for await (const _c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 32 })) { /* drain */ }
  } catch (e) { error = e }
  check('持续 4011：同账号先重试 2 次共 3 次发送', sends === 3, `sends=${sends}`)
  check('持续 4011：给当前账号写的是短冷却（约 2 分钟，不是 30–60 分钟）', pool.updated.length === 1 && pool.updated[0].until - Date.now() > 60_000 && pool.updated[0].until - Date.now() <= 120_500, pool.updated.map((u) => Math.round((u.until - Date.now()) / 1000) + 's').join(','))
  check('持续 4011：不把 4 个号全部拉黑，只轮换 1 个（池里没有别的可用号时立刻停止）', pool.rotates === 1, `rotates=${pool.rotates}`)
  check('持续 4011：最终错误是 RATE_LIMIT（可重试）而非 QUOTA_EXCEEDED（永久）', error?.code === 'RATE_LIMIT', `${error?.code}`)
  check('持续 4011：错误文案带恢复时间、不是裸 4011', /分钟后|分钟|限流/.test(error?.message ?? '') && error?.message.includes('code=4011'), (error?.message ?? '').slice(0, 120))
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑥ TRAE reasoning-only（16000 token 全是思考）→ 降档重试，且不把第一次的思考泄漏到可见流
// ─────────────────────────────────────────────────────────────────────────────
const EREASON16K = traeSse([
  ['output', { reasoning_content: '思考'.repeat(8000) }],
  ['token_usage', { prompt_tokens: 272000, completion_tokens: 16000, reasoning_tokens: 16000 }],
  ['done', { finish_reason: 'stop' }],
])
const EREASON_THEN_ANSWER = traeSse([
  ['output', { reasoning_content: '短思考' }],
  ['output', { response: '最终答案' }],
  ['done', { finish_reason: 'stop' }],
])
{
  // 第 1 次（extra_high）：只有 reasoning；第 2 次（high）：正常答案
  const bodies = []
  const adapter = new TraeAdapter({
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      const events = bodies.length === 1 ? EREASON16K : EREASON_THEN_ANSWER
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(events)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    accountPool: makePool(),
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', reasoningEffort: 'extra_high', messages: [{ role: 'user', content: [{ type: 'text', text: '写正文' }] }], maxTokens: 64000 })) chunks.push(c)
  check('reasoning-only：适配器自动重试（发送 2 次而非交给宿主报 EMPTY_RESPONSE）', bodies.length === 2, `sends=${bodies.length}`)
  check('第 1 次请求 reasoning_effort=extra_high', bodies[0]?.reasoning_effort === 'extra_high', String(bodies[0]?.reasoning_effort))
  check('第 1 次全是思考 → 第 2 次自动降档为 high', bodies[1]?.reasoning_effort === 'high', String(bodies[1]?.reasoning_effort))
  check('降档重试成功后正常产出最终答案', chunks.some((c) => c.type === 'text-delta' && c.text.includes('最终答案')) && chunks.some((c) => c.type === 'finish' && c.reason?.kind === 'stop'))
  const leakedLong = chunks.some((c) => c.type === 'reasoning-delta' && c.text.includes('思考思考思考思考'))
  check('第 1 次被丢弃的 16000-token 思考没有泄漏进可见流（不会出现两份思考）', !leakedLong)
  check('没有把 reasoning-only 当 EMPTY_RESPONSE 交给宿主', !chunks.some((c) => c.type === 'finish' && JSON.stringify(c.reason).includes('EMPTY_RESPONSE')))
}
{
  // 一直 reasoning-only → 有界重试（默认档 → medium → high …）后抛出可重试错误，不无限循环
  let sends = 0
  const efforts = []
  const adapter = new TraeAdapter({
    fetchImpl: async (_url, init) => {
      sends += 1
      efforts.push(JSON.parse(init.body).reasoning_effort)
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(EREASON16K)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    accountPool: makePool(),
  })
  let error
  try {
    for await (const _c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 64000 })) { /* drain */ }
  } catch (e) { error = e }
  check('持续 reasoning-only：重试有上界（1 次首发 + 2 次降档重试）', sends === 3, `sends=${sends}, efforts=${JSON.stringify(efforts)}`)
  check('持续 reasoning-only：每次递降一档（default→medium→high/ladder）', efforts[0] === undefined && efforts[1] !== undefined && efforts[2] !== efforts[1], JSON.stringify(efforts))
  check('持续 reasoning-only：最终以可重试 RATE_LIMIT 结束而不是死循环', error?.code === 'RATE_LIMIT', `${error?.code}`)
}
{
  // 正常带正文的响应：reasoning 仍会照常发出（只是等可见输出到了才一起发）
  const adapter = new TraeAdapter({
    fetchImpl: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(EREASON_THEN_ANSWER)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    accountPool: makePool(),
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 32 })) chunks.push(c)
  check('正常响应：reasoning 块和 text 块都会照常产出', chunks.some((c) => c.type === 'reasoning-delta' && c.text.includes('短思考')) && chunks.some((c) => c.type === 'text-delta' && c.text.includes('最终答案')))
  check('正常响应：只发送 1 次，不触发重试', chunks.filter((c) => c.type === 'finish').length === 1)
}
{
  // tool-call-only 响应：不能被误判为 reasoning-only
  const ETOOL = traeSse([
    ['output', { reasoning_content: '先看看文件' }],
    ['output', { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'run_code', arguments: '{"code":"1+1"}' } }] }],
    ['done', { finish_reason: 'tool_calls' }],
  ])
  let sends = 0
  const adapter = new TraeAdapter({
    fetchImpl: async () => { sends += 1; return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(ETOOL)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } }) },
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    accountPool: makePool(),
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', reasoningEffort: 'high', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 64 })) chunks.push(c)
  check('仅工具调用 + reasoning：正常返回工具调用，不触发降档重试', sends === 1 && chunks.some((c) => c.type === 'block-end' && c.block?.type === 'tool-call'), `sends=${sends}`)
  check('仅工具调用 + reasoning：最终 finish 是 tool-calls', chunks.some((c) => c.type === 'finish' && c.reason?.kind === 'tool-calls'))
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑦ TRAE 图片：走 readImageRequest 请求副本，不再内联原图；失败占位
// ─────────────────────────────────────────────────────────────────────────────
{
  const imageCalls = []
  let traeBody = ''
  const adapter = new TraeAdapter({
    fetchImpl: async (_url, init) => {
      traeBody = init.body
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(EOK)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => TRAE_CRED,
    refresh: async () => undefined,
    readImage: async () => { throw new Error('TRAE 不应回退原图 readImage') },
    readImageRequest: async (ref, target) => { imageCalls.push({ ref, target }); return { data: SMALL_BYTES, mediaType: 'image/jpeg' } },
    accountPool: makePool(),
  })
  adapter.remoteModels = [{ id: 'deepseek-v4.1-flash', name: 'DS', multimodal: true, function: 'solo_work_lite' }]
  adapter.remoteMeta = new Map(adapter.remoteModels.map((m) => [m.id, m]))
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [bigMsg], maxTokens: 32 })) chunks.push(c)
  check('TRAE 图片走 readImageRequest（投影为小图）', imageCalls.length === 1)
  check('TRAE 投影 target 使用 0.3 字段名', imageCalls[0]?.target?.imageTargetBytes === 2 * 1024 * 1024 && imageCalls[0]?.target?.maxImageBytes === 2 * 1024 * 1024)
  check('TRAE 请求体是请求副本（image/jpeg 小图），不是原图 webp', traeBody.includes(SMALL_BYTES.toString('base64')) && !traeBody.includes(ORIGINAL_BYTES.toString('base64').slice(0, 80)))
  check('TRAE 请求体不含原图 1.48MB', !traeBody.includes('data:image/webp'))
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑧ 降档阶梯单元测试
// ─────────────────────────────────────────────────────────────────────────────
check('lowerTraeEffort(extra_high, [high, medium, low]) = high', lowerTraeEffort('extra_high', ['high', 'medium', 'low']) === 'high')
check('lowerTraeEffort(xhigh, [extra_high, high]) = high（xhigh 是 DSH 的别名）', lowerTraeEffort('xhigh', ['extra_high', 'high']) === 'high')
check('lowerTraeEffort(undefined, [high, medium]) = medium（默认档退到中等）', lowerTraeEffort(undefined, ['high', 'medium']) === 'medium')
check('lowerTraeEffort(low, [low]) = undefined（已是最低档）', lowerTraeEffort('low', ['low']) === undefined)

rmSync(tmpHome, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
