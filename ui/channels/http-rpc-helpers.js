import { isMissingRoute } from '../rpc.js'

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
}
