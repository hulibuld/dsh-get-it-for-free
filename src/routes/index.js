import { admissionMessage } from '../app/helpers.js'
import { tokenMatches } from '../launch-token.js'
import { isReadOnlyRoute, presentedToken, rejectionFor } from '../trust.js'
import { handleCapyRoutes } from './capy.js'
import { handleChannelRoutes } from './channels.js'
import { handleDeepSeekWebRoutes } from './deepseek-web.js'
import { handleDevecoRoutes } from './deveco.js'
import { handleDoubaoRoutes } from './doubao.js'
import { handleGatewayRoutes } from './gateway.js'
import { handleMeooWebRoutes } from './meoo-web.js'
import { handleModelRoutes } from './models.js'
import { handleQwenWorkRoutes } from './qwenwork.js'
import { handleSearchRoutes } from './search.js'
import { handleSettingsRoutes } from './settings.js'
import { handleTokenSaverRoutes } from './token-saver.js'

const ROUTE_HANDLERS = [
  handleSettingsRoutes,
  handleChannelRoutes,
  handleModelRoutes,
  handleDoubaoRoutes,
  handleDevecoRoutes,
  handleCapyRoutes,
  handleDeepSeekWebRoutes,
  handleSearchRoutes,
  handleQwenWorkRoutes,
  handleMeooWebRoutes,
  handleGatewayRoutes,
  handleTokenSaverRoutes,
]

export function createApiRoutes(deps) {
  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const routePath = url.pathname.replace(/^\/api\/get-it-for-free/, '').replace(/\/+$/, '') || '/'
    const method = String(req.method ?? 'GET').toUpperCase()
    const send = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    }
    const readOnly = isReadOnlyRoute(routePath, method)
    const handshake = method === 'GET' && routePath === '/handshake'
    if (!handshake) {
      const rejection = rejectionFor(req, readOnly ? undefined : deps.connection, deps.onAdmissionRejection)
      if (rejection !== undefined) return send(rejection, { error: admissionMessage(rejection) })
      if (!tokenMatches(presentedToken(req, url))) {
        return send(401, { error: 'unauthorized' })
      }
    } else {
      const rejection = rejectionFor(req, undefined, deps.onAdmissionRejection)
      if (rejection !== undefined) return send(rejection, { error: admissionMessage(rejection) })
    }
    try {
      const ctx = { req, res, url, routePath, method, send, deps }
      for (const routeHandler of ROUTE_HANDLERS) {
        if (await routeHandler(ctx)) return
      }
      return send(404, { error: 'not found' })
    } catch (error) {
      const status = Number(error?.statusCode)
      return send(Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500, { error: String(error?.message ?? error) })
    }
  }
}
