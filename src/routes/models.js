import { buildSummary, httpError, readJson } from '../app/helpers.js'
import { CODE, UpstreamError } from '../http.js'
import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /model-sync': ({ deps }) => deps.modelSync.status(),
  'POST /model-sync/run': ({ deps }) => deps.modelSync.run({ reason: '手动同步' }),
  'POST /refresh': async ({ deps }) => { await deps.refreshCatalog({ probe: true, force: true }); return { ok: true, ...buildSummary(deps) } },
  'POST /reprobe': async ({ deps }) => { await deps.refreshAvailability(true); return { ok: true, ...buildSummary(deps) } },
}

export async function handleModelRoutes(ctx) {
  if (ctx.method === 'POST' && ctx.routePath === '/bench') {
    const { req, res, send, deps } = ctx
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
  return dispatchRoutes(ctx, ROUTES)
}
