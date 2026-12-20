import { api, post } from '../rpc.js'
import {
  callOrMissing,
  emptyCreditRow,
  normalizeModels,
  parsePayload,
  singleAccountRow,
  statusTimeout,
  validateLoginUrl,
  wrapRpc,
} from './http-rpc-helpers.js'

const QWENWORK_TRANSPORT = { name: 'qwenwork-rest' }
const qwenworkModelsOf = normalizeModels

function formatQwenFetchedAt(ts) {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return '--:--'
  const d = new Date(n)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function createQwenWorkRpc() {
  let loginBaseline = 0
  return wrapRpc(QWENWORK_TRANSPORT, async (method, payload, timeoutMs) => {
    const { body, modelId, accountId, disabled } = parsePayload(payload)
    const readStatus = statusTimeout(timeoutMs)
    const load = (timeout = readStatus) => api('/qwenwork/status', { timeout })
    switch (method) {
      case 'account.list': {
        const data = await load()
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length > 0) return { accounts: rows, activeAccountId: data?.activeAccountId ?? '' }
        if (data?.signedIn !== true) return { accounts: [] }
        const nickname = String(data?.account?.name ?? data?.account?.email ?? '').trim() || '千问办公'
        return { accounts: [singleAccountRow('qwenwork', nickname)] }
      }
      case 'model.list': {
        const data = await load()
        return { models: qwenworkModelsOf(data), catalogFallback: data?.catalogFallback === true, lastFetchedAt: Number(data?.lastFetchedAt ?? 0) }
      }
      case 'model.refresh': {
        const value = await callOrMissing(() => post('/qwenwork/reload', {}, 180_000), null)
        if (value === null) return { refreshed: [] }
        const reason = value !== null && typeof value === 'object' && 'refreshError' in value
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
        const data = await load()
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        return { accounts: rows.map(row => emptyCreditRow(row.id)) }
      }
      case 'credits.balances': {
        const data = await load()
        const rows = Array.isArray(data?.accounts) ? data.accounts.filter(row => row.enabled !== false) : []
        if (rows.length === 0) return { accounts: [] }
        const accounts = await Promise.all(rows.map(async row => {
          const nickname = row.nickname ?? '千问办公'
          try {
            const value = await api(`/qwenwork/quota?accountId=${encodeURIComponent(row.id)}`, { timeout: 90_000 })
            if (value?.signedIn !== true) return { accountId: row.id, nickname, balance: null, error: String(value?.error ?? '') }
            const quota = value?.quota ?? null
            const total = Number.isFinite(quota?.remaining) ? quota.remaining : Number.isFinite(quota?.left) ? quota.left : 0
            return { accountId: row.id, nickname, balance: { total, unit: typeof quota?.unit === 'string' && quota.unit !== '' ? quota.unit : '' } }
          } catch (error) {
            return { accountId: row.id, nickname, balance: null, error: String(error?.message ?? error) }
          }
        }))
        return { accounts }
      }
      case 'account.test': {
        const result = await post('/qwenwork/test', accountId === '' ? {} : { accountId }, 180_000)
        const ok = result?.ok === true
        return {
          ok, ms: Number(result?.ms ?? result?.totalMs ?? 0), latencyMs: Number(result?.firstMs ?? 0),
          message: ok ? String(result?.message ?? result?.text ?? '').slice(0, 80) : String(result?.message ?? result?.error ?? '失败'),
        }
      }
      case 'account.refresh': {
        try {
          const result = await post('/qwenwork/renew', accountId === '' ? {} : { accountId }, 90_000)
          return { ok: result?.ok === true }
        } catch { return { ok: false } }
      }
      case 'account.update':
        return accountId === '' ? { ok: false } : post('/qwenwork/accounts/update', { accountId, patch: body.patch ?? {} }, 30_000)
      case 'account.delete':
        return accountId !== '' ? post('/qwenwork/accounts/remove', { accountId }, 25_000) : post('/qwenwork/logout', {}, 25_000)
      case 'account.use':
        return accountId === '' ? { ok: false } : post('/qwenwork/accounts/use', { accountId }, 60_000)
      case 'account.create': {
        const before = await load(15_000).catch(() => null)
        loginBaseline = Array.isArray(before?.accounts) ? before.accounts.length : 0
        const reply = await callOrMissing(() => post('/qwenwork/accounts/create', {}, 30_000), () => post('/qwenwork/login', {}, 30_000))
        return { accountId: 'qwenwork-login', loginUrl: validateLoginUrl(reply?.url) }
      }
      case 'login.poll': {
        const data = await load(15_000)
        const error = typeof data?.error === 'string' ? data.error : ''
        if (error !== '') return { done: true, success: false, error }
        if (data?.signedIn !== true) return { done: false }
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length > loginBaseline) {
          const fresh = rows[rows.length - 1]
          return { done: true, success: true, login: String(fresh?.nickname ?? fresh?.email ?? '').trim() || '千问办公' }
        }
        if (loginBaseline > 0) return { done: false }
        return { done: true, success: true, login: String(data?.account?.email ?? data?.account?.name ?? '').trim() || '千问办公' }
      }
      case 'degrade.test':
        return post('/qwenwork/degrade', { modelId }, 240_000)
      default:
        return { ok: true, unsupported: String(method) }
    }
  })
}

export { QWENWORK_TRANSPORT, qwenworkModelsOf, formatQwenFetchedAt, createQwenWorkRpc }
