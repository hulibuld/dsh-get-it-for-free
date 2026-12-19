import { api, post, isMissingRoute } from '../rpc.js'

const DEVECO_TRANSPORT = { name: 'deveco-rest' }
// DevEco Code 的登录是浏览器授权 + 本机回环回调：login 立刻给 url，
// 结局写在 /deveco/status 的 login 字段里，所以这里轮询 status 而不是另开一条 poll。
function createDevecoRpc() {
  let loginBaseline = 0
  const call = async (method, payload, timeoutMs) => {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    const modelId = typeof body.modelId === 'string' ? body.modelId : ''
    const disabled = body.disabled !== false
    const readStatus = timeoutMs && timeoutMs > 30_000 ? 60_000 : 30_000
    switch (method) {
      case 'account.list': {
        const data = await api('/deveco/status', { timeout: readStatus })
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        return {
          accounts: rows.map(row => ({
            id: row.id,
            nickname: row.nickname || 'DevEco Code',
            enabled: row.enabled !== false,
            dead: row.dead === true,
            deadReason: typeof row.deadReason === 'string' ? row.deadReason : '',
            expiresAt: 0,
            refreshable: true,
            online: data?.signedIn === true,
          })),
          activeAccountId: typeof data?.activeAccountId === 'string' ? data.activeAccountId : '',
        }
      }
      case 'model.list': {
        const data = await api('/deveco/status', { timeout: readStatus })
        // 没登录就不给目录：卡片看到非空目录而账号数是 0 时，会自动把整批模型
        // 关掉防误用；登录之后再回来，这些模型还是关着的，用户会以为没有模型。
        if (data?.signedIn !== true) return { models: [], catalogFallback: false, lastFetchedAt: 0 }
        const rows = Array.isArray(data?.models) ? data.models : []
        return {
          models: rows.map(row => ({
            id: row.id,
            name: row.name || row.id,
            disabled: row.disabled === true,
            dead: false,
            isFree: true,
          })),
          catalogFallback: data?.catalogSource !== 'remote',
          lastFetchedAt: Number(data?.catalogFetchedAt ?? 0),
        }
      }
      case 'model.refresh': {
        let value
        try {
          value = await post('/deveco/refresh', {}, 60_000)
        } catch (error) {
          if (isMissingRoute(error)) return { refreshed: [] }
          throw error
        }
        if (value?.ok === false) throw new Error(String(value?.error ?? '刷新失败'))
        return { refreshed: ['deveco'], value }
      }
      case 'model.setDisabled':
        return post('/deveco/models/toggle', { ids: [modelId], disabled }, 30_000)
      case 'model.setAllDisabled': {
        const data = await api('/deveco/status', { timeout: readStatus })
        const ids = (Array.isArray(data?.models) ? data.models : []).map(row => row.id).filter(Boolean)
        return post('/deveco/models/toggle', { ids, disabled }, 60_000)
      }
      case 'model.clearDead':
        return { ok: true }
      case 'credits.status':
      case 'credits.balances':
        return { accounts: [] }
      case 'account.test': {
        let value
        try {
          value = await post('/deveco/refresh', {}, 60_000)
        } catch (error) {
          return { ok: false, ms: 0, message: String(error?.message ?? error).slice(0, 120) }
        }
        return value?.ok === true
          ? { ok: true, ms: 0, message: `目录已刷新（${Number(value.count ?? 0)} 个模型）` }
          : { ok: false, ms: 0, message: String(value?.error ?? '刷新失败') }
      }
      case 'account.refresh':
        try {
          const value = await post('/deveco/refresh', {}, 60_000)
          return { ok: value?.ok === true, message: String(value?.error ?? '') }
        } catch (error) {
          return { ok: false, message: String(error?.message ?? error).slice(0, 120) }
        }
      case 'account.update':
        return { ok: true }
      case 'account.delete':
        return post('/deveco/logout', {}, 25_000)
      case 'account.use':
        return { ok: true }
      case 'account.create': {
        const before = await api('/deveco/status', { timeout: 15_000 }).catch(() => null)
        loginBaseline = Array.isArray(before?.accounts) ? before.accounts.length : 0
        const reply = await post('/deveco/login', {}, 30_000)
        const raw = typeof reply?.url === 'string' ? reply.url : ''
        let loginUrl = ''
        if (raw !== '') {
          try {
            const target = new URL(raw)
            if (['http:', 'https:'].includes(target.protocol) && raw.length <= 2048) loginUrl = raw
          } catch { /* 不是绝对地址就当没有，卡片会让人手动点 */ }
        }
        return { accountId: 'deveco-login', loginUrl }
      }
      case 'login.cancel':
        try { return await post('/deveco/login/cancel', {}, 15_000) } catch { return { pending: false, cancelled: false } }
      case 'login.poll': {
        const data = await api('/deveco/status', { timeout: 20_000 })
        const state = data?.login ?? null
        if (state !== null && state.pending === true) return { done: false }
        if (state !== null && typeof state.error === 'string' && state.error !== '') {
          return { done: true, success: false, error: state.error }
        }
        if (data?.signedIn !== true) return { done: false }
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length === 0) return { done: false }
        if (loginBaseline > 0 && rows.length <= loginBaseline && state?.ok !== true) return { done: false }
        const name = String(rows[rows.length - 1]?.nickname ?? '').trim() || 'DevEco Code'
        return { done: true, success: true, login: name }
      }
      default:
        return { ok: true, unsupported: String(method) }
    }
  }
  call.transport = () => DEVECO_TRANSPORT
  return call
}

export { DEVECO_TRANSPORT, createDevecoRpc }
