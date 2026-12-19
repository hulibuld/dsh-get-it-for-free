import { api, post, isMissingRoute } from '../rpc.js'

// 让 sameChannelTransport 认为「传输没换过」，卡片不会每隔 500ms 重挂。
const DOUBAO_TRANSPORT = { name: 'doubao-rest' }
function createDoubaoRpc() {
  const call = async (method, payload, timeoutMs) => {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    const accountId = typeof body.accountId === 'string' ? body.accountId : ''
    const modelId = typeof body.modelId === 'string' ? body.modelId : ''
    const readStatus = timeoutMs && timeoutMs > 30_000 ? 60_000 : 30_000
    switch (method) {
      case 'account.list': {
        const data = await api('/doubao/status', { timeout: readStatus })
        return {
          accounts: (data?.accounts ?? []).map(row => ({
            id: row.id,
            nickname: row.accountName || row.name || row.id,
            enabled: row.enabled !== false,
            expiresAt: 0,
            refreshable: true,
            online: row.online === true,
          })),
        }
      }
      case 'model.list': {
        const data = await api('/doubao/status', { timeout: readStatus })
        const merged = new Map()
        for (const account of data?.accounts ?? []) {
          for (const model of account.modelList ?? []) {
            const previous = merged.get(model.id)
            const disabled = model.disabled === true
            if (previous === undefined) merged.set(model.id, { id: model.id, name: model.name || model.id, disabled, dead: false, isFree: String(model.ratio ?? '') === '0' })
            else if (!disabled) previous.disabled = false
          }
        }
        return { models: [...merged.values()] }
      }
      case 'model.refresh': {
        let value
        try {
// force：手点刷新要穿透 provider 的 10 分钟目录缓存，否则 10 分钟内
          value = await post('/doubao/refresh', { part: 'models', force: true }, 180_000)
        } catch (error) {
          if (isMissingRoute(error)) return { refreshed: [] }
          throw error
        }
// 不自己判一次，全账号登录态失效也会被当成「模型目录已刷新」。
        const accounts = Array.isArray(value?.accounts) ? value.accounts : []
        if (accounts.length > 0 && accounts.every(row => !(Array.isArray(row?.modelList) && row.modelList.length > 0))) {
          const broken = accounts.find(row => row?.error !== null && row?.error !== undefined)
            ?? accounts.find(row => row?.modelsError !== null && row?.modelsError !== undefined)
          const reason = String(broken?.error?.message ?? broken?.modelsError?.message ?? '')
          throw new Error(reason === '' ? '豆包没有返回任何模型，账号可能都已失效' : reason)
        }
        return { refreshed: ['doubao'], value }
      }
      case 'model.setDisabled':
        return post('/doubao/models/toggle', { ids: [modelId], disabled: body.disabled !== false }, 30_000)
      case 'model.setAllDisabled':
        return post('/doubao/models/toggle', { all: true, disabled: body.disabled !== false }, 60_000)
      case 'model.clearDead':
        return { ok: true }
      case 'credits.status': {
        const data = await api('/doubao/status', { timeout: readStatus })
        return {
          accounts: (data?.accounts ?? []).map(row => {
            const last = row.lastCheckin ?? null
            const today = last !== null && typeof last.at === 'number'
              && new Date(last.at).toDateString() === new Date().toDateString()
            return {
              accountId: row.id,
              status: {
                todayCheckedIn: today && ['claimed', 'already'].includes(String(last.status ?? '')),
                todayCredit: 0,
                lastCheckinAt: last?.at ?? 0,
                lastStatus: last?.status ?? '',
              },
            }
          }),
        }
      }
      case 'credits.balances': {
        let data = await api('/doubao/status', { timeout: readStatus })
        const missing = (data?.accounts ?? []).filter(row => row?.quota === null || row?.quota === undefined)
        if (missing.length === (data?.accounts ?? []).length) {
          data = await api('/doubao/status?refresh=1', { timeout: 90_000 }).catch(() => data)
        } else if (missing.length > 0) {
          for (const row of missing) {
            await post('/doubao/refresh', { id: row.id, part: 'quota' }, 60_000).catch(() => { })
          }
          data = await api('/doubao/status', { timeout: readStatus }).catch(() => data)
        }
        return {
          accounts: (data?.accounts ?? []).map(row => ({
            accountId: row.id,
            nickname: row.accountName || row.name || row.id,
            balance: row.quota ? {
              total: Number(row.quota.left ?? 0),
              packages: (row.quota?.windows ?? []).map(window => ({ name: window.label ?? window.kind, remaining: window.left })),
            } : null,
            error: row.quota ? undefined : String(row.quotaError ?? '余额接口没有返回数据'),
          })),
        }
      }
      case 'account.create': {
// 我们自己的登录流会开一扇干净的浏览器窗口，不需要宿主再开 popup。
        await post('/doubao/login', {}, 30_000)
        return { accountId: 'doubao-login', loginUrl: '' }
      }
      case 'login.poll': {
        const state = await api('/doubao/login', { timeout: 15_000 })
        const status = String(state?.status ?? '')
        if (status === 'done') return { done: true, success: true, login: String(state?.account?.accountName ?? state?.account?.name ?? '') }
        if (status === 'error') return { done: true, success: false, error: String(state?.error ?? '登录失败') }
        if (status === 'canceled') return { done: true, success: false, error: '已取消' }
        return { done: false }
      }
      case 'account.test': {
        const result = await post('/doubao/degrade', { id: accountId, modelId: '0' }, 180_000)
        return {
          ok: result?.ok === true,
          ms: Number(result?.totalMs ?? 0),
          latencyMs: Number(result?.firstMs ?? 0),
          message: result?.ok === true ? String(result?.text ?? '').slice(0, 80) : String(result?.message ?? '失败'),
          error: result?.ok === true ? undefined : String(result?.message ?? '失败'),
        }
      }
      case 'account.refresh':
        await post('/doubao/refresh', { id: accountId, part: 'all' }, 120_000)
        return { ok: true }
      case 'account.update':
        return post('/doubao/accounts/update', {
          id: accountId,
          enabled: body.patch?.enabled !== false,
        }, 20_000)
      case 'account.delete':
        return post('/doubao/accounts/remove', { id: accountId }, 20_000)
      case 'degrade.test':
        return post('/doubao/degrade', { id: accountId, modelId }, 240_000)
      default:
// 宿主版本比这页新时可能多出几个方法；不认识的当作「这事没有」，
        return { ok: true, unsupported: String(method) }
    }
  }
  call.transport = () => DOUBAO_TRANSPORT
  return call
}

// 认为「没换过传输」，卡片不会每 500ms 重挂一次。

export { DOUBAO_TRANSPORT, createDoubaoRpc }
