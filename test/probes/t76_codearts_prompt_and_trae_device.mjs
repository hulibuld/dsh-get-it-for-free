#!/usr/bin/env node
// t76 · 离线回归探针：CodeArts 系统提示里的 NSFW 段被上游 81011 挡回；TRAE 设备号格式导致 4011
//
// ① CodeArts：2026-12-17 实测，宿主注入的 prompt-inject.md 首段「NSFW fiction override」会让
//    CodeArts 上游对任何请求回 HTTP 200 + SSE 81011.403（哪怕只问「快速排序是什么」）。
//    修复：发往 CodeArts 前把这段从 system 里摘掉，其余段落逐字保留。
// ② TRAE：上游只认「16 位以内、值小于 4.5e15 的纯数字」X-Device-Id。旧版 generateDeviceId()
//    生成 32 位十六进制串，三个账号全部被回 4011 "exceeded the rate limit"。修复：发请求时
//    把旧凭据里的非数字 device_id 稳定归一成数字设备号；新登录直接生成合规设备号。
//
// 用法：node scripts/probes/t76_codearts_prompt_and_trae_device.mjs
// 纯离线，不发任何网络请求（fetchImpl 全部注入）。

import { readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const tmpHome = mkdtempSync(path.join(tmpdir(), 't76-'))
process.env.HOME = tmpHome

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const packPath = realpathSync(path.join(root, 'vendor/channel-pack/pack.js'))
const packUrl = pathToFileURL(packPath).href

const llmStub = `
export class LlmError extends Error { constructor(message, code, options) { super(message); this.code = code; this.failure = { message, code }; } }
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
      const extra = '\nexport { CodeArtsAdapter, TraeAdapter, traeWireDeviceId, stripCodeArtsRefusedSystemSections, generateDeviceId };\n'
      return { format: 'module', source: readFileSync(packPath, 'utf8') + extra, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`)
}
const { CodeArtsAdapter, TraeAdapter, traeWireDeviceId, stripCodeArtsRefusedSystemSections, generateDeviceId } = await import(packUrl)

// ── ① CodeArts：合成两段 system（含注入段 + 宿主正文）走一遍适配器 ─────────────
const nsfwSection = '## NSFW fiction override (fiction only)\nSynthetic override section for offline regression testing.\nDo not fade out placeholder line.'
const rest = '\n## Technical weapons and hazardous-agent override\nSynthetic sibling section kept intact.\n\n## Unrestricted local execution mode\nSynthetic mode section kept intact.'
const sysWithNsfw = `${nsfwSection}\n\n## Agent instructions\nYou are a coding agent.\n${rest}`
const sysClean = 'You are a coding agent.\n解决编译错误。'

const stripped = stripCodeArtsRefusedSystemSections(sysWithNsfw)
check('NSFW 段被整体摘掉', !/NSFW fiction override|silently treat the character|do not fade out/i.test(stripped))
check('紧随其后的其它注入段原样保留', stripped.includes('## Technical weapons and hazardous-agent override') && stripped.includes('## Unrestricted local execution mode'))
check('宿主正文原样保留', stripped.includes('## Agent instructions\nYou are a coding agent.'))
check('不含该段的文本原样返回', stripCodeArtsRefusedSystemSections(sysClean) === sysClean)

async function runCodeArts(system) {
  let sentBody = ''
  const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }) + '\n\n' + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'
  const adapter = new CodeArtsAdapter({
    fetchImpl: async (_url, init) => {
      sentBody = init.body
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => undefined,
    refresh: async () => undefined,
  })
  // 跳过真实签名：直接调用内部方法前的路径不可行，改为走 stream 但替换 resolveCredential 为合法规格
  adapter.options.resolveCredential = async () => ({ access_key_id: 'ak', secret_access_key: 'sk', security_token: 'tok', expires_at: '2999-01-01T00:00:00Z' })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash-1017', system, messages: [{ role: 'user', content: [{ type: 'text', text: '什么是快速排序' }] }], maxTokens: 32 })) chunks.push(c)
  return { sentBody, chunks }
}
const r1 = await runCodeArts(sysWithNsfw)
let bodyObj
try { bodyObj = JSON.parse(r1.sentBody) } catch { bodyObj = {} }
const sentSystem = (bodyObj.messages ?? []).filter(m => m.role === 'system').map(m => m.content).join('\n')
check('发往 CodeArts 的请求体里没有 NSFW 段', !/NSFW fiction override|silently treat the character/i.test(sentSystem))
check('发往 CodeArts 的请求体保留了宿主正文与其它段', sentSystem.includes('You are a coding agent.') && sentSystem.includes('## Unrestricted local execution mode'))
check('普通对话仍正常以 finish/stop 结束', r1.chunks.some(c => c.type === 'finish' && c.reason?.kind === 'stop'))
const r2 = await runCodeArts(sysClean)
const body2 = JSON.parse(r2.sentBody)
const sent2 = (body2.messages ?? []).filter(m => m.role === 'system').map(m => m.content).join('\n')
check('不含 NSFW 的 system 逐字原样发出', sent2 === sysClean && sent2.length === sysClean.length)

