#!/usr/bin/env node
// t74 · CodeArts 两个报错的离线回归探针
//
// ① 「currentAccountId is not defined」：上游在 SSE 里回内容口径拒绝帧（81011.403）时，
//    CodeArtsAdapter.consumeSse 的日志分支引用了一个它作用域里没有的变量。
//    修复后：调用方把当前账号 id 作为第三个参数传进来，拒绝帧抛的是 UNSUPPORTED_CONTENT。
// ② 「CodeArts 签名传输已停止」：createDirectFetch.close() 之后 lifetime 永久 aborted。
//    热重载竞态里旧 adapter 被保留时，它手里的闭包仍是旧对象，之后每次请求都直接抛
//    AbortError。修复后：close() 只中止在途请求并回收这一代 agent，下一次 fetch 自动重开新一代。
//
// 用法：node scripts/probes/t74_codearts_consume_and_transport.mjs
// 纯离线，不发任何网络请求（fetchImpl 全部注入）。

import { readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// consumeSse 的日志会写到 ~/.dsh/get-it-for-free/codearts-error.log；探针把 HOME 指到临时目录，不碰真实日志
const tmpHome = mkdtempSync(path.join(tmpdir(), 'codearts-t74-'))
process.env.HOME = tmpHome

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const packPath = realpathSync(path.join(root, 'vendor/channel-pack/pack.js'))
const packUrl = pathToFileURL(packPath).href

const llmStub = `
export class LlmError extends Error { constructor(message, code, options) { super(message); this.code = code; this.failure = { message, code }; } }
export class LlmAdapter { providerInfo(p) { return { id: p, name: p }; } }
export const attributionHeaders = () => ({});
export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED';
export const QUOTA_EXCEEDED_CODE = 'QUOTA_EXCEEDED';
export const EMPTY_RESPONSE_CODE = 'EMPTY_RESPONSE';
export const isContextWindowExceededError = () => false;
export const isQuotaExceededError = () => false;
export const createUserMessage = (m) => m;
`
// dsh-llm 还导出这些 id 工厂；给个通用代理，任何名字都返回原值
const llmStubFull = llmStub + `
const idFactory = (value) => value;
export const ReasoningEffortId = idFactory;
export const ToolCallId = idFactory;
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
  '@deepseek-ai/dsh-llm': llmStubFull,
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
      const src = readFileSync(packPath, 'utf8') + '\nexport { CodeArtsAdapter };\n'
      return { format: 'module', source: src, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`)
}

const { CodeArtsAdapter, createDirectFetch } = await import(packUrl)
const source = readFileSync(packPath, 'utf8')

// ── ① 静态：consumeSse 段里不再有裸的 currentAccountId ──────────────────────
const classStart = source.indexOf('var CodeArtsAdapter = class extends LlmAdapter')
const classEnd = source.indexOf('function registerCodeArtsLlm', classStart)
const classSrc = source.slice(classStart, classEnd)
const consumeStart = classSrc.indexOf('async *consumeSse(response, options')
const consumeSrc = classSrc.slice(consumeStart)
check('consumeSse 带 policyBlockedAccountId 参数（有默认值）',
  /async \*consumeSse\(response, options, policyBlockedAccountId = ""\)/.test(consumeSrc))
check('consumeSse 内无未声明的 currentAccountId',
  !/currentAccountId/.test(consumeSrc), `${(consumeSrc.match(/currentAccountId/g) || []).length} 处`)
check('stream 调用 consumeSse 时传入 currentAccountId',
  /yield\* this\.consumeSse\(response, options, currentAccountId\);/.test(classSrc))

// ── ① 运行：真实内容口径 SSE 帧走一遍 consumeSse ─────────────────────────────
const adapter = new CodeArtsAdapter({ fetchImpl: async () => { throw new Error('not used') } })
const refusalFrame = JSON.stringify({
  error_code: 'InferHub.ModelArts.81011.403',
  error_msg: '抱歉，我无法提供关于您提问内容的建议。作为 AI 编程助手，我更擅长协助您处理代码编写、代码调试、架构设计或技术实现。',
})
const sse = `data: ${refusalFrame}\n\ndata: [DONE]\n\n`
const makeSseResponse = (text) => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(text))
    controller.close()
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })

let refusal
try {
  for await (const chunk of adapter.consumeSse(makeSseResponse(sse), { model: 'deepseek-v4.1-flash-1017' }, 'codearts-probe')) {
    void chunk
  }
} catch (error) {
  refusal = error
}
check('拒绝帧不再抛 ReferenceError', !(refusal instanceof ReferenceError))
check('拒绝帧抛出预期的 UNSUPPORTED_CONTENT', refusal?.code === 'UNSUPPORTED_CONTENT', String(refusal?.code))

// 正常流不受影响
const okFrames = JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }) + '\n'
  + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })
let okFinish
for await (const chunk of adapter.consumeSse(makeSseResponse(`data: ${okFrames}\n\ndata: [DONE]\n\n`), { model: 'deepseek-v4.1-flash-1017' }, 'codearts-probe')) {
  if (chunk.type === 'finish') okFinish = chunk
}
check('正常文本流仍以 finish/stop 结束', okFinish?.reason?.kind === 'stop', JSON.stringify(okFinish?.reason))

// ── ② 运行：close() 后再次 fetch 自动重开 ───────────────────────────────────
let calls = 0
const fakeFetch = async (_input, init) => {
  calls += 1
  if (init?.signal?.aborted) throw init.signal.reason
  return new Response(`ok-${calls}`, { status: 200 })
}
const transport = createDirectFetch({ fetchImpl: fakeFetch })
const before = await transport.fetch('http://127.0.0.1:1/ping')
check('close 前可用', before.status === 200 && (await before.text()) === 'ok-1')
await transport.close()
let afterClose
try {
  const res = await transport.fetch('http://127.0.0.1:1/ping')
  afterClose = { status: res.status, body: await res.text() }
} catch (error) {
  afterClose = { error: `${error.name}: ${error.message}` }
}
check('close 后再次 fetch 自动重开，不再报「签名传输已停止」',
  afterClose.status === 200 && afterClose.body === 'ok-2', JSON.stringify(afterClose))
await transport.close()
await transport.close()
const afterDouble = await transport.fetch('http://127.0.0.1:1/ping')
check('重复 close 幂等，之后仍可重开', (await afterDouble.text()) === 'ok-3')

// close() 仍会中止在途请求
let pendingSignal
const slowFetch = (_input, init) => new Promise((_resolve, reject) => {
  pendingSignal = init?.signal
  init?.signal?.addEventListener('abort', () => reject(init.signal.reason))
})
const slow = createDirectFetch({ fetchImpl: slowFetch })
const inFlight = slow.fetch('http://127.0.0.1:1/slow').then(() => 'resolved', error => error)
await new Promise(resolve => setTimeout(resolve, 20))
await slow.close()
const aborted = await inFlight
check('close 会中止在途请求（AbortError，消息不变）',
  aborted instanceof Error && aborted.name === 'AbortError' && aborted.message === 'CodeArts 签名传输已停止',
  `${aborted?.name}: ${aborted?.message}`)
check('close 时在途的 signal 已 aborted', pendingSignal?.aborted === true)

rmSync(tmpHome, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
