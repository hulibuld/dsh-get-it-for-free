import { noteRpcBridge, readChannelStatuses, readJson } from '../app/helpers.js'
import { dispatchRoutes, errorText } from './helpers.js'

const ROUTES = {
  'GET /codearts/refresh': ({ deps }) => ({ last: deps.codeArtsRefreshLast() }),
  'POST /codearts/refresh': { body: true, fn: ({ deps }, body) => deps.codeArtsRefresh({ force: body?.force === true }) },
  'GET /qoder/checkin': ({ deps }) => ({ last: deps.qoderCheckinLast() }),
  'POST /qoder/checkin': { body: true, fn: ({ deps }, body) => deps.qoderCheckin({ force: body?.force === true }) },
  'GET /eac/status': ({ deps }) => deps.eacAuth.status(),
  'POST /eac/logout': ({ deps }) => deps.eacAuth.logout(),
}

// 续期结果是上一轮 sweep 的快照：只有它记录的访问令牌到期时间仍与账号池一致时才可信。
// 账号重新登录或令牌已续期后，旧快照里的 needsRelogin / 过期天数不能再覆盖新状态。
export function mergeCodeArtsRefresh(accounts, last) {
  const byId = new Map((last?.accounts ?? []).map(entry => [entry.id, entry]))
  return accounts.map(row => {
    const auth = byId.get(row.id)
    const toMs = value => (typeof value === 'string' ? Date.parse(value) : Number(value))
    const sweepMs = toMs(auth?.newExpiresAt ?? auth?.expiresAt)
    const rowMs = toMs(row?.expiresAt)
    if (auth === undefined || !Number.isFinite(sweepMs) || !Number.isFinite(rowMs) || sweepMs !== rowMs) return row
    const merged = auth.authExpiresAt !== undefined || auth.authDaysLeft !== undefined
      ? { ...row, authExpiresAt: auth.authExpiresAt ?? null, authDaysLeft: auth.authDaysLeft ?? null }
      : row
    return auth.needsRelogin === true || merged.needsRelogin === true
      ? { ...merged, needsRelogin: true, needsReloginAt: auth.needsReloginAt ?? merged.needsReloginAt ?? null }
      : merged
  })
}

const ANY_METHOD_ROUTES = {
  '/cli-lane/status': { fn: ({ url, deps }) => deps.cliLane.status({ force: url.searchParams.get('refresh') === '1' }) },
  '/cli-lane/self-test': {
    fn: ({ deps }) => deps.cliLane.selfTest({}),
    formatError: error => ({ ok: false, code: 'CLI_SELFTEST_FAILED', message: errorText(error) }),
  },
  '/antigravity/status': { fn: ({ url, deps }) => deps.cliLane.antigravityStatus({ force: url.searchParams.get('refresh') === '1' }) },
  '/antigravity/self-test': {
    fn: ({ deps }) => deps.cliLane.antigravitySelfTest({}),
    formatError: error => ({ ok: false, code: 'CLI_SELFTEST_FAILED', message: errorText(error) }),
  },
  '/mimo/status': { fn: ({ url, deps }) => deps.mimo.status({ force: url.searchParams.get('refresh') === '1' }) },
}

export async function handleChannelRoutes(ctx) {
  const { req, url, routePath, method, send, deps } = ctx
  if (method === 'POST' && routePath === '/rpc') {
    const body = await readJson(req)
    const name = typeof body?.method === 'string' ? body.method : ''
    if (name === '') { send(400, { error: 'method required' }); return true }
    const inProcess = typeof deps.inProcessRpc === 'function' ? deps.inProcessRpc() : undefined
    const rpc = typeof inProcess === 'function'
      ? (_a, _b, message) => inProcess(message.method, message.payload)
      : (typeof deps.rpcCall === 'function' ? deps.rpcCall() : undefined)
    if (typeof rpc !== 'function') { send(503, { error: 'connection.rpc unavailable' }); return true }
    const startedAt = Date.now()
    try {
      let reply = await rpc('/api', 'channel-pack', { method: name, payload: body?.payload })
      if (name === 'account.list' && body?.payload?.provider === 'codearts' && reply?.ok === true && Array.isArray(reply?.value?.accounts)) {
        const last = typeof deps.codeArtsRefreshLast === 'function' ? deps.codeArtsRefreshLast() : null
        reply = { ...reply, value: { ...reply.value, accounts: mergeCodeArtsRefresh(reply.value.accounts, last) } }
      }
      noteRpcBridge(name, Date.now() - startedAt, reply, undefined)
      send(200, { ok: true, reply })
    } catch (error) {
      noteRpcBridge(name, Date.now() - startedAt, undefined, error)
      send(502, { ok: false, error: errorText(error) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/channels') {
    const listed = await readChannelStatuses(provider => {
      const direct = deps.inProcessCatalog
      return typeof direct === 'function' ? direct(provider) : undefined
    })
    for (const [id, handle] of [['deveco', deps.deveco], ['capy', deps.capy], ['deepseek-web', deps.deepseekWeb]]) {
      try {
        const state = handle?.status?.() ?? null
        if (state !== null && typeof state === 'object') {
          const accountRows = Array.isArray(state.accounts) ? state.accounts : []
          const modelRows = Array.isArray(state.models) ? state.models : []
          listed.statuses[id] = {
            accounts: { total: accountRows.length, enabled: accountRows.filter(row => row?.enabled !== false).length },
            models: { total: modelRows.length, disabled: modelRows.filter(row => row?.disabled === true).length },
            closed: accountRows.length > 0 && accountRows.every(row => row?.enabled === false),
          }
        }
      } catch { /* 单个通道读不出来不拖垮整张表 */ }
    }
    send(200, listed)
    return true
  }
  if (Object.hasOwn(ANY_METHOD_ROUTES, routePath)) {
    const spec = ANY_METHOD_ROUTES[routePath]
    try { send(200, await spec.fn(ctx)) }
    catch (error) { send(500, spec.formatError ? spec.formatError(error) : { error: errorText(error) }) }
    return true
  }
  if (method === 'POST' && routePath === '/eac/login/start') {
    const started = await deps.eacAuth.start()
    send(started.error === undefined ? 200 : 404, started.error === undefined ? started : { error: started.error })
    return true
  }
  if (method === 'GET' && routePath === '/eac/login/poll') {
    const polled = await deps.eacAuth.poll(url.searchParams.get('link') ?? '')
    send(polled.error === undefined ? 200 : polled.error === 'bad-link' ? 400 : polled.error === 'no-lane' ? 404 : 502, polled)
    return true
  }
  if (method === 'POST' && routePath === '/eac/login/cancel') {
    const cancelled = deps.eacAuth.cancel(url.searchParams.get('link') ?? '')
    send(cancelled.error === undefined ? 200 : 400, cancelled)
    return true
  }
  return dispatchRoutes(ctx, ROUTES)
}
