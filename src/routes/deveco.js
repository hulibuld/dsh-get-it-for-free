import { readJson } from '../app/helpers.js'

export async function handleDevecoRoutes(ctx) {
  const { req, url, routePath, method, send, deps } = ctx
  if (!routePath.startsWith('/deveco/')) return false
  if (method === 'GET' && routePath === '/deveco/status') {
    try {
      const force = url.searchParams.get('refresh') === '1'
      const state = await deps.deveco.status()
      if (force && state?.signedIn === true) {
        const refreshed = await deps.deveco.refreshCatalog({ force: true })
        send(200, { ...state, refreshError: refreshed?.error ?? '', catalogSource: refreshed?.ok === true ? 'remote' : state.catalogSource })
        return true
      }
      send(200, state)
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/deveco/login') {
    try {
      send(200, await deps.deveco.login())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/deveco/login/cancel') {
    try {
      send(200, deps.deveco.cancelLogin())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/deveco/logout') {
    try {
      send(200, deps.deveco.logout())
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/deveco/refresh') {
    try {
      send(200, await deps.deveco.refreshCatalog({ force: true }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/deveco/models/toggle') {
    try {
      const body = await readJson(req)
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
      send(200, deps.deveco.setModelsDisabled({ ids, disabled: body?.disabled !== false }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  return false
}
