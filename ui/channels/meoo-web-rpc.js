import { h } from '../react.js'
import { api, post, isMissingRoute } from '../rpc.js'
import { Switch } from '../dom.js'

const MEOOWEB_TRANSPORT = { name: 'meoo-web-rest' }

// 跟宿主 `src/meoo-web/agent.js` 的 `pickRoute` 是同一条规则
const MEOO_COOKIE_ROUTE_RE = /(^|[/\-])(kimi|moonshot|glm|bigmodel|minimax)([/\-]|$)/i
// 否则老宿主上 Auto 会标成「官方」而实际跑的是网页路。
const meooRouteOf = id => {
  const value = String(id ?? '').trim()
  if (value === '' || value === 'auto') return 'cookie'
  return MEOO_COOKIE_ROUTE_RE.test(value) ? 'cookie' : 'agent'
}

// `state.supported !== true` 时整块返回 null —— 老宿主根本没有这件事，显示成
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
    ? (reason === ''
      ? t('chan.meooweb.daily.failedUnknown')
      : t('chan.meooweb.daily.failed').replace('{reason}', reason))
    : result === 'granted'
      ? t('chan.meooweb.daily.granted').replace('{amount}', String(amount))
      : result === 'alreadyGranted' && isToday
        ? t('chan.meooweb.daily.already')
        : t('chan.meooweb.daily.idle')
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
            checked: state.auto === true,
            label: t('chan.meooweb.daily.auto'),
            disabled: busy === true,
            onChange: () => { if (typeof onAuto === 'function') onAuto(state.auto !== true) },
          })
          : null)))
}
function createMeooWebRpc() {
  const call = async (method, payload, timeoutMs) => {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    const modelId = typeof body.modelId === 'string' ? body.modelId : ''
    const disabled = body.disabled !== false
    const readStatus = timeoutMs && timeoutMs > 30_000 ? 90_000 : 30_000
    switch (method) {
      case 'account.list': {
        const data = await api('/meooweb/status', { timeout: readStatus })
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
// 退回合成单行，但必须带 active:true，否则卡片不显示「使用中」。
        if (rows.length > 0) return { accounts: rows, activeAccountId: data?.activeAccountId ?? '' }
        if (data?.signedIn !== true) return { accounts: [], error: data?.error ?? '' }
        const account = data?.account ?? null
        const nickname = String(account?.name ?? '').trim() || '秒悟'
        return {
          accounts: [{ id: 'meoo-web', nickname, enabled: true, active: true, expiresAt: 0, refreshable: true }],
          activeAccountId: 'meoo-web',
        }
      }
      case 'model.list': {
        const data = await api('/meooweb/status', { timeout: readStatus })
// 再补一个 route：模型行上要标「网页 / 官方」，宿主给过就用宿主的。
        return {
          models: qwenworkModelsOf(data).map(row => ({
            ...row,
            route: row.route === 'cookie' || row.route === 'agent' ? row.route : meooRouteOf(row.id),
          })),
        }
      }
      case 'model.refresh': {
// 老宿主 404 当「没得刷」；没凭据/过期/上游 500 必须冒上去
        let value
        try {
          value = await post('/meooweb/models/refresh', {}, 90_000)
        } catch (error) {
          if (isMissingRoute(error)) return { refreshed: [] }
          throw error
        }
// 宿主这条路由成功必带非空 models（provider 在 0 条时自己抛 500）。
        if (Array.isArray(value?.models) && value.models.length === 0) {
          throw new Error('秒悟没有返回任何模型，请重新登录后再试')
        }
        return { refreshed: ['meoo-web'], value }
      }
      case 'model.setDisabled':
        return post('/meooweb/model/disabled', { id: modelId, disabled }, 30_000)
      case 'model.setAllDisabled':
        return post('/meooweb/model/all', { disabled }, 30_000)
      case 'model.clearDead':
        return { ok: true }
      case 'credits.status': {
        const data = await api('/meooweb/status', { timeout: readStatus })
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length > 0) {
          return {
            accounts: rows.map(row => ({
              accountId: row.id,
              status: { todayCheckedIn: false, todayCredit: 0, lastCheckinAt: 0, lastStatus: '' },
            })),
          }
        }
        if (data?.signedIn !== true) return { accounts: [] }
        return {
          accounts: [{
            accountId: 'meoo-web',
            status: { todayCheckedIn: false, todayCredit: 0, lastCheckinAt: 0, lastStatus: '' },
          }],
        }
      }
      case 'credits.balances': {
// 宿主侧 /meooweb/credits 已经按账号拆好并归一化，这里只做形状对齐。
        let data
        try {
          data = await api('/meooweb/credits', { timeout: readStatus })
        } catch (error) {
// 老宿主还没有这条路由（404）＝没得查，回空表；其它失败必须冒上去
          if (isMissingRoute(error)) return { accounts: [] }
          throw error
        }
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        return {
          accounts: rows.map(row => ({
            accountId: row.accountId,
            nickname: row.nickname,
            balance: row.balance === null || row.balance === undefined ? null : row.balance,
            plan: row.plan ?? null,
            used: row.used,
            total: row.total,
            expiresAt: row.expiresAt,
            error: String(row.error ?? ''),
          })),
        }
      }
      case 'account.test': {
        const result = await post('/meooweb/test', {}, 120_000)
        return {
          ok: result?.ok === true,
          ms: Number(result?.ms ?? 0),
          latencyMs: 0,
          message: String(result?.message ?? result?.error ?? '失败').slice(0, 120),
        }
      }
      case 'account.refresh': {
        try {
          await post('/meooweb/models/refresh', {}, 90_000)
          return { ok: true }
        } catch { return { ok: false } }
      }
      case 'account.use': {
        const accountId = typeof body.accountId === 'string' ? body.accountId : ''
        if (accountId === '') return { ok: false }
        try {
          return await post('/meooweb/accounts/use', { accountId }, 90_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: false, unsupported: 'account.use' }
          throw error
        }
      }
      case 'account.update': {
        const accountId = typeof body.accountId === 'string' ? body.accountId : ''
        const patch = body.patch !== null && typeof body.patch === 'object' ? body.patch : {}
        if (accountId === '') return { ok: true }
        try {
          return await post('/meooweb/accounts/update', { accountId, patch }, 45_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: true }
          throw error
        }
      }
      case 'account.delete': {
        const accountId = typeof body.accountId === 'string' ? body.accountId : ''
        if (accountId === '') return post('/meooweb/logout', {}, 25_000)
        try {
          return await post('/meooweb/accounts/remove', { accountId }, 45_000)
        } catch (error) {
          if (isMissingRoute(error)) return post('/meooweb/logout', {}, 25_000)
          throw error
        }
      }
      case 'account.create': {
        const text = typeof body.text === 'string' ? body.text : ''
        if (text.trim() === '') return { ok: false, needsText: true }
        let reply
        try {
          reply = await post('/meooweb/accounts/create', { text }, 120_000)
        } catch (error) {
          if (!isMissingRoute(error)) throw error
// 老宿主没有这条路由：退回 /meooweb/login（等价，只是不返账号行）。
          reply = await post('/meooweb/login', { text }, 120_000)
        }
        return {
          ok: reply?.ok === true,
          accountId: typeof reply?.account?.id === 'string' ? reply.account.id : '',
          error: typeof reply?.error === 'string' ? reply.error : '',
        }
      }
      case 'login.poll': {
        const data = await api('/meooweb/status', { timeout: 15_000 })
        if (data?.signedIn === true) return { done: true, success: true, login: '秒悟' }
        return { done: false }
      }
// 宿主那条路由要等用户登完（最长 5 分钟），这里超时给到 6 分钟。
      case 'login.window': {
        const accountId = typeof body.accountId === 'string' ? body.accountId : ''
        const clear = body.clear !== false
        let reply
        try {
          reply = await post('/meooweb/login-window', { accountId, clear }, 360_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: false, error: '这个宿主版本还没有登录窗，请更新插件后重启 DSH', unavailable: true }
          throw error
        }
        return reply ?? { ok: false, error: '登录窗没有回话' }
      }
// 老宿主没这条路由时当作「不能开」，界面就只剩手贴这一条路。
      case 'login.available': {
        try {
          const data = await api('/meooweb/login-available', { timeout: 15_000 })
          return { available: data?.available === true, staging: typeof data?.staging === 'string' ? data.staging : '' }
        } catch (error) {
          if (isMissingRoute(error)) return { available: false, staging: '' }
          throw error
        }
      }
      case 'apikey.status': {
        try {
          return await api('/meooweb/apikey', { timeout: 20_000 })
        } catch (error) {
// 只是保存会失败并给出原因，而不是整块区域消失。
          if (isMissingRoute(error)) return { has: false, prefix: '', length: 0, path: '', unsupported: 'apikey.status' }
          throw error
        }
      }
      case 'apikey.set': {
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
        if (apiKey === '') return { ok: false, needsText: true }
        return post('/meooweb/apikey', { apiKey }, 90_000)
      }
      case 'apikey.clear': {
        try {
          return await post('/meooweb/apikey/clear', {}, 30_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: false, unsupported: 'apikey.clear' }
          throw error
        }
      }
      case 'apikey.auto': {
        try {
          return await post('/meooweb/apikey/auto', {}, 120_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: false, error: '这个宿主版本还没有这条路由，请更新插件后重启 DSH' }
          throw error
        }
      }
// 每日登录积分（秒悟每天那 2000 分）。老宿主没有这三条路由：state 回
      case 'dailyLogin.state': {
        try {
          return await api('/meooweb/daily-login', { timeout: 20_000 })
        } catch (error) {
          if (isMissingRoute(error)) return { supported: false, auto: false, last: null }
          throw error
        }
      }
      case 'dailyLogin.run': {
        try {
          return await post('/meooweb/daily-login', {}, 120_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: false, unsupported: true }
          throw error
        }
      }
      case 'dailyLogin.auto': {
        const enabled = body.enabled !== false
        try {
          return await post('/meooweb/daily-login/auto', { enabled }, 30_000)
        } catch (error) {
          if (isMissingRoute(error)) return { ok: false, unsupported: true }
          throw error
        }
      }
      case 'degrade.test':
        return { ok: true, unsupported: 'degrade.test' }
      default:
        return { ok: true, unsupported: String(method) }
    }
  }
  call.transport = () => MEOOWEB_TRANSPORT
  return call
}

export { MEOOWEB_TRANSPORT, MEOO_COOKIE_ROUTE_RE, meooRouteOf, DailyLoginRow, createMeooWebRpc }
