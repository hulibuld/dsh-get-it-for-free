import { readJson } from '../app/helpers.js'

export async function handleMeooWebRoutes(ctx) {
  const { req, routePath, method, send, deps } = ctx
  if (!routePath.startsWith('/meooweb/')) return false
  if (method === 'GET' && routePath === '/meooweb/status') {
    try {
      send(200, await deps.meooWeb.status())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/login') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb.login(body?.text ?? body?.cookie ?? body?.token ?? ''))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/meooweb/accounts') {
    try {
      send(200, await deps.meooWeb.accounts())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/meooweb/credits') {
    try {
      send(200, await deps.meooWeb.credits())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/accounts/create') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb.accountCreate(body?.text ?? body?.cookie ?? body?.token ?? ''))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/accounts/use') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb.accountUse(body?.accountId))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/accounts/update') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb.accountUpdate(body?.accountId, body?.patch))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/accounts/remove') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb.accountRemove(body?.accountId))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/logout') {
    try {
      send(200, await deps.meooWeb.logout())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/meooweb/models') {
    try {
      send(200, await deps.meooWeb.models())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/models/refresh') {
    try {
      const rows = await deps.meooWeb.refresh({ force: true })
      send(200, { models: rows.map(row => ({ id: row.id, name: row.name })) })
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/test') {
    try {
      send(200, await deps.meooWeb.test())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/model/disabled') {
    try {
      const body = await readJson(req)
      send(200, deps.meooWeb.setModelDisabled(body?.id ?? body?.model, body?.disabled !== false))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/model/all') {
    try {
      const body = await readJson(req)
      send(200, deps.meooWeb.setAllModelsDisabled(body?.disabled !== false))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/login-window') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb.loginWindow({
        accountId: typeof body?.accountId === 'string' ? body.accountId : '',
        clear: body?.clear !== false,
      }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/meooweb/login-available') {
    try {
      send(200, deps.meooWeb.loginWindowAvailable())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/meooweb/apikey') {
    try {
      send(200, await deps.meooWeb['apikey.status']())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/apikey') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb['apikey.set'](body?.apiKey ?? body?.key ?? body?.text ?? ''))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/apikey/auto') {
    try {
      send(200, await deps.meooWeb['apikey.auto']())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/apikey/clear') {
    try {
      send(200, await deps.meooWeb['apikey.clear']())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/meooweb/daily-login') {
    try {
      send(200, await deps.meooWeb['dailyLogin.state']())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/daily-login') {
    try {
      send(200, await deps.meooWeb['dailyLogin.run']())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/meooweb/daily-login/auto') {
    try {
      const body = await readJson(req)
      send(200, await deps.meooWeb['dailyLogin.auto'](body?.enabled !== false))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  return false
}
