#!/usr/bin/env node
// t80 · 离线回归：CodeBuddy / channel-pack 在插件热重载（旧 ctx 失活）时，
// 通过全局最新运行时重取凭据服务，不在工作到一半时抛 inactive context。
// 运行：node scripts/probes/t80_pack_live_credentials.mjs
import { readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REAL_HOME = process.env.HOME
const tmpHome = mkdtempSync(path.join(tmpdir(), 't80-'))
process.env.HOME = tmpHome
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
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
const EXPORTS = ['liveCredentials', 'isInactiveContextError', 'markPackRuntime', 'clearPackRuntime', 'packRuntime']
registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = dataUrls.get(specifier)
    if (url !== undefined) return { url, shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === packUrl) {
      const extra = '\nexport { ' + EXPORTS.join(', ') + ' };\n'
      return { format: 'module', source: readFileSync(packPath, 'utf8') + extra, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

let passed = 0, failed = 0
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`) }
const { liveCredentials, isInactiveContextError, markPackRuntime, clearPackRuntime, packRuntime } = await import(packUrl)

const inactiveError = () => Object.assign(new Error('cannot get required service "credentials" in inactive context'), { code: 'INACTIVE_EFFECT' })
const store = new Map([['CODEARTS_ACCOUNT_A', JSON.stringify({ ok: 1 })]])
const mkCreds = (state) => ({
  async resolve(ref) { if (state.active === false) throw inactiveError(); return { value: store.get(ref) } },
  async set(ref, value) { if (state.active === false) throw inactiveError(); store.set(ref, value) },
})

// ① 错误识别
check('识别 code=INACTIVE_EFFECT', isInactiveContextError({ code: 'INACTIVE_EFFECT' }) === true)
check('识别 message 含 inactive context（宿主原报错文本）', isInactiveContextError(new Error('cannot get required service "credentials" in inactive context')) === true)
check('普通错误不误判', isInactiveContextError(new Error('fetch failed')) === false && isInactiveContextError(null) === false)

// ② 旧 ctx 失活、全局运行时已指向新 ctx：自动改用新 ctx 的凭据服务，一次成功
{
  const oldCtx = { credentials: mkCreds({ active: false }) }
  const newState = { active: true }
  const newCreds = mkCreds(newState)
  const newCtx = { credentials: newCreds }
  clearPackRuntime(packRuntime())
  const rt = markPackRuntime(newCtx)
  const t0 = Date.now()
  const got = await liveCredentials(oldCtx).resolve('CODEARTS_ACCOUNT_A')
  const ms = Date.now() - t0
  check('旧 ctx 失活时改用新运行时凭据解析成功', got?.value === store.get('CODEARTS_ACCOUNT_A'))
  check('没有把旧 ctx 的 inactive 错误抛给调用方', ms < 300, `elapsed=${ms}ms`)
  const w = await liveCredentials(oldCtx).set('CODEARTS_ACCOUNT_B', 'v2')
  check('set 同样走新运行时并写进新服务', w === undefined && store.get('CODEARTS_ACCOUNT_B') === 'v2')
  // 清除旧 runtime 不会误清新的
  clearPackRuntime(rt)
  check('clearPackRuntime 只清自己那一代', packRuntime() === undefined)
  markPackRuntime(newCtx)
  check('重新 mark 后 packRuntime 指向最新', packRuntime()?.ctx === newCtx)
}

// ③ 运行时 ctx 的 credentials getter 直接抛 inactive：回退到 fallback ctx 上仍可用的服务
{
  const activeFallback = { credentials: mkCreds({ active: true }) }
  const brokenCtx = { get credentials() { throw inactiveError() } }
  const rt = markPackRuntime(brokenCtx)
  const got = await liveCredentials(activeFallback).resolve('CODEARTS_ACCOUNT_A')
  check('运行时 ctx getter 抛 inactive 时回退到仍存活的 fallback ctx', got?.value === store.get('CODEARTS_ACCOUNT_A'))
  clearPackRuntime(rt)
}

// ④ 第一次调用时运行时还没换好，稍后（热重载完成）换到新的：重试后成功，而不是立刻失败
{
  const oldCtx = { credentials: mkCreds({ active: false }) }
  clearPackRuntime(packRuntime())
  const pending = liveCredentials(oldCtx).resolve('CODEARTS_ACCOUNT_A')
  setTimeout(() => { markPackRuntime({ credentials: mkCreds({ active: true }) }) }, 40)
  const got = await pending
  check('热重载在飞行中完成：重试后仍成功拿到凭据', got?.value === store.get('CODEARTS_ACCOUNT_A'))
}

// ⑤ 全部失活：重试耗尽后抛 PLUGIN_RELOADING（可识别、可恢复），不泄漏原始 inactive 文案
{
  const dead = { credentials: mkCreds({ active: false }) }
  clearPackRuntime(packRuntime())
  let error
  try { await liveCredentials(dead).resolve('X') } catch (e) { error = e }
  check('全部失活时抛 PLUGIN_RELOADING', error?.code === 'PLUGIN_RELOADING', error?.code)
  check('PLUGIN_RELOADING 文案是中文可行动说明', /插件上下文正在切换/.test(error?.message ?? ''))
  check('保留 cause 供诊断', error?.cause?.code === 'INACTIVE_EFFECT')
}

// ⑥ 非失活类错误立刻抛出，不浪费重试也不吞掉
{
  let calls = 0
  const ctx = { credentials: { async resolve() { calls += 1; throw Object.assign(new Error('credential not found'), { code: 'NOT_FOUND' }) } } }
  const t0 = Date.now()
  let error
  try { await liveCredentials(ctx).resolve('missing') } catch (e) { error = e }
  check('业务错误原样抛出', error?.code === 'NOT_FOUND' && Date.now() - t0 < 300)
  check('业务错误只调用一次', calls === 1, `calls=${calls}`)
}

process.env.HOME = REAL_HOME
rmSync(tmpHome, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
console.log(failed === 0 ? 'ALL PASS' : 'FAILURES')
process.exit(failed === 0 ? 0 : 1)
