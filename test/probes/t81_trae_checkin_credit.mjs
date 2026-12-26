#!/usr/bin/env node
// t81 · 离线回归探针：TRAE 签到今日积分解析、续领回查设备号、已领取账号的积分汇总
// 纯离线：fetch / 凭据解析都是桩，不发网络请求。
import { readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const tmpHome = mkdtempSync(path.join(tmpdir(), 't81-'))
process.env.HOME = tmpHome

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
      const extra = '\nexport { fetchTraeCheckinStatus, fetchTraeCheckinStatusForDisplay, claimTraeDailyCheckin, collectClaimResults, computeClaimSummary, traeCheckinDeviceId, statusClaimCreditOf, rememberTraeCheckinStatus, readCachedTraeCheckinStatus };\n'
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
const { fetchTraeCheckinStatus, fetchTraeCheckinStatusForDisplay, claimTraeDailyCheckin, collectClaimResults, computeClaimSummary, traeCheckinDeviceId, statusClaimCreditOf, rememberTraeCheckinStatus, readCachedTraeCheckinStatus } = await import(packUrl)

const cred = { access_token: 'tok', refresh_token: 'r', expires_at: String(Date.UTC(2030, 0, 1)), uid: '2064254193121370', machine_id: '6be70c7451e85e192526049dc544416a6dd52ab4472ffef520b0c935960f7060', device_id: '3713506200782778', enterprise_id: '' }
const jsonResponse = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

// ① TRAE status：checked_in=true 时今日积分取 upstream credits；未签到不冒充今日已领
{
  const status = await fetchTraeCheckinStatus(cred, {}, async () => jsonResponse({ checked_in: true, code: 0, credits: 50, extra_credits: 100, enable: true, message: 'success' }), 0)
  check('已签到：dailyCredit=50 且 todayCredit=50', status?.todayCheckedIn === true && status?.dailyCredit === 50 && status?.todayCredit === 50)
  const unchecked = await fetchTraeCheckinStatus(cred, {}, async () => jsonResponse({ checked_in: false, code: 0, credits: 50, enable: true, message: 'success' }), 0)
  check('未签到：dailyCredit=50 但 todayCredit=0', unchecked?.todayCheckedIn === false && unchecked?.dailyCredit === 50 && unchecked?.todayCredit === 0)
}

// ② 9074 换号后 claim 回查 status 必须沿用 generation=1 的设备号，并带回 50 积分
{
  const gen0 = traeCheckinDeviceId(cred, 0)
  const gen1 = traeCheckinDeviceId(cred, 1)
  check('generation 1 派生出不同的签到设备号', gen0 !== gen1 && /^\d{16}$/.test(gen1))
  const calls = []
  const fetcher = async (url, init) => {
    const pathname = new URL(String(url)).pathname
    calls.push({ pathname, device: init.headers['X-Device-Id'] })
    if (pathname.endsWith('/claim')) return jsonResponse({ code: 0, message: 'success' })
    return jsonResponse({ checked_in: true, code: 0, credits: 50, enable: true, message: 'success' })
  }
  const outcome = await claimTraeDailyCheckin(cred, {}, fetcher, 1, undefined, undefined, 0)
  check('claim 后回查 status 沿用同一代设备号', calls.length === 2 && calls[0].device === gen1 && calls[1].device === gen1, JSON.stringify(calls.map(c => c.device)))
  check('claim 成功结果带回 50 积分（不是 0）', outcome.kind === 'claimed' && outcome.credit === 50, JSON.stringify(outcome))
}

// ③ 预检查到“今天已签到”时不调用 claim，也不吞掉今天已领的积分
{
  let claimCalls = 0
  const value = await collectClaimResults([{ id: 'trae-1', nickname: 'n', credentialRef: 'REF' }], undefined, {
    resolve: async () => ({ value: JSON.stringify(cred) }),
    fetchStatus: async () => ({ active: true, todayCheckedIn: true, dailyCredit: 50, todayCredit: 50 }),
    claim: async () => { claimCalls += 1; throw new Error('不应调用 claim') },
  })
  const row = value.results[0]
  check('已签到账号不重复调用 claim', claimCalls === 0)
  check('already-claimed 结果携带 credit=50', row?.outcome?.kind === 'already-claimed' && row?.outcome?.credit === 50, JSON.stringify(row?.outcome))
  check('summary 只把新领取计入 claimed/totalCredit，alreadyClaimed=1', value.summary.claimed === 0 && value.summary.totalCredit === 0 && value.summary.alreadyClaimed === 1)
  const summary = computeClaimSummary([{ kind: 'already-claimed', credit: 50, unit: 'credit' }])
  check('computeClaimSummary 不把已领取重复计入 totalCredit', summary.claimed === 0 && summary.totalCredit === 0 && summary.alreadyClaimed === 1)
}

// ④ 9074 行后从 generation=1 继续换到 generation=2（不能卡死在旧代）
{
  const cred2 = { ...cred, uid: 'uid-stuck-9074' }
  const rotates = []
  const devices = []
  let claimCalls = 0
  const fetcher = async (url, init) => {
    const pathname = new URL(String(url)).pathname
    devices.push(init.headers['X-Device-Id'])
    if (pathname.endsWith('/claim')) {
      claimCalls += 1
      if (claimCalls === 1) return jsonResponse({ code: 9074, message: '当前参与用户太多，请稍后再试' })
      return jsonResponse({ code: 0, message: 'success' })
    }
    return jsonResponse({ checked_in: true, code: 0, credits: 50, enable: true, message: 'success' })
  }
  const outcome = await claimTraeDailyCheckin(cred2, {}, fetcher, 1, async next => { rotates.push(next) }, undefined, 0)
  const gen2 = traeCheckinDeviceId(cred2, 2)
  check('9074 从 generation=1 会继续换到 generation=2', rotates.length === 1 && rotates[0] === 2, JSON.stringify(rotates))
  check('换到 generation=2 后签到成功并带回 50 积分', outcome.kind === 'claimed' && outcome.credit === 50, JSON.stringify(outcome))
  check('claim/status 均使用 generation=2 的设备号', devices.length === 3 && devices[0] !== gen2 && devices[1] === gen2 && devices[2] === gen2, JSON.stringify(devices))
}

// ⑤ 状态缓存：成功结果可复用、当天过期允许 stale、跨天失效
{
  const cred3 = { ...cred, uid: 'uid-cache' }
  let upstreamCalls = 0
  const okFetcher = async () => { upstreamCalls += 1; return jsonResponse({ checked_in: true, code: 0, credits: 50, enable: true, message: 'success' }) }
  const first = await fetchTraeCheckinStatusForDisplay(cred3, {}, okFetcher, 0)
  const second = await fetchTraeCheckinStatusForDisplay(cred3, {}, okFetcher, 0)
  check('首次展示查询取上游并缓存', first?.todayCheckedIn === true && first?.todayCredit === 50 && upstreamCalls === 1)
  check('TTL 内再次刷新直接用缓存，不再打上游', second?.todayCheckedIn === true && upstreamCalls === 1)
  const t0 = Date.UTC(2026, 11, 20, 16, 0, 0)
  rememberTraeCheckinStatus(cred3, { ...first, uid: undefined }, t0)
  check('TTL 过期后普通读取失效', readCachedTraeCheckinStatus(cred3, { now: t0 + 5 * 60 * 1e3 + 1 }) === null)
  check('TTL 过期但 allowStale 时仍返回当天最后一次成功状态', readCachedTraeCheckinStatus(cred3, { now: t0 + 24 * 36e5 - 1, allowStale: true })?.todayCheckedIn === true)
  check('跨天后 stale 缓存也不复用', readCachedTraeCheckinStatus(cred3, { now: t0 + 24 * 36e5, allowStale: true }) === null)
}

// ⑥ 上游 444/HTML 时回退当天缓存；无缓存返回 null，不把旧状态跨天冒充今日
{
  const cred4 = { ...cred, uid: 'uid-stale-fallback' }
  rememberTraeCheckinStatus(cred4, { active: true, todayCheckedIn: true, todayCredit: 50, dailyCredit: 50, streakDays: 0 }, Date.now() - 6 * 60 * 1e3)
  const fallback = await fetchTraeCheckinStatusForDisplay(cred4, {}, async () => new Response('<html>Access Denied</html>', { status: 444 }), 0)
  check('上游 444 且无新结果时回退当天最后一次成功状态', fallback?.todayCheckedIn === true && fallback?.todayCredit === 50)
  const cred5 = { ...cred, uid: 'uid-no-cache-444' }
  const none = await fetchTraeCheckinStatusForDisplay(cred5, {}, async () => new Response('<html>Access Denied</html>', { status: 444 }), 0)
  check('无缓存且上游 444 时返回 null（不伪造已签到）', none === null)
}

// ⑦ 签到成功但回查状态遇到 444 时，用当天缓存/预检结果补齐“已签到 + 50”并记住
{
  const cred6 = { ...cred, uid: 'uid-claim-status-444', device_id: 'dev-claim-444' }
  rememberTraeCheckinStatus(cred6, { active: true, todayCheckedIn: false, todayCredit: 0, dailyCredit: 50, streakDays: 0 }, Date.now())
  const fetcher = async url => new URL(String(url)).pathname.endsWith('/claim')
    ? jsonResponse({ code: 0, message: 'success' })
    : new Response('<html>Access Denied</html>', { status: 444 })
  const outcome = await claimTraeDailyCheckin(cred6, {}, fetcher, 0, undefined, undefined, 0)
  check('claim 成功但 status 444：仍返回 50 积分', outcome.kind === 'claimed' && outcome.credit === 50, JSON.stringify(outcome))
  const cached = readCachedTraeCheckinStatus(cred6, { allowStale: true })
  check('claim 成功后写入当天已签到缓存，刷新可见', cached?.todayCheckedIn === true && cached?.todayCredit === 50, JSON.stringify(cached))
}

// ⑧ 通用积分取值：todayCredit 优先，回退 dailyCredit/credit/amount
check('statusClaimCreditOf 优先 todayCredit', statusClaimCreditOf({ todayCredit: 50, dailyCredit: 100 }) === 50)
check('statusClaimCreditOf 回退 dailyCredit', statusClaimCreditOf({ todayCredit: 0, dailyCredit: 50 }) === 50)
check('无效状态返回 0', statusClaimCreditOf(null) === 0 && statusClaimCreditOf({}) === 0)

rmSync(tmpHome, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
