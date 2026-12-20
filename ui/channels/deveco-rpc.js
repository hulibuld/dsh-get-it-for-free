import { api, post } from '../rpc.js'
import { callOrMissing, parsePayload, statusTimeout, validateLoginUrl, wrapRpc } from './http-rpc-helpers.js'

const DEVECO_TRANSPORT = { name: 'deveco-rest' }

function createDevecoRpc() {
  let loginBaseline = 0
  return wrapRpc(DEVECO_TRANSPORT, async (method, payload, timeoutMs) => {
    const { modelId, disabled } = parsePayload(payload)
    const readStatus = statusTimeout(timeoutMs)
    const load = (timeout = readStatus) => api('/deveco/status', { timeout })
    switch (method) {
      case 'account.list': {
        const data = await load()
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        return {
          accounts: rows.map(row => ({
            id: row.id, nickname: row.nickname || 'DevEco Code', enabled: row.enabled !== false,
            dead: row.dead === true, deadReason: typeof row.deadReason === 'string' ? row.deadReason : '',
            expiresAt: 0, refreshable: true, online: data?.signedIn === true,
          })),
          activeAccountId: typeof data?.activeAccountId === 'string' ? data.activeAccountId : '',
        }
      }
      case 'model.list': {
        const data = await load()
        // 没登录就不给目录，防止卡片自动关闭整批模型。
        if (data?.signedIn !== true) return { models: [], catalogFallback: false, lastFetchedAt: 0 }
        const rows = Array.isArray(data?.models) ? data.models : []
        return {
          models: rows.map(row => ({ id: row.id, name: row.name || row.id, disabled: row.disabled === true, dead: false, isFree: true })),
          catalogFallback: data?.catalogSource !== 'remote',
          lastFetchedAt: Number(data?.catalogFetchedAt ?? 0),
        }
      }
      case 'model.refresh': {
        const value = await callOrMissing(() => post('/deveco/refresh', {}, 60_000), null)
        if (value === null) return { refreshed: [] }
        if (value?.ok === false) throw new Error(String(value?.error ?? '刷新失败'))
        return { refreshed: ['deveco'], value }
      }
      case 'model.setDisabled':
        return post('/deveco/models/toggle', { ids: [modelId], disabled }, 30_000)
      case 'model.setAllDisabled': {
        const data = await load()
        const ids = (Array.isArray(data?.models) ? data.models : []).map(row => row.id).filter(Boolean)
        return post('/deveco/models/toggle', { ids, disabled }, 60_000)
      }
      case 'model.clearDead':
      case 'account.update':
      case 'account.use':
        return { ok: true }
      case 'credits.status':
      case 'credits.balances':
        return { accounts: [] }
      case 'account.test': {
        try {
          const value = await post('/deveco/refresh', {}, 60_000)
          return value?.ok === true
            ? { ok: true, ms: 0, message: `目录已刷新（${Number(value.count ?? 0)} 个模型）` }
            : { ok: false, ms: 0, message: String(value?.error ?? '刷新失败') }
        } catch (error) {
          return { ok: false, ms: 0, message: String(error?.message ?? error).slice(0, 120) }
        }
      }
      case 'account.refresh': {
        try {
          const value = await post('/deveco/refresh', {}, 60_000)
          return { ok: value?.ok === true, message: String(value?.error ?? '') }
        } catch (error) {
          return { ok: false, message: String(error?.message ?? error).slice(0, 120) }
        }
      }
      case 'account.delete':
        return post('/deveco/logout', {}, 25_000)
      case 'account.create': {
        const before = await load(15_000).catch(() => null)
        loginBaseline = Array.isArray(before?.accounts) ? before.accounts.length : 0
        const reply = await post('/deveco/login', {}, 30_000)
        return { accountId: 'deveco-login', loginUrl: validateLoginUrl(reply?.url) }
      }
      case 'login.cancel':
        try { return await post('/deveco/login/cancel', {}, 15_000) } catch { return { pending: false, cancelled: false } }
      case 'login.poll': {
        const data = await load(20_000)
        const state = data?.login ?? null
        if (state?.pending === true) return { done: false }
        if (typeof state?.error === 'string' && state.error !== '') return { done: true, success: false, error: state.error }
        if (data?.signedIn !== true) return { done: false }
        const rows = Array.isArray(data?.accounts) ? data.accounts : []
        if (rows.length === 0 || (loginBaseline > 0 && rows.length <= loginBaseline && state?.ok !== true)) return { done: false }
        return { done: true, success: true, login: String(rows[rows.length - 1]?.nickname ?? '').trim() || 'DevEco Code' }
      }
      default:
        return { ok: true, unsupported: String(method) }
    }
  })
}

export { DEVECO_TRANSPORT, createDevecoRpc }
