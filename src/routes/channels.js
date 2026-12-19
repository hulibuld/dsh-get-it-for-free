import { noteRpcBridge, readChannelStatuses, readJson } from '../app/helpers.js'

export async function handleChannelRoutes(ctx) {
  const { req, url, routePath, method, send, deps } = ctx
  if (method === 'POST' && routePath === '/rpc') {
    const body = await readJson(req)
    const name = typeof body?.method === 'string' ? body.method : ''
    if (name === '') {
      send(400, { error: 'method required' })
      return true
    }
    const inProcess = typeof deps.inProcessRpc === 'function' ? deps.inProcessRpc() : undefined
    const rpc = typeof inProcess === 'function'
      ? (channel, _channel, message) => inProcess(message.method, message.payload)
      : (typeof deps.rpcCall === 'function' ? deps.rpcCall() : undefined)
    if (typeof rpc !== 'function') {
      send(503, { error: 'connection.rpc unavailable' })
      return true
    }
    const startedAt = Date.now()
    try {
      let reply = await rpc('/api', 'channel-pack', { method: name, payload: body?.payload })
      if (name === 'account.list' && body?.payload?.provider === 'codearts' && reply?.ok === true && Array.isArray(reply?.value?.accounts)) {
        const last = typeof deps.codeArtsRefreshLast === 'function' ? deps.codeArtsRefreshLast() : null
        const byId = new Map((last?.accounts ?? []).map(entry => [entry.id, entry]))
        reply = {
          ...reply,
          value: {
            ...reply.value,
            accounts: reply.value.accounts.map(row => {
              const auth = byId.get(row.id)
              const merged = auth !== undefined && (auth.authExpiresAt !== undefined || auth.authDaysLeft !== undefined)
                ? { ...row, authExpiresAt: auth.authExpiresAt ?? null, authDaysLeft: auth.authDaysLeft ?? null }
                : row
              return auth?.needsRelogin === true || merged.needsRelogin === true
                ? { ...merged, needsRelogin: true, needsReloginAt: auth?.needsReloginAt ?? merged.needsReloginAt ?? null }
                : merged
            }),
          },
        }
      }
      noteRpcBridge(name, Date.now() - startedAt, reply, undefined)
      send(200, { ok: true, reply })
    } catch (error) {
      noteRpcBridge(name, Date.now() - startedAt, undefined, error)
      send(502, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/channels') {
    const listed = await readChannelStatuses(provider => {
      const direct = deps.inProcessCatalog
      return typeof direct === 'function' ? direct(provider) : undefined
    })
    try {
      const state = deps.deveco?.status?.() ?? null
      if (state !== null && typeof state === 'object') {
        const accountRows = Array.isArray(state.accounts) ? state.accounts : []
        const modelRows = Array.isArray(state.models) ? state.models : []
        listed.statuses.deveco = {
          accounts: { total: accountRows.length, enabled: accountRows.filter(row => row?.enabled !== false).length },
          models: { total: modelRows.length, disabled: modelRows.filter(row => row?.disabled === true).length },
          closed: accountRows.length > 0 && accountRows.every(row => row?.enabled === false),
        }
      }
    } catch { /* 单个通道读不出来不拖垮整张表 */ }
    send(200, listed)
    return true
  }
  if (method === 'GET' && routePath === '/codearts/refresh') {
    send(200, { last: deps.codeArtsRefreshLast() })
    return true
  }
  if (method === 'POST' && routePath === '/codearts/refresh') {
    try {
      const body = await readJson(req)
      send(200, await deps.codeArtsRefresh({ force: body?.force === true }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/qoder/checkin') {
    send(200, { last: deps.qoderCheckinLast() })
    return true
  }
  if (method === 'POST' && routePath === '/qoder/checkin') {
    try {
      const body = await readJson(req)
      send(200, await deps.qoderCheckin({ force: body?.force === true }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (routePath === '/cli-lane/status') {
    const force = url.searchParams.get('refresh') === '1'
    try {
      send(200, await deps.cliLane.status({ force }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (routePath === '/cli-lane/self-test') {
    try {
      send(200, await deps.cliLane.selfTest({}))
    } catch (error) {
      send(500, { ok: false, code: 'CLI_SELFTEST_FAILED', message: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (routePath === '/antigravity/status') {
    const force = url.searchParams.get('refresh') === '1'
    try {
      send(200, await deps.cliLane.antigravityStatus({ force }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (routePath === '/antigravity/self-test') {
    try {
      send(200, await deps.cliLane.antigravitySelfTest({}))
    } catch (error) {
      send(500, { ok: false, code: 'CLI_SELFTEST_FAILED', message: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (routePath === '/mimo/status') {
    const force = url.searchParams.get('refresh') === '1'
    try {
      send(200, await deps.mimo.status({ force }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/eac/login/start') {
    const started = await deps.eacAuth.start()
    send(started.error === undefined ? 200 : 404, started.error === undefined ? started : { error: started.error })
    return true
  }
  if (method === 'GET' && routePath === '/eac/login/poll') {
    const polled = await deps.eacAuth.poll(url.searchParams.get('link') ?? '')
    const status = polled.error === undefined ? 200 : polled.error === 'bad-link' ? 400 : polled.error === 'no-lane' ? 404 : 502
    send(status, polled)
    return true
  }
  if (method === 'POST' && routePath === '/eac/login/cancel') {
    const cancelled = deps.eacAuth.cancel(url.searchParams.get('link') ?? '')
    send(cancelled.error === undefined ? 200 : 400, cancelled)
    return true
  }
  if (method === 'GET' && routePath === '/eac/status') {
    send(200, await deps.eacAuth.status())
    return true
  }
  if (method === 'POST' && routePath === '/eac/logout') {
    send(200, await deps.eacAuth.logout())
    return true
  }
  return false
}
