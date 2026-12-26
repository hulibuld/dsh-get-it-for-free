import { api, post, isMissingRoute } from '../rpc.js'

const parsePayload = payload => {
  const body = payload !== null && typeof payload === 'object' ? payload : {}
  return {
    body,
    accountId: typeof body.accountId === 'string' ? body.accountId : '',
    modelId: typeof body.modelId === 'string' ? body.modelId : '',
    disabled: body.disabled !== false,
  }
}

const statusTimeout = (timeoutMs, longMs = 60_000) => timeoutMs && timeoutMs > 30_000 ? longMs : 30_000

const validateLoginUrl = raw => {
  const value = typeof raw === 'string' ? raw : ''
  if (value === '') return ''
  try {
    const target = new URL(value)
    return ['http:', 'https:'].includes(target.protocol) && value.length <= 2048 ? value : ''
  } catch {
    return ''
  }
}

const callOrMissing = async (fn, fallback) => {
  try {
    return await fn()
  } catch (error) {
    if (isMissingRoute(error)) return typeof fallback === 'function' ? await fallback() : fallback
    throw error
  }
}

const wrapRpc = (transport, handler) => {
  handler.transport = () => transport
  return handler
}

const countStatus = (accounts, models, extra = {}) => ({
  ...extra,
  accounts: { total: accounts.length, enabled: accounts.filter(row => row?.enabled !== false).length },
  models: { total: models.length, disabled: models.filter(row => row?.disabled === true).length },
})

const emptyStatus = (extra = {}) => ({
  ...extra,
  accounts: { total: 0, enabled: 0 },
  models: { total: 0, disabled: 0 },
})

const singleAccountRow = (id, nickname) => ({
  id,
  nickname,
  enabled: true,
  active: true,
  expiresAt: 0,
  refreshable: true,
})

const emptyCreditRow = accountId => ({
  accountId,
  status: { todayCheckedIn: false, todayCredit: 0, lastCheckinAt: 0, lastStatus: '' },
})

const mapAccounts = (rows, fallbackId, fallbackName) => {
  if (rows.length > 0) return { accounts: rows }
  return { accounts: [singleAccountRow(fallbackId, fallbackName)] }
}

const normalizeModels = data => {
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

const createStandardChannelRpc = (prefix, { name = `${prefix.replace(/^\//, '')}-rest`, defaultAccountId, defaultAccountName, extraHandlers = {} } = {}) => {
  const transport = { name }
  const base = prefix.replace(/\/+$/, '')
  const providerId = base.slice(1)
  return wrapRpc(transport, async (method, payload, timeoutMs) => {
    if (typeof extraHandlers[method] === 'function') {
      return extraHandlers[method](payload, timeoutMs)
    }
    const { body, modelId, disabled } = parsePayload(payload)
    const readStatus = statusTimeout(timeoutMs)
    const load = (timeout = readStatus) => api(`${base}/status`, { timeout })
    switch (method) {
      case 'status':
        return load()
      case 'account.list':
      case 'accounts.list': {
        const data = await load()
        if (data?.signedIn !== true) return { accounts: [], activeAccountId: '' }
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        const mapped = mapAccounts(rows, defaultAccountId ?? `${providerId}-default`, defaultAccountName ?? data?.accountName ?? providerId)
        return {
          accounts: mapped.accounts.map(row => ({ ...row, online: true })),
          activeAccountId: mapped.accounts[0]?.id ?? '',
        }
      }
      case 'model.list':
      case 'models.list': {
        const data = await load()
        if (data?.signedIn !== true) return { models: [], catalogFallback: false, lastFetchedAt: 0 }
        return {
          models: normalizeModels(data).map(row => ({ ...row, isFree: true })),
          catalogFallback: false,
          lastFetchedAt: 0,
        }
      }
      case 'model.refresh':
      case 'models.refresh':
      case 'refresh': {
        const value = await callOrMissing(() => post(`${base}/refresh`, {}, 60_000), null)
        return { refreshed: [providerId], value }
      }
      case 'model.setDisabled':
      case 'models.toggle':
        return post(`${base}/models/toggle`, { ids: [modelId], disabled }, 30_000)
      case 'model.setAllDisabled':
      case 'models.toggleAll': {
        let ids = Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
        if (ids.length === 0) {
          const data = await load()
          ids = normalizeModels(data).map(row => row.id)
        }
        return post(`${base}/models/toggle`, { ids, disabled }, 60_000)
      }
      case 'model.clearDead':
      case 'account.update':
      case 'account.use':
        return { ok: true }
      case 'credits.status':
      case 'credits.balances':
        return { accounts: [] }
      case 'degrade.test':
        return { ok: true, unsupported: 'degrade.test' }
      case 'apikey.status':
        return { has: false, prefix: '', length: 0, path: '', unsupported: 'apikey.status' }
      case 'dailyLogin.state':
        return { supported: false, auto: false, last: null }
      case 'account.test':
      case 'account.refresh': {
        try {
          const value = await callOrMissing(() => post(`${base}/refresh`, {}, 60_000), { ok: true })
          return { ok: value?.ok !== false, ms: 0, message: String(value?.error ?? '') }
        } catch (error) {
          return { ok: false, ms: 0, message: String(error?.message ?? error).slice(0, 120) }
        }
      }
      case 'account.delete':
      case 'logout':
        return post(`${base}/logout`, {}, 25_000)
      case 'login.window': {
        const reply = await post(`${base}/login`, body, timeoutMs && timeoutMs > 60_000 ? timeoutMs : 360_000)
        return reply ?? { ok: false, error: '登录窗没有响应' }
      }
      case 'account.create':
      case 'login': {
        const reply = await post(`${base}/login`, body, 60_000)
        return { accountId: `${providerId}-login`, loginUrl: validateLoginUrl(reply?.url), ...reply }
      }
      case 'login.poll': {
        const data = await load(20_000)
        if (data?.loginPending === true) return { done: false }
        if (data?.signedIn === true) {
          const rows = Array.isArray(data?.accounts) ? data.accounts : []
          return { done: true, success: true, login: String(rows[0]?.nickname ?? defaultAccountName ?? providerId) }
        }
        return { done: true, success: false, error: String(data?.error ?? '') || '登录未完成' }
      }
      case 'login.cancel':
        try { return await post(`${base}/login/cancel`, {}, 15_000) } catch { return { pending: false, cancelled: false } }
      default:
        return { ok: true, unsupported: String(method) }
    }
  })
}

export {
  parsePayload,
  statusTimeout,
  validateLoginUrl,
  callOrMissing,
  wrapRpc,
  countStatus,
  emptyStatus,
  singleAccountRow,
  emptyCreditRow,
  mapAccounts,
  normalizeModels,
  createStandardChannelRpc,
}
