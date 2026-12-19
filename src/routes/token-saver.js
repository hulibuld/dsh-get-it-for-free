import { readJson } from '../app/helpers.js'

export async function handleTokenSaverRoutes(ctx) {
  const { req, routePath, method, send, deps } = ctx
  if (method === 'GET' && routePath === '/token-saver') {
    send(200, deps.tokenSaver.get())
    return true
  }
  if (method === 'POST' && routePath === '/token-saver') {
    const body = await readJson(req)
    send(200, { ok: true, tokenSaver: await deps.tokenSaver.set(body) })
    return true
  }
  return false
}
