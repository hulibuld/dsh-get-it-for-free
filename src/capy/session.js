import path from 'node:path'
import { readJsonObjectSync, resolveDataDir, writeJsonAtomicSync } from '../sdk/store.js'
import { CAPY_CACHE_TTL, CAPY_CLERK_ORIGIN, CAPY_ORIGIN, CAPY_TIMEOUTS } from './config.js'

export function capyStorePath(env = process.env) {
  return path.join(resolveDataDir(env), 'capy-credential.json')
}

export function readCapyStore(env = process.env) {
  const raw = readJsonObjectSync(capyStorePath(env)) ?? {}
  return {
    cookie: typeof raw.cookie === 'string' ? raw.cookie : '',
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
    orgId: typeof raw.orgId === 'string' ? raw.orgId : '',
    clientId: typeof raw.clientId === 'string' ? raw.clientId : '',
    accountName: typeof raw.accountName === 'string' ? raw.accountName : '',
    disabledModels: Array.isArray(raw.disabledModels) ? raw.disabledModels.filter(x => typeof x === 'string') : [],
    savedAt: Number(raw.savedAt ?? 0),
  }
}

export function writeCapyStore(patch, env = process.env) {
  const current = readCapyStore(env)
  const next = { ...current, ...patch, savedAt: Date.now() }
  writeJsonAtomicSync(capyStorePath(env), next, { mode: 0o600 })
  return next
}

export function decodeJwtExpMs(token) {
  try {
    const parts = String(token ?? '').split('.')
    if (parts.length < 2) return 0
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    return Number(payload?.exp ?? 0) * 1000
  } catch {
    return 0
  }
}

