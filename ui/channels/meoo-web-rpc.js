import { h } from '../react.js'
import { api, post } from '../rpc.js'
import { Switch } from '../dom.js'
import { qwenworkModelsOf } from './qwenwork-rpc.js'
import { callOrMissing, emptyCreditRow, parsePayload, singleAccountRow, statusTimeout, wrapRpc } from './http-rpc-helpers.js'

const MEOOWEB_TRANSPORT = { name: 'meoo-web-rest' }
const MEOO_COOKIE_ROUTE_RE = /(^|[/\-])(kimi|moonshot|glm|bigmodel|minimax)([/\-]|$)/i

const meooRouteOf = id => {
  const value = String(id ?? '').trim()
  if (value === '' || value === 'auto') return 'cookie'
  return MEOO_COOKIE_ROUTE_RE.test(value) ? 'cookie' : 'agent'
}

function DailyLoginRow(props) {
  const { t, state, busy, running, onRun, onAuto } = props
  if (state?.supported !== true) return null
  const amount = Number.isFinite(Number(state.amount)) && Number(state.amount) > 0 ? Number(state.amount) : 2000
  const last = state.last !== null && typeof state.last === 'object' ? state.last : null
  const today = typeof state.today === 'string' ? state.today : ''
  const result = last === null ? '' : String(last.result ?? '')
  const isToday = result === 'failed' || last === null || String(last.day ?? '') === '' || String(last.day) === today
  const reason = String(last?.error ?? '').trim()
  const line = result === 'failed'
    ? (reason === '' ? t('chan.meooweb.daily.failedUnknown') : t('chan.meooweb.daily.failed').replace('{reason}', reason))
    : result === 'granted' ? t('chan.meooweb.daily.granted').replace('{amount}', String(amount))
      : result === 'alreadyGranted' && isToday ? t('chan.meooweb.daily.already') : t('chan.meooweb.daily.idle')
  const tone = result === 'failed' ? 'err' : result === 'granted' ? 'ok' : ''
  return h('div', { className: 'ofm_daily' },
    h('div', { className: 'ofm_dailybox' },
      h('div', { className: 'ofm_dailyhead' },
        h('b', null, t('chan.meooweb.daily.title').replace('{amount}', String(amount))),
        h('span', { className: `ofm_dot ${tone}` }),
        h('span', { className: 'ofm_dailystate', role: 'status' }, line)),
      h('div', { className: 'ofm_dailyrow' },
        h('button', {
          type: 'button', className: 'ofm_btn', disabled: busy === true,
          'aria-busy': running === true ? 'true' : undefined,
          onClick: () => { if (typeof onRun === 'function') onRun() },
        }, running === true ? '…' : t('chan.meooweb.daily.run')),
        state.autoWritable === true
          ? h(Switch, {
            checked: state.auto === true, label: t('chan.meooweb.daily.auto'), disabled: busy === true,
            onChange: () => { if (typeof onAuto === 'function') onAuto(state.auto !== true) },
          }) : null)))
}