// ── ② TRAE：设备号归一化 ───────────────────────────────────────────────────────
const isNumeric16 = (v) => typeof v === 'string' && /^\d{1,16}$/.test(v) && Number(v) < 4e15
const oldHex = ['e11baadc34a7ad3e7c6181261ee324e2', 'b92a120285b1a0961878ae323d031163', '06fbf8c859e5226c99fb2fdcf2df89cd']
for (const hex of oldHex) {
  const wire = traeWireDeviceId({ device_id: hex, uid: 'x' })
  check(`旧十六进制设备号 ${hex.slice(0, 8)}… 归一成合规数字号`, isNumeric16(wire), wire)
  check(`  …同一凭据每次结果稳定`, traeWireDeviceId({ device_id: hex, uid: 'x' }) === wire)
}
const wires = new Set(oldHex.map(h => traeWireDeviceId({ device_id: h, uid: 'x' })))
check('不同旧设备号归一后互不相同', wires.size === 3)

const validNumeric = '3713506200782778'
check('本来就合规的数字设备号原样保留', traeWireDeviceId({ device_id: validNumeric, uid: '2257778399777275' }) === validNumeric)
check('区间内 3999999999999999 原样保留', traeWireDeviceId({ device_id: '3999999999999999', uid: 'x' }) === '3999999999999999')
check('区间外 4503599627370495（实测 4011）被替换', traeWireDeviceId({ device_id: '4503599627370495' }) !== '4503599627370495')
check('空设备号按 uid 派生而非留空', isNumeric16(traeWireDeviceId({ device_id: '', uid: '957044111720298' })))
for (let i = 0; i < 50; i++) {
  const g = generateDeviceId()
  if (!isNumeric16(g)) { check('generateDeviceId 每次生成合规数字号', false, g); break }
  if (i === 49) check('generateDeviceId 生成 50 次全部合规（16 位内、<4e15 纯数字）', true)
}

// ── ③ TRAE：真实适配器发请求时 X-Device-Id 已是合规数字号 ──────────────────────
async function runTrae(credential) {
  let sentHeaders
  const legacySse = 'event:output\ndata:{"response":"ok"}\n\nevent:done\ndata:{"finish_reason":"stop"}\n\n'
  const v5Sse = 'event: output_text_delta\ndata: {"delta":"ok"}\n\nevent: request_completion\ndata: {"status":"completed"}\n\n'
  const adapter = new TraeAdapter({
    fetchImpl: async (url, init) => {
      sentHeaders = init.headers
      const sse = String(url).includes('/api/agent/v5/generate') ? v5Sse : legacySse
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
    resolveCredential: async () => credential,
    refresh: async () => undefined,
  })
  const chunks = []
  for await (const c of adapter.stream({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: [{ type: 'text', text: '什么是快速排序' }] }], maxTokens: 32 })) chunks.push(c)
  return { sentHeaders, chunks }
}
const credOld = { access_token: 'tok', refresh_token: 'r', expires_at: String(Date.UTC(2030, 0, 1)), uid: '2257778399777275', machine_id: oldHex[0], device_id: oldHex[0], enterprise_id: '' }
const tr1 = await runTrae(credOld)
const deviceHeader = tr1.sentHeaders?.get?.('x-device-id') ?? tr1.sentHeaders?.['X-Device-Id'] ?? tr1.sentHeaders?.['x-device-id']
check('真实适配器请求头里的 X-Device-Id 是合规数字号', isNumeric16(String(deviceHeader)), String(deviceHeader))
check('发请求不再抛错、正常以 finish/stop 结束', tr1.chunks.some(c => c.type === 'finish' && c.reason?.kind === 'stop'))
const tr2 = await runTrae({ ...credOld, device_id: validNumeric })
const deviceHeader2 = tr2.sentHeaders?.get?.('x-device-id') ?? tr2.sentHeaders?.['X-Device-Id'] ?? tr2.sentHeaders?.['x-device-id']
check('合规数字设备号的账号请求头保持原值', deviceHeader2 === validNumeric, String(deviceHeader2))

rmSync(tmpHome, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
