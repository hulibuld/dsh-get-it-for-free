import { readJson } from '../app/helpers.js'

export async function handleQwenWorkRoutes(ctx) {
  const { req, url, routePath, method, send, deps } = ctx
  if (!routePath.startsWith('/qwenwork/')) return false
  if (method === 'GET' && routePath === '/qwenwork/status') {
    try {
      send(200, await deps.qwenwork.status())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/login') {
    try {
      send(200, deps.qwenwork.login())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/logout') {
    try {
      send(200, await deps.qwenwork.logout())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/reload') {
    try {
      send(200, await deps.qwenwork.reload())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/qwenwork/quota') {
    try {
      send(200, await deps.qwenwork.quota(url.searchParams.get('accountId') ?? ''))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/renew') {
    try {
      const body = await readJson(req)
      send(200, await deps.qwenwork.renew(body?.accountId))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/models/toggle') {
    try {
      const body = await readJson(req)
      const disabled = body?.disabled !== false
      if (body?.all === true) {
        send(200, deps.qwenwork.setAllModelsDisabled(disabled))
        return true
      }
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
      if (ids.length === 0) {
        const current = await deps.qwenwork.status()
        const off = (current?.modelList ?? []).filter(row => row.disabled === true).map(row => row.id)
        send(200, { disabledModels: off })
        return true
      }
      let last = { disabledModels: [] }
      for (const id of ids) last = deps.qwenwork.setModelDisabled(id, disabled)
      send(200, last)
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/degrade') {
    try {
      const body = await readJson(req)
      const modelId = typeof body?.modelId === 'string' ? body.modelId : ''
      send(200, await deps.qwenwork.degrade(modelId))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/test') {
    try {
      const body = await readJson(req)
      send(200, await deps.qwenwork.test(body?.accountId))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/qwenwork/accounts') {
    try {
      send(200, deps.qwenwork.accounts())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/accounts/create') {
    try {
      send(200, await deps.qwenwork.accountCreate())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/accounts/use') {
    try {
      send(200, await deps.qwenwork.accountUse(await readJson(req)))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/accounts/update') {
    try {
      send(200, await deps.qwenwork.accountUpdate(await readJson(req)))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/qwenwork/accounts/remove') {
    try {
      send(200, await deps.qwenwork.accountDelete(await readJson(req)))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  return false
}