function createMeooWebRpc() {
  return wrapRpc(MEOOWEB_TRANSPORT, async (method, payload, timeoutMs) => {
    const { body, accountId, modelId, disabled } = parsePayload(payload)
    const readStatus = statusTimeout(timeoutMs, 90_000)
    const load = (timeout = readStatus) => api('/meooweb/status', { timeout })
    switch (method) {
      case 'account.list': {
        const data = await load()
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length > 0) return { accounts: rows, activeAccountId: data?.activeAccountId ?? '' }
        if (data?.signedIn !== true) return { accounts: [], error: data?.error ?? '' }
        return { accounts: [singleAccountRow('meoo-web', String(data?.account?.name ?? '').trim() || '秒悟')], activeAccountId: 'meoo-web' }
      }
      case 'model.list': {
        const data = await load()
        return {
          models: qwenworkModelsOf(data).map(row => ({
            ...row, route: row.route === 'cookie' || row.route === 'agent' ? row.route : meooRouteOf(row.id),
          })),
        }
      }
      case 'model.refresh': {
        const value = await callOrMissing(() => post('/meooweb/models/refresh', {}, 90_000), null)
        if (value === null) return { refreshed: [] }
        if (Array.isArray(value?.models) && value.models.length === 0) throw new Error('秒悟没有返回任何模型，请重新登录后再试')
        return { refreshed: ['meoo-web'], value }
      }
      case 'model.setDisabled': return post('/meooweb/model/disabled', { id: modelId, disabled }, 30_000)
      case 'model.setAllDisabled': return post('/meooweb/model/all', { disabled }, 30_000)
      case 'model.clearDead': return { ok: true }
      case 'credits.status': {
        const data = await load()
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length > 0) return { accounts: rows.map(row => emptyCreditRow(row.id)) }
        return { accounts: data?.signedIn === true ? [emptyCreditRow('meoo-web')] : [] }
      }
      case 'credits.balances': {
        const data = await callOrMissing(() => api('/meooweb/credits', { timeout: readStatus }), null)
        if (data === null) return { accounts: [] }
        return {
          accounts: (Array.isArray(data?.accounts) ? data.accounts : []).map(row => ({
            accountId: row.accountId, nickname: row.nickname,
            balance: row.balance ?? null, plan: row.plan ?? null,
            used: row.used, total: row.total, expiresAt: row.expiresAt, error: String(row.error ?? ''),
          })),
        }
      }
      case 'account.test': {
        const result = await post('/meooweb/test', {}, 120_000)
        return { ok: result?.ok === true, ms: Number(result?.ms ?? 0), latencyMs: 0, message: String(result?.message ?? result?.error ?? '失败').slice(0, 120) }
      }
      case 'account.refresh':
        try { await post('/meooweb/models/refresh', {}, 90_000); return { ok: true } } catch { return { ok: false } }
      case 'account.use':
        return accountId === '' ? { ok: false } : callOrMissing(() => post('/meooweb/accounts/use', { accountId }, 90_000), { ok: false, unsupported: 'account.use' })
      case 'account.update': {
        const patch = body.patch !== null && typeof body.patch === 'object' ? body.patch : {}
        return accountId === '' ? { ok: true } : callOrMissing(() => post('/meooweb/accounts/update', { accountId, patch }, 45_000), { ok: true })
      }
      case 'account.delete':
        return accountId === '' ? post('/meooweb/logout', {}, 25_000)
          : callOrMissing(() => post('/meooweb/accounts/remove', { accountId }, 45_000), () => post('/meooweb/logout', {}, 25_000))
      case 'account.create': {
        const text = typeof body.text === 'string' ? body.text : ''
        if (text.trim() === '') return { ok: false, needsText: true }
        const reply = await callOrMissing(() => post('/meooweb/accounts/create', { text }, 120_000), () => post('/meooweb/login', { text }, 120_000))
        return { ok: reply?.ok === true, accountId: typeof reply?.account?.id === 'string' ? reply.account.id : '', error: typeof reply?.error === 'string' ? reply.error : '' }
      }
      case 'login.poll': {
        const data = await load(15_000)
        return data?.signedIn === true ? { done: true, success: true, login: '秒悟' } : { done: false }
      }
      case 'login.window': {
        const clear = body.clear !== false
        const reply = await callOrMissing(() => post('/meooweb/login-window', { accountId, clear }, 360_000), { ok: false, error: '这个宿主版本还没有登录窗，请更新插件后重启 DSH', unavailable: true })
        return reply ?? { ok: false, error: '登录窗没有回话' }
      }
      case 'login.available':
        return callOrMissing(async () => {
          const data = await api('/meooweb/login-available', { timeout: 15_000 })
          return { available: data?.available === true, staging: typeof data?.staging === 'string' ? data.staging : '' }
        }, { available: false, staging: '' })
      case 'apikey.status':
        return callOrMissing(() => api('/meooweb/apikey', { timeout: 20_000 }), { has: false, prefix: '', length: 0, path: '', unsupported: 'apikey.status' })
      case 'apikey.set': {
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
        return apiKey === '' ? { ok: false, needsText: true } : post('/meooweb/apikey', { apiKey }, 90_000)
      }
      case 'apikey.clear':
        return callOrMissing(() => post('/meooweb/apikey/clear', {}, 30_000), { ok: false, unsupported: 'apikey.clear' })
      case 'apikey.auto':
        return callOrMissing(() => post('/meooweb/apikey/auto', {}, 120_000), { ok: false, error: '这个宿主版本还没有这条路由，请更新插件后重启 DSH' })
      case 'dailyLogin.state':
        return callOrMissing(() => api('/meooweb/daily-login', { timeout: 20_000 }), { supported: false, auto: false, last: null })
      case 'dailyLogin.run':
        return callOrMissing(() => post('/meooweb/daily-login', {}, 120_000), { ok: false, unsupported: true })
      case 'dailyLogin.auto':
        return callOrMissing(() => post('/meooweb/daily-login/auto', { enabled: body.enabled !== false }, 30_000), { ok: false, unsupported: true })
      case 'degrade.test':
        return { ok: true, unsupported: 'degrade.test' }
      default:
        return { ok: true, unsupported: String(method) }
    }
  })
}

export { MEOOWEB_TRANSPORT, MEOO_COOKIE_ROUTE_RE, meooRouteOf, DailyLoginRow, createMeooWebRpc }
