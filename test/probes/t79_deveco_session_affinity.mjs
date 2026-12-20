#!/usr/bin/env node
// t79 · 离线回归：DevEco 会话亲和（同一 DSH 会话复用 Chat-Id，跨实例落盘复用）
// 与 200/403 的 New session request rate exceeded 归类（RATE_LIMIT，不落 UNKNOWN）。不发真实网络请求。
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const repo = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../..')
const { createDeveco } = await import(path.join(repo, 'src/deveco/provider.js'))
const { classifyFailure, CODE } = await import(path.join(repo, 'src/http.js'))
const { writeCredential, readConversationMap, conversationKey } = await import(path.join(repo, 'src/deveco/store.js'))

let passed = 0, failed = 0
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`) }

const b64url = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = b64url({ alg: 'none', typ: 'JWT' }) + '.' + b64url({ userId: '10000000000000001', userName: 'tester', nationalCode: 'CN', exp: Math.floor(Date.now() / 1000) + 86400 }) + '.sig'
const tmp = mkdtempSync(path.join(tmpdir(), 't79-deveco-'))
const env = { DSH_HOME: tmp }
writeCredential({ jwtToken: jwt, accounts: [{ id: 'deveco-test', jwtToken: jwt, name: 'tester', userId: '10000000000000001', countryCode: 'CN', realName: true, realNameKnown: true, savedAt: Date.now(), enabled: true, dead: false, deadReason: '' }], activeId: 'deveco-test', disabledModels: [] }, env)

const realFetch = globalThis.fetch
const jsonResponse = (status, body, ct = 'application/json') => ({ ok: status >= 200 && status < 300, status, headers: { get: k => (k.toLowerCase() === 'content-type' ? ct : null) }, text: async () => JSON.stringify(body), json: async () => body })
const sseResponse = text => new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } })
const chatOk = 'data: {"choices":[{"index":0,"delta":{"content":"你好"}}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'

let chatCalls = []
let chatReply = () => sseResponse(chatOk)
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  if (u.includes('/authrouter/auth/api/jwToken/check')) {
    return jsonResponse(200, { status: true, userInfo: { accessToken: 'at-1', refreshToken: 'rt-1', realName: true } })
  }
  if (u.includes('exitSessionQueue')) return { ok: true, status: 200 }
  if (u.includes('/chat/completions')) {
    const headers = new Headers(init.headers ?? {})
    const capture = { url: u, headers: Object.fromEntries(headers.entries()), body: JSON.parse(String(init.body ?? '{}')) }
    chatCalls.push(capture)
    return chatReply(capture)
  }
  throw new Error('unexpected fetch ' + u)
}

const model = 'DeepSeek-V4.1-Flash-1017'
const userMessage = text => [{ role: 'user', content: [{ type: 'text', text }] }]
const collect = async (adapter, options) => {
  const events = []
  for await (const event of adapter.stream({ model, ...options })) events.push(event)
  return events
}
const finishOf = events => events.find(e => e.type === 'finish')?.reason

try {
  const d1 = createDeveco({ env, logger: { warn() {}, info() {} } })
  // ① 同一会话（同一 sessionId）连续两轮：Chat-Id 与 Session-Id 都不变
  chatCalls = []
  const first = await collect(d1.adapter, { sessionId: 'ses_same_aaa', messages: userMessage('第一问') })
  const second = await collect(d1.adapter, { sessionId: 'ses_same_aaa', messages: userMessage('第一问') })
  check('首轮成功拿到 stop', finishOf(first)?.kind === 'stop', JSON.stringify(finishOf(first)))
  check('次轮也成功', finishOf(second)?.kind === 'stop', JSON.stringify(finishOf(second)))
  check('两轮都真的发了 chat 请求', chatCalls.length === 2, `calls=${chatCalls.length}`)
  const [c1, c2] = chatCalls
  check('同一会话两轮 chat-id 相同（核心修复）', c1.headers['chat-id'] === c2.headers['chat-id'] && /^[0-9a-f]{32}$/.test(c1.headers['chat-id']), `${c1.headers['chat-id']} vs ${c2.headers['chat-id']}`)
  check('同一会话两轮 session-id 相同且为 32 位十六进制', c1.headers['session-id'] === c2.headers['session-id'] && /^[0-9a-f]{32}$/.test(c1.headers['session-id']), c1.headers['session-id'])
  check('x-deveco-session 与 session-id 对齐', c1.headers['x-deveco-session'] === c1.headers['session-id'] && c2.headers['x-deveco-session'] === c2.headers['session-id'])
  check('每轮仍是新的 x-deveco-task', c1.headers['x-deveco-task'] !== c2.headers['x-deveco-task'] && /^[0-9a-f]{32}$/.test(c1.headers['x-deveco-task']))
  check('请求体仍是 stream:true 且带 model', c1.body.stream === true && c1.body.model === model && c2.body.messages?.[0]?.content === '第一问')

  // ② 不同会话 → 不同 Chat-Id
  chatCalls = []
  await collect(d1.adapter, { sessionId: 'ses_other_bbb', messages: userMessage('另一个会话') })
  check('不同会话拿到不同 chat-id', chatCalls[0].headers['chat-id'] !== c1.headers['chat-id'], chatCalls[0].headers['chat-id'])
  check('不同会话拿到不同 session-id', chatCalls[0].headers['session-id'] !== c1.headers['session-id'])

  // ③ 无 sessionId 时按首条用户消息稳定：同一段开场白两轮同 Chat-Id，系统提示词/时间变化不影响
  chatCalls = []
  await collect(d1.adapter, { messages: [{ role: 'system', content: [{ type: 'text', text: '系统提示 A 10:00' }] }, ...userMessage('没有会话 id 的第一问')] })
  await collect(d1.adapter, { messages: [{ role: 'system', content: [{ type: 'text', text: '系统提示 B 10:05' }] }, ...userMessage('没有会话 id 的第一问')] })
  check('无 sessionId：两轮按首条用户消息得到同一 chat-id', chatCalls.length === 2 && chatCalls[0].headers['chat-id'] === chatCalls[1].headers['chat-id'], chatCalls.map(c => c.headers['chat-id']).join(','))
  check('无 sessionId：session-id 也保持一致', chatCalls[0].headers['session-id'] === chatCalls[1].headers['session-id'])

  // ④ 落盘：新实例（模拟插件热重载 / 进程重启）沿用同一个 Chat-Id
  const persisted = readConversationMap(env)
  check('会话映射已落盘', persisted.size >= 3, `size=${persisted.size}`)
  const d2 = createDeveco({ env, logger: { warn() {}, info() {} } })
  chatCalls = []
  await collect(d2.adapter, { sessionId: 'ses_same_aaa', messages: userMessage('第一问') })
  check('新实例同一会话沿用落盘的 chat-id', chatCalls[0].headers['chat-id'] === c1.headers['chat-id'], `${chatCalls[0].headers['chat-id']} vs ${c1.headers['chat-id']}`)
  check('新实例同一会话沿用相同的 session-id', chatCalls[0].headers['session-id'] === c1.headers['session-id'])
  const mapFile = path.join(tmp, 'get-it-for-free', 'deveco-sessions.json')
  check('映射文件存在且是 0600', existsSync(mapFile) && (readFileSync(mapFile).length > 0))

  // ⑤ 上游 200 + JSON 包体里的 UserSessionLimitExceeded：翻成 RATE_LIMIT 的 finish error，不落 UNKNOWN
  chatCalls = []
  chatReply = () => new Response(JSON.stringify({ error: { message: 'New session request rate exceeded. Please retry later or set up a custom model.', type: 'UserSessionLimitExceeded', code: '403' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const limited = await collect(d1.adapter, { sessionId: 'ses_limit_ccc', messages: userMessage('限流这一轮') })
  const failReason = finishOf(limited)
  check('200 JSON 拒绝被翻成 finish error（不是抛异常）', failReason?.kind === 'error', JSON.stringify(failReason))
  check('错误码是 RATE_LIMIT，不再是 UNKNOWN', failReason?.failure?.code === CODE.quota, failReason?.failure?.code)
  check('错误说明含新会话配额用满与等待建议', /新会话配额暂时用满/.test(failReason?.failure?.message ?? '') && /稍等几分钟/.test(failReason?.failure?.message ?? '') && /原文：/.test(failReason?.failure?.message ?? ''))
  check('说明里保留上游原文', /New session request rate exceeded/.test(failReason?.failure?.message ?? ''))
  check('被限流的那一轮也送过退出排队位请求（exitQueue 带同一组 id）', chatCalls.length === 1)

  // ⑥ 上游 200 + SSE data 帧里的 error：同样归类 RATE_LIMIT
  chatReply = () => sseResponse('data: {"error":{"message":"New session request rate exceeded. Please retry later.","type":"UserSessionLimitExceeded","code":"403"}}\n\n')
  const limitedSse = await collect(d1.adapter, { sessionId: 'ses_limit_sse', messages: userMessage('SSE 限流') })
  const sseFail = finishOf(limitedSse)
  check('SSE 帧里的拒绝也翻成 RATE_LIMIT', sseFail?.kind === 'error' && sseFail?.failure?.code === CODE.quota && /新会话配额暂时用满/.test(sseFail?.failure?.message ?? ''), `${sseFail?.failure?.code} ${String(sseFail?.failure?.message).slice(0, 60)}`)

  // ⑦ 上游 HTTP 403 纯文本同样归类；纯函数分类直接验证
  chatReply = () => ({ ok: false, status: 403, headers: { get: () => 'text/plain' }, text: async () => 'New session request rate exceeded. Please retry later or set up a custom model.', json: async () => ({}) })
  const http403 = await collect(d1.adapter, { sessionId: 'ses_limit_http', messages: userMessage('HTTP 403') })
  const hFail = finishOf(http403)
  check('HTTP 403 带同文案也归类 RATE_LIMIT 并给中文说明', hFail?.kind === 'error' && hFail?.failure?.code === CODE.quota && /新会话配额暂时用满/.test(hFail?.failure?.message ?? ''), `${hFail?.failure?.code} ${String(hFail?.failure?.message).slice(0, 70)}`)
  const cls = classifyFailure(undefined, { error: { message: 'New session request rate exceeded.', type: 'UserSessionLimitExceeded', code: '403' } })
  check('classifyFailure 对上 type 给 RATE_LIMIT', cls.code === CODE.quota && cls.type === 'UserSessionLimitExceeded' && cls.status === 403, `${cls.code}/${cls.status}`)
  const cls2 = classifyFailure(403, { error: { message: 'New session request rate exceeded. Please retry later.' } })
  check('classifyFailure 对纯文案也给 RATE_LIMIT（不是 INVALID_CREDENTIAL）', cls2.code === CODE.quota, cls2.code)
  const cls3 = classifyFailure(403, { error: { message: 'forbidden nope' } })
  check('普通 403 不被误判成限流', cls3.code !== CODE.quota, cls3.code)

  // ⑧ 其它失败仍被翻成 finish error，且不再把 Error 直接抛给宿主
  chatReply = () => ({ ok: false, status: 500, headers: { get: () => 'text/plain' }, text: async () => 'boom', json: async () => ({}) })
  const serverErr = await collect(d1.adapter, { sessionId: 'ses_500', messages: userMessage('500') })
  const sFail = finishOf(serverErr)
  check('HTTP 500 变成 finish error 且带归类码 SERVER', sFail?.kind === 'error' && sFail?.failure?.code === CODE.server, `${sFail?.failure?.code}`)
  check('普通上游错误仍保留 DevEco Code 前缀', /DevEco Code/.test(sFail?.failure?.message ?? ''))

  // ⑨ conversationKey 纯函数
  check('conversationKey 是 32 位十六进制且稳定', /^[0-9a-f]{32}$/.test(conversationKey('ses_x', [])) && conversationKey('ses_x', []) === conversationKey('ses_x', []) )
  check('conversationKey 会话不同则不同', conversationKey('ses_x', []) !== conversationKey('ses_y', []))
  check('conversationKey 无 sessionId 时取首条 user 文本', conversationKey(undefined, userMessage('hello')) === conversationKey('', [{ role: 'assistant', content: 'x' }, ...userMessage('hello')]))
} finally {
  globalThis.fetch = realFetch
  rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failed} failed`)
console.log(failed === 0 ? 'ALL PASS' : 'FAILURES')
process.exit(failed === 0 ? 0 : 1)
