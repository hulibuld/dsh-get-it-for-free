import { readJson } from '../app/helpers.js'

export async function handleGatewayRoutes(ctx) {
  const { req, routePath, method, send, deps } = ctx
  if (method === 'GET' && routePath === '/outlet') {
    send(200, await deps.outletStatus())
    return true
  }
  if (method === 'GET' && routePath === '/local-optimize') {
    send(200, deps.localOptimize.get())
    return true
  }
  if (method === 'POST' && routePath === '/local-optimize') {
    const body = await readJson(req)
    send(200, { ok: true, localOptimize: await deps.localOptimize.set(body) })
    return true
  }
  if (method === 'GET' && routePath === '/clients') {
    send(200, deps.clients())
    return true
  }
  if (method === 'GET' && routePath === '/forward/key') {
    send(200, { key: deps.settings.get().forwardKey ?? '' })
    return true
  }
  if (method === 'POST' && routePath === '/forward/rotate') {
    send(200, { key: deps.rotateKey() })
    return true
  }
  if (method === 'GET' && routePath === '/forward/lan/key') {
    send(200, { key: deps.settings.get().forwardLanKey ?? '' })
    return true
  }
  if (method === 'POST' && routePath === '/forward/lan/rotate') {
    send(200, { key: deps.rotateLanKey() })
    return true
  }
  if (method === 'GET' && routePath === '/forward/lan/addresses') {
    send(200, { addresses: deps.lanAddresses() })
    return true
  }
  if (method === 'GET' && routePath === '/egress/url') {
    send(200, { url: deps.settings.get().egress?.url ?? '' })
    return true
  }
  return false
}
