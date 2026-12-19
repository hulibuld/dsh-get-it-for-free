import { buildSummary, httpError, readJson } from '../app/helpers.js'
import { CODE, UpstreamError } from '../http.js'

export async function handleModelRoutes(ctx) {
  const { req, res, routePath, method, send, deps } = ctx
  if (method === 'GET' && routePath === '/model-sync') {
    send(200, deps.modelSync.status())
    return true
  }
  if (method === 'POST' && routePath === '/model-sync/run') {
    try {
      send(200, await deps.modelSync.run({ reason: '手动同步' }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/refresh') {
    await deps.refreshCatalog({ probe: true, force: true })
    send(200, { ok: true, ...buildSummary(deps) })
    return true
  }
  if (method === 'POST' && routePath === '/reprobe') {
    await deps.refreshAvailability(true)
    send(200, { ok: true, ...buildSummary(deps) })
    return true
  }
  if (method === 'POST' && routePath === '/bench') {
    const body = await readJson(req)
    const controller = new AbortController()
    const abort = () => controller.abort(new UpstreamError('Text test cancelled', CODE.aborted))
    res.once?.('close', abort)
    try {
      const result = await deps.testModel(String(body.model ?? ''), body.effort === undefined ? undefined : String(body.effort), { signal: controller.signal })
      if (!controller.signal.aborted) send(200, result)
    } catch (error) {
      if (!controller.signal.aborted) throw httpError(error.status === 404 ? 404 : error.code === CODE.timeout ? 504 : 502, String(error.message ?? error))
    } finally {
      res.removeListener?.('close', abort)
    }
    return true
  }
  return false
}
