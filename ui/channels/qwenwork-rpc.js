import { api, post, isMissingRoute } from '../rpc.js'

const QWENWORK_TRANSPORT = { name: 'qwenwork-rest' }

// /qwenwork/status 的形状在演进中：老宿主只回 modelNames（名字数组），
function qwenworkModelsOf(data) {
  if (Array.isArray(data?.modelList)) {
    return data.modelList
      .filter(row => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
      .map(row => ({
        id: row.id,
        name: typeof row.name === 'string' && row.name !== '' ? row.name : row.id,
        disabled: row.disabled === true,
        dead: row.dead === true,
      }))
  }
  const names = Array.isArray(data?.modelNames) ? data.modelNames : []
  return names
    .filter(name => typeof name === 'string' && name !== '')
    .map(name => ({ id: name, name, disabled: false, dead: false }))
}
function formatQwenFetchedAt(ts) {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return '--:--'
  const d = new Date(n)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
function createQwenWorkRpc() {
  let qwenLoginBaseline = 0
  const call = async (method, payload, timeoutMs) => {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    const modelId = typeof body.modelId === 'string' ? body.modelId : ''
    const accountId = typeof body.accountId === 'string' ? body.accountId : ''
    const disabled = body.disabled !== false
    const readStatus = timeoutMs && timeoutMs > 30_000 ? 60_000 : 30_000
    switch (method) {
      case 'account.list': {
        const data = await api('/qwenwork/status', { timeout: readStatus })
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length > 0) {
          return { accounts: rows, activeAccountId: data?.activeAccountId ?? '' }
        }
// 老宿主（还没有 accounts 字段）：照旧合成一行，别把卡片变空。
        if (data?.signedIn !== true) return { accounts: [] }
        const account = data?.account ?? null
        const nickname = String(account?.name ?? account?.email ?? '').trim() || '千问办公'
        return {
          accounts: [{ id: 'qwenwork', nickname, enabled: true, active: true, expiresAt: 0, refreshable: true }],
        }
      }
      case 'model.list': {
        const data = await api('/qwenwork/status', { timeout: readStatus })
        return {
          models: qwenworkModelsOf(data),
          catalogFallback: data?.catalogFallback === true,
          lastFetchedAt: Number(data?.lastFetchedAt ?? 0),
        }
      }
      case 'model.refresh': {
// 老宿主没有这条路由（404）只当「没得刷」；其它失败要冒上去，
        let value
        try {
          value = await post('/qwenwork/reload', {}, 180_000)
        } catch (error) {
          if (isMissingRoute(error)) return { refreshed: [] }
          throw error
        }
// reload 本身 200，失败原因在 status 里。这句必须放在 try 外面：
        const hasRefreshField = value !== null && typeof value === 'object' && 'refreshError' in value
        const reason = hasRefreshField
          ? (typeof value.refreshError === 'string' ? value.refreshError : '')
          : (typeof value?.error === 'string' ? value.error : '')
        if (reason !== '') throw new Error(reason)
        return { refreshed: ['qwenwork'], value }
      }
      case 'model.setDisabled':
        return post('/qwenwork/models/toggle', { ids: [modelId], disabled }, 30_000)
      case 'model.setAllDisabled':
        return post('/qwenwork/models/toggle', { all: true, disabled }, 60_000)
      case 'model.clearDead':
        return { ok: true }
      case 'credits.status': {
        const data = await api('/qwenwork/status', { timeout: readStatus })
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        return {
          accounts: rows.map(row => ({
            accountId: row.id,
            status: { todayCheckedIn: false, todayCredit: 0, lastCheckinAt: 0, lastStatus: '' },
          })),
        }
      }
      case 'credits.balances': {
        const data = await api('/qwenwork/status', { timeout: readStatus })
        const rows = Array.isArray(data?.accounts) ? data.accounts.filter(row => row.enabled !== false) : []
        if (rows.length === 0) return { accounts: [] }
        const settled = await Promise.all(rows.map(async row => {
          const nickname = row.nickname ?? '千问办公'
          try {
            const value = await api(`/qwenwork/quota?accountId=${encodeURIComponent(row.id)}`, { timeout: 90_000 })
            if (value?.signedIn !== true) {
              return { accountId: row.id, nickname, balance: null, error: String(value?.error ?? '') }
            }
            const quota = value?.quota ?? null
            const total = Number.isFinite(quota?.remaining) ? quota.remaining
              : Number.isFinite(quota?.left) ? quota.left : 0
            return {
              accountId: row.id,
              nickname,
              balance: { total, unit: typeof quota?.unit === 'string' && quota.unit !== '' ? quota.unit : '' },
            }
          } catch (error) {
            return { accountId: row.id, nickname, balance: null, error: String(error?.message ?? error) }
          }
        }))
        return { accounts: settled }
      }
      case 'account.test': {
// 给了 accountId 就只验那一条（宿主侧不切 active），没给验当前账号。
        const result = await post('/qwenwork/test', accountId === '' ? {} : { accountId }, 180_000)
        return {
          ok: result?.ok === true,
          ms: Number(result?.ms ?? result?.totalMs ?? 0),
          latencyMs: Number(result?.firstMs ?? 0),
          message: result?.ok === true
            ? String(result?.message ?? result?.text ?? '').slice(0, 80)
            : String(result?.message ?? result?.error ?? '失败'),
        }
      }
      case 'account.refresh': {
        try {
          const result = await post('/qwenwork/renew', accountId === '' ? {} : { accountId }, 90_000)
          return { ok: result?.ok === true }
        } catch { return { ok: false } }
      }
      case 'account.update': {
// 真正的启停：停用的若是当前账号，宿主会把 active 退到下一条。
        if (accountId === '') return { ok: false }
        return post('/qwenwork/accounts/update', { accountId, patch: body.patch ?? {} }, 30_000)
      }
      case 'account.delete':
        if (accountId !== '') return post('/qwenwork/accounts/remove', { accountId }, 25_000)
        return post('/qwenwork/logout', {}, 25_000)
      case 'account.use':
        if (accountId === '') return { ok: false }
        return post('/qwenwork/accounts/use', { accountId }, 60_000)
      case 'account.create': {
        const before = await api('/qwenwork/status', { timeout: 15_000 }).catch(() => null)
        qwenLoginBaseline = Array.isArray(before?.accounts) ? before.accounts.length : 0
        let reply
        try {
          reply = await post('/qwenwork/accounts/create', {}, 30_000)
        } catch (error) {
// 老宿主没有这条路由：退回单账号登录，行为不变。
          if (!isMissingRoute(error)) throw error
          reply = await post('/qwenwork/login', {}, 30_000)
        }
        const raw = typeof reply?.url === 'string' ? reply.url : ''
        let loginUrl = ''
        if (raw !== '') {
          try {
            const target = new URL(raw)
            if (['http:', 'https:'].includes(target.protocol) && raw.length <= 2048) loginUrl = raw
          } catch { /* 不是绝对地址就当没有：卡片会让你手动点链接 */ }
        }
        return { accountId: 'qwenwork-login', loginUrl }
      }
      case 'login.poll': {
        const data = await api('/qwenwork/status', { timeout: 15_000 })
        const error = typeof data?.error === 'string' ? data.error : ''
        if (error !== '') return { done: true, success: false, error }
        if (data?.signedIn === true) {
          const rows = Array.isArray(data?.accounts) ? data.accounts : []
          if (rows.length > qwenLoginBaseline) {
            const fresh = rows[rows.length - 1]
            const login = String(fresh?.nickname ?? fresh?.email ?? '').trim() || '千问办公'
            return { done: true, success: true, login }
          }
          if (qwenLoginBaseline > 0) return { done: false }
          const account = data?.account ?? null
          const login = String(account?.email ?? account?.name ?? '').trim() || '千问办公'
          return { done: true, success: true, login }
        }
        return { done: false }
      }
      case 'degrade.test':
        return post('/qwenwork/degrade', { modelId }, 240_000)
      default:
// 宿主版本比这页新时可能多出几个方法；不认识的当作「这事没有」，
        return { ok: true, unsupported: String(method) }
    }
  }
  call.transport = () => QWENWORK_TRANSPORT
  return call
}

export { QWENWORK_TRANSPORT, qwenworkModelsOf, formatQwenFetchedAt, createQwenWorkRpc }