export function createCapySession({ env = process.env, proxyFetch, fetchImpl = fetch } = {}) {
  let cachedJwt = ''
  let cachedJwtExpMs = 0
  let cachedProject = { orgId: '', projectId: '', fetchedAt: 0 }
  let needsRelogin = false
  const doFetch = proxyFetch ?? fetchImpl

  const clearMemory = () => {
    cachedJwt = ''
    cachedJwtExpMs = 0
    cachedProject = { orgId: '', projectId: '', fetchedAt: 0 }
  }

  const CAPY_DESKTOP_UA = 'Capy/0.14.1 Chrome/156.0.8078.100 Electron/45.3.3'
  const CAPY_CLIENT_FEATURES = 'message-edit,visual,ads-models,needs-you,tolerant-models'
  const makeTraceParent = () => {
    const hex = n => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
    return `00-${hex(32)}-${hex(16)}-01`
  }
  const localTimezone = () => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York' } catch { return 'America/New_York' }
  }
  const buildAppHeaders = (jwt, extra = {}) => {
    const store = readCapyStore(env)
    const orgId = cachedProject.orgId || store.orgId || ''
    return {
      authorization: `Bearer ${jwt}`,
      accept: 'application/json',
      'user-agent': CAPY_DESKTOP_UA,
      origin: CAPY_ORIGIN,
      referer: `${CAPY_ORIGIN}/`,
      'x-capy-client-features': CAPY_CLIENT_FEATURES,
      'x-capy-client-surface': 'desktop',
      ...(store.clientId ? { 'x-capy-client-id': store.clientId } : {}),
      'x-capy-client-timezone': localTimezone(),
      ...(orgId ? { 'x-capy-org': orgId } : {}),
      traceparent: makeTraceParent(),
      ...extra,
    }
  }

  const clerkFetch = async (pathname, cookie, method = 'GET') => {
    const res = await doFetch(`${CAPY_CLERK_ORIGIN}${pathname}`, {
      method,
      headers: {
        cookie: `__client=${cookie}`,
        accept: 'application/json',
        'user-agent': CAPY_DESKTOP_UA,
        origin: CAPY_ORIGIN,
        referer: `${CAPY_ORIGIN}/`,
        ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      signal: AbortSignal.timeout(CAPY_TIMEOUTS.requestMs),
    })
    if (res.status === 401 || res.status === 403) {
      const bodyText = await res.text().catch(() => '')
      const ct = String(res.headers?.get?.('content-type') ?? '')
      const isWafOrSuspended = ct.includes('text/html') || /^\s*</.test(bodyText) || /cloudflare|just a moment|attention required|capy\/AccountSuspended/i.test(bodyText)
      if (res.status === 403 && isWafOrSuspended) {
        const err = new Error(`Capy 请求被风控或账号受限（HTTP 403，非登录态失效）：${bodyText.slice(0, 140)}`)
        err.statusCode = 403
        throw err
      }
      needsRelogin = true
      clearMemory()
      const err = new Error('Capy 登录已失效，请重新登录')
      err.code = 'CAPY_AUTH_EXPIRED'
      err.statusCode = res.status
      throw err
    }
    if (!res.ok) throw new Error(`Clerk 请求失败 (${res.status})`)
    return res.json()
  }

  const discoverSession = async cookie => {
    const data = await clerkFetch('/v1/client', cookie, 'GET')
    const sessions = Array.isArray(data?.response?.sessions) ? data.response.sessions : []
    const active = sessions.find(s => s?.status === 'active')
    if (!active?.id) {
      needsRelogin = true
      const err = new Error('未找到有效的 Clerk 会话，请重新登录 Capy')
      err.code = 'CAPY_AUTH_EXPIRED'
      throw err
    }
    const email = active?.user?.email_addresses?.[0]?.email_address ?? ''
    const accountName = email || active?.user?.username || active?.id
    needsRelogin = false
    return {
      sessionId: active.id,
      clientId: String(data?.response?.id ?? ''),
      accountName,
    }
  }

  let inFlightJwt = null

  const getJwt = async ({ forceRefresh = false } = {}) => {
    const store = readCapyStore(env)
    if (!store.cookie) {
      needsRelogin = true
      const err = new Error('尚未登录 Capy')
      err.code = 'CAPY_AUTH_EXPIRED'
      throw err
    }
    const now = Date.now()
    if (!forceRefresh && cachedJwt && cachedJwtExpMs - now > CAPY_CACHE_TTL.jwtMarginMs) {
      return cachedJwt
    }
    if (!forceRefresh && inFlightJwt) return inFlightJwt
    const run = (async () => {
      let sessionId = store.sessionId
      if (!sessionId) {
        const discovered = await discoverSession(store.cookie)
        sessionId = discovered.sessionId
        writeCapyStore(discovered, env)
      }
      const minted = await clerkFetch(`/v1/client/sessions/${encodeURIComponent(sessionId)}/tokens`, store.cookie, 'POST')
      const jwt = String(minted?.jwt ?? '')
      if (!jwt) throw new Error('Clerk 未返回有效 JWT')
      cachedJwt = jwt
      cachedJwtExpMs = decodeJwtExpMs(jwt) || (Date.now() + 50_000)
      needsRelogin = false
      return cachedJwt
    })()
    inFlightJwt = run
    try {
      return await run
    } finally {
      if (inFlightJwt === run) inFlightJwt = null
    }
  }

  const appFetch = async (pathname, init = {}) => {
    const jwt = await getJwt()
    const res = await doFetch(`${CAPY_ORIGIN}${pathname}`, {
      ...init,
      headers: buildAppHeaders(jwt, init.headers ?? {}),
      signal: init.signal ?? AbortSignal.timeout(CAPY_TIMEOUTS.requestMs),
    })
    if (res.status === 401) {
      if (init.signal?.aborted === true) return res
      const refreshed = await getJwt({ forceRefresh: true })
      const retryRes = await doFetch(`${CAPY_ORIGIN}${pathname}`, {
        ...init,
        headers: buildAppHeaders(refreshed, init.headers ?? {}),
        signal: init.signal ?? AbortSignal.timeout(CAPY_TIMEOUTS.requestMs),
      })
      if (retryRes.status === 401) {
        const bodyText = await retryRes.clone?.().text?.().catch(() => '') ?? ''
        if (!/capy\/AccountSuspended/i.test(bodyText)) {
          needsRelogin = true
          clearMemory()
        }
        const err = new Error('Capy 登录已失效，请重新登录')
        err.code = 'CAPY_AUTH_EXPIRED'
        err.statusCode = 401
        throw err
      }
      return retryRes
    }
    return res
  }

  const resolveOrgAndProject = async ({ force = false, signal } = {}) => {
    const now = Date.now()
    if (!force && cachedProject.orgId && cachedProject.projectId && (now - cachedProject.fetchedAt) < CAPY_CACHE_TTL.projectMs) {
      return cachedProject
    }
    const res = await appFetch('/app/organizations', { method: 'GET', ...(signal ? { signal } : {}) })
    if (!res.ok) {
      const err = new Error(`读取 Capy 组织失败 (${res.status})`)
      err.statusCode = res.status
      throw err
    }
    const data = await res.json()
    const list = Array.isArray(data) ? data : (Array.isArray(data?.organizations) ? data.organizations : [])
    const store = readCapyStore(env)
    const org = (store.orgId ? list.find(o => o?.id === store.orgId) : null) ?? list[0]
    const orgId = String(org?.id ?? '')
    const projectId = String(org?.defaultProjectId ?? '')
    if (!orgId || !projectId) throw new Error('当前 Capy 账号没有可用的默认项目 (defaultProjectId)')
    cachedProject = { orgId, projectId, fetchedAt: now }
    if (store.orgId !== orgId) writeCapyStore({ orgId }, env)
    return cachedProject
  }

  return {
    readStore: () => readCapyStore(env),
    writeStore: patch => writeCapyStore(patch, env),
    isSignedIn: () => readCapyStore(env).cookie !== '' && !needsRelogin,
    needsRelogin: () => needsRelogin,
    markNeedsRelogin: () => { needsRelogin = true; clearMemory() },
    discoverSession,
    getJwt,
    appFetch,
    resolveOrgAndProject,
    logout() {
      clearMemory()
      needsRelogin = false
      writeCapyStore({ cookie: '', sessionId: '', orgId: '', clientId: '', accountName: '' }, env)
      return { ok: true }
    },
  }
}
