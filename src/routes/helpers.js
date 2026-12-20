import { readJson } from '../app/helpers.js'

const errorText = error => String(error?.message ?? error).slice(0, 300)

export async function runJson(send, fn, status = 500, formatError) {
  try {
    send(200, await fn())
  } catch (error) {
    send(status, formatError ? formatError(error) : { error: errorText(error) })
  }
  return true
}

export const runWithBody = (req, send, fn, status = 500, formatError) =>
  runJson(send, async () => fn(await readJson(req)), status, formatError)

export async function dispatchRoutes(ctx, routes) {
  const { req, routePath, method, send } = ctx
  const entry = routes[`${method} ${routePath}`]
  if (entry === undefined) return false
  if (typeof entry === 'function') return runJson(send, () => entry(ctx))
  const { fn, body = false, status = 500, formatError } = entry
  return body ? runWithBody(req, send, data => fn(ctx, data), status, formatError) : runJson(send, () => fn(ctx), status, formatError)
}

export const errPayload = (error, extra = {}) => ({ error: errorText(error), ...extra })
export { errorText }
