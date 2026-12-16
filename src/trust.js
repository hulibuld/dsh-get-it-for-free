// That was measured and documented as an open boundary; this module closes it.

const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

// 只读路由：允许在 0.3.0 的凭据链之外访问（由路由层的 auth:'anonymous' 放行）。
// 写路由（/settings、/rpc、/uninstall 等）不在此列，仍走宿主 required 鉴权。
const READ_ONLY_ROUTES = new Set([
  '/handshake',
  '/summary',
  '/meta',
  '/channels',
  '/stats',
  '/pool',
  '/picks',
  '/clients',
  '/combos',
  '/providers',
  '/outlet',
  '/model-sync',
  '/local-optimize',
  '/token-saver',
  '/update/status',
  '/announcements',
  '/announcement',
  '/forward/key',
  '/forward/lan/key',
  '/forward/lan/addresses',
  '/egress/url',
  '/eac/status',
  '/eac/login/poll',
  '/doubao/status',
  '/doubao/login',
  '/cli-lane/status',
  '/antigravity/status',
  '/mimo/status',
  '/deveco/status',
  '/qwenwork/status',
  '/qwenwork/quota',
  '/qwenwork/accounts',
  '/meoo/status',
  '/meooweb/status',
  '/meooweb/accounts',
  '/meooweb/credits',
  '/meooweb/models',
  '/meooweb/apikey',
  '/meooweb/daily-login',
  '/meooweb/login-available',
  '/qoder/checkin',
  '/codearts/refresh',
])

// 只读路由里能暴露凭据的路由，仍需 launch token（见 src/launch-token.js）。
// 除 /handshake 外，所有只读路由都要 token：宿主那层对 /api 整片要求凭据，
// 这里只是把同一道门换个持有者，不放宽。
const TOKEN_GUARDED_ROUTES = new Set([...READ_ONLY_ROUTES].filter(route => route !== '/handshake'))

// `?token=` 是给 <img>/EventSource 这类发不了自定义头的场景留的，
// 其余调用方一律用 X-DSH-Token，避免 token 落进 Referer 与访问日志。
export const TOKEN_HEADER = 'x-dsh-token'
export const TOKEN_QUERY = 'token'

export function isLoopbackHost(value) {
  const raw = String(value ?? '').trim()
  if (raw === '::1') return true
  const authority = authorityOf(raw, 'http')
  return authority !== null && LOOPBACK_NAMES.has(authority.hostname)
}

export function isReadOnlyRoute(routePath, method) {
  if (method !== 'GET' && method !== 'HEAD') return false
  return READ_ONLY_ROUTES.has(routePath)
}

export function isTokenGuardedRoute(routePath) {
  return TOKEN_GUARDED_ROUTES.has(routePath)
}

export function presentedToken(req, url) {
  const header = String(req.headers?.[TOKEN_HEADER] ?? '').trim()
  if (header !== '') return header
  return String(url?.searchParams?.get(TOKEN_QUERY) ?? '').trim()
}

export function connectionAdmissionView(service) {
  return {
    get admit() {
      const current = typeof service === 'function' ? service() : service
      if (current === undefined) return undefined
      // 0.2.x 的 admit 只判 Host/Origin，用它最准。
      // 0.3.x 把凭据校验并进了 admit：没 cookie 时返回 { rejection: 401 }。
      // 路由层已经声明了按路由分的 auth，凭据这一关不该由插件再判一次，
      // 否则只读路由会重新被 401 拦住。只保留结构性检查。
      if (typeof current.requestRejection === 'function') {
        return req => {
          const status = current.requestRejection(req)
          return status === undefined ? undefined : { rejection: status }
        }
      }
      if (typeof current.admit !== 'function') return undefined
      return req => {
        let admission
        try {
          admission = current.admit(req)
        } catch {
          // 宿主凭据链自己抛错（例如登录台账不可用）不是"这个请求该被拒"，
          // 交给下面的 structuralReason 做来源检查，别把宿主故障翻译成拒绝。
          return undefined
        }
        return admission !== null && typeof admission === 'object' && admission.rejection !== undefined
          ? { rejection: admission.rejection }
          : undefined
      }
    },
  }
}

export function rejectionFor(req, connection, onRejection) {
  let decision
  try {
    const admit = connection?.admit
    if (typeof admit === 'function') {
      const admission = admit.call(connection, req)
      const status = admission && typeof admission === 'object' ? admission.rejection : undefined
      if (status === undefined) return undefined
      decision = { status, source: 'connection', reason: 'host-rejected' }
    } else {
      const reject = connection?.requestRejection
      if (typeof reject === 'function') {
        const status = reject.call(connection, req)
        if (status === undefined) return undefined
        decision = { status, source: 'connection', reason: 'host-rejected' }
      }
    }
  } catch {
    decision = { status: 503, source: 'connection', reason: 'admission-error' }
  }
  if (decision === undefined) {
    const reason = structuralReason(req)
    if (reason === undefined) return undefined
    decision = { status: 403, source: 'structural', reason }
  }
  try {
    onRejection?.(decision)
  } catch {
  }
  return decision.status
}

function structuralReason(req) {
  const host = authorityOf(req.headers.host, 'http')
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return 'host-not-loopback'
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site === 'cross-site') return 'cross-site'
  for (const header of ['origin', 'referer']) {
    const raw = req.headers[header]
    if (typeof raw !== 'string' || raw.trim() === '') continue
    if (header === 'referer' && isDesktopRelayReferer(raw)) {
      if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) return 'desktop-relay-markers'
      continue
    }
    const authority = authorityOf(raw.trim())
    if (authority === null) return `${header}-invalid`
    if (authority.scheme !== host.scheme || authority.hostname !== host.hostname || authority.port !== host.port) return `${header}-mismatch`
  }
  return undefined
}

function isDesktopRelayReferer(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'dsh-app:' && url.hostname === 'app' && url.port === ''
      && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

function authorityOf(value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let url
  try {
    url = new URL(value.includes('://') ? value.trim() : `${defaultScheme ?? 'http'}://${value.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  return { scheme: url.protocol.replace(':', ''), hostname: url.hostname.toLowerCase(), port }
}
