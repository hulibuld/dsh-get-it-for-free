import { api, post } from '../rpc.js'
import { callOrMissing, parsePayload, statusTimeout, wrapRpc } from './http-rpc-helpers.js'

const DOUBAO_TRANSPORT = { name: 'doubao-rest' }

function createDoubaoRpc() {
  return wrapRpc(DOUBAO_TRANSPORT, async (method, payload, timeoutMs) => {
    const { body, accountId, modelId, disabled } = parsePayload(payload)
    const readStatus = statusTimeout(timeoutMs)
    const load = (timeout = readStatus) => api('/doubao/status', { timeout })
    switch (method) {
      case 'account.list': {
        const data = await load()
        return {
          accounts: (data?.accounts ?? []).map(row => ({
            id: row.id, nickname: row.accountName || row.name || row.id,
            enabled: row.enabled !== false, expiresAt: 0, refreshable: true, online: row.online === true,
          })),
        }
      }
      case 'model.list': {
        const data = await load()
        const merged = new Map()
        for (const account of data?.accounts ?? []) {
          for (const model of account.modelList ?? []) {
            const previous = merged.get(model.id)
            const off = model.disabled === true
            if (previous === undefined) merged.set(model.id, { id: model.id, name: model.name || model.id, disabled: off, dead: false, isFree: String(model.ratio ?? '') === '0' })
            else if (!off) previous.disabled = false
          }
        }
        return { models: [...merged.values()] }
      }
      case 'model.refresh': {
        // force：手点刷新要穿透 provider 的 10 分钟目录缓存
        const value = await callOrMissing(() => post('/doubao/refresh', { part: 'models', force: true }, 180_000), null)
        if (value === null) return { refreshed: [] }
        const accounts = Array.isArray(value?.accounts) ? value.accounts : []
        if (accounts.length > 0 && accounts.every(row => !(Array.isArray(row?.modelList) && row.modelList.length > 0))) {
          const broken = accounts.find(row => row?.error != null) ?? accounts.find(row => row?.modelsError != null)
          const reason = String(broken?.error?.message ?? broken?.modelsError?.message ?? '')
          throw new Error(reason === '' ? '豆包没有返回任何模型，账号可能都已失效' : reason)
        }
        return { refreshed: ['doubao'], value }
      }
      case 'model.setDisabled':
        return post('/doubao/models/toggle', { ids: [modelId], disabled }, 30_000)
      case 'model.setAllDisabled':
        return post('/doubao/models/toggle', { all: true, disabled }, 60_000)
      case 'model.clearDead':
        return { ok: true }
      case 'credits.status': {
        const data = await load()
        const todayStr = new Date().toDateString()
        return {
          accounts: (data?.accounts ?? []).map(row => {
            const last = row.lastCheckin ?? null
            const today = last !== null && typeof last.at === 'number' && new Date(last.at).toDateString() === todayStr
            return {
              accountId: row.id,
              status: {
                todayCheckedIn: today && ['claimed', 'already'].includes(String(last.status ?? '')),
                todayCredit: 0, lastCheckinAt: last?.at ?? 0, lastStatus: last?.status ?? '',
              },
            }
          }),
        }
      }
      case 'credits.balances': {
        let data = await load()
        const accounts = data?.accounts ?? []
        const missing = accounts.filter(row => row?.quota == null)
        if (missing.length === accounts.length) {
          data = await api('/doubao/status?refresh=1', { timeout: 90_000 }).catch(() => data)
        } else if (missing.length > 0) {
          for (const row of missing) await post('/doubao/refresh', { id: row.id, part: 'quota' }, 60_000).catch(() => {})
          data = await load().catch(() => data)
        }
        return {
          accounts: (data?.accounts ?? []).map(row => ({
            accountId: row.id,
            nickname: row.accountName || row.name || row.id,
            balance: row.quota ? {
              total: Number(row.quota.left ?? 0),
              packages: (row.quota?.windows ?? []).map(win => ({ name: win.label ?? win.kind, remaining: win.left })),
            } : null,
            error: row.quota ? undefined : String(row.quotaError ?? '余额接口没有返回数据'),
          })),
        }
      }
      case 'account.create':
        await post('/doubao/login', {}, 30_000)
        return { accountId: 'doubao-login', loginUrl: '' }
      case 'login.poll': {
        const state = await load(15_000)
        const status = String(state?.status ?? '')
        if (status === 'done') return { done: true, success: true, login: String(state?.account?.accountName ?? state?.account?.name ?? '') }
        if (status === 'error') return { done: true, success: false, error: String(state?.error ?? '登录失败') }
        if (status === 'canceled') return { done: true, success: false, error: '已取消' }
        return { done: false }
      }
      case 'account.test': {
        const result = await post('/doubao/degrade', { id: accountId, modelId: '0' }, 180_000)
        const ok = result?.ok === true
        return {
          ok,
          ms: Number(result?.totalMs ?? 0),
          latencyMs: Number(result?.firstMs ?? 0),
          message: ok ? String(result?.text ?? '').slice(0, 80) : String(result?.message ?? '失败'),
          error: ok ? undefined : String(result?.message ?? '失败'),
        }
      }
      case 'account.refresh':
        await post('/doubao/refresh', { id: accountId, part: 'all' }, 120_000)
        return { ok: true }
      case 'account.update':
        return post('/doubao/accounts/update', { id: accountId, enabled: body.patch?.enabled !== false }, 20_000)
      case 'account.delete':
        return post('/doubao/accounts/remove', { id: accountId }, 20_000)
      case 'degrade.test':
        return post('/doubao/degrade', { id: accountId, modelId }, 240_000)
      default:
        return { ok: true, unsupported: String(method) }
    }
  })
}

export { DOUBAO_TRANSPORT, createDoubaoRpc }
