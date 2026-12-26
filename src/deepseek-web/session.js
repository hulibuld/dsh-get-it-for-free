import path from 'node:path'
import { readJsonObjectSync, resolveDataDir, writeJsonAtomicSync } from '../sdk/store.js'
import { DEEPSEEK_ORIGIN, DEEPSEEK_WEB_TIMEOUTS } from './config.js'

const WEB_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

export function unwrapDeepSeekToken(raw) {
  const text = String(raw ?? '').trim().replace(/^Bearer\s+/i, '').trim()
  if (!text) return ''
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') {
        const candidate = typeof parsed.value === 'string'
          ? parsed.value.trim()
          : (typeof parsed.token === 'string' ? parsed.token.trim() : '')
        if (!candidate || candidate === 'null' || candidate === 'undefined') return ''
        return candidate
      }
    } catch {
      return ''
    }
    return ''
  }
  const cleaned = text.replace(/^["']|["']$/g, '').trim()
  if (!cleaned || cleaned === 'null' || cleaned === 'undefined' || cleaned.startsWith('{') || cleaned.startsWith('[')) {
    return ''
  }
  return cleaned
}

export function deepseekWebStorePath(env = process.env) {
  return path.join(resolveDataDir(env), 'deepseek-web-credential.json')
}

export function readDeepSeekWebStore(env = process.env) {
  const raw = readJsonObjectSync(deepseekWebStorePath(env)) ?? {}
  return {
    token: unwrapDeepSeekToken(raw.token),
    cookie: typeof raw.cookie === 'string' ? raw.cookie : '',
    accountName: typeof raw.accountName === 'string' ? raw.accountName : '',
    disabledModels: Array.isArray(raw.disabledModels) ? raw.disabledModels.filter(x => typeof x === 'string') : [],
    savedAt: Number(raw.savedAt ?? 0),
  }
}

export function writeDeepSeekWebStore(patch, env = process.env) {
  const next = {
    ...readDeepSeekWebStore(env),
    ...patch,
    ...(patch && 'token' in patch ? { token: unwrapDeepSeekToken(patch.token) } : {}),
    savedAt: Date.now(),
  }
  writeJsonAtomicSync(deepseekWebStorePath(env), next, { mode: 0o600 })
  return next
}

function extractChatSessionId(data) {
  const candidates = [
    data?.data?.biz_data?.id,
    data?.data?.biz_data?.chat_session_id,
    data?.data?.biz_data?.session_id,
    data?.data?.biz_data?.chat_session?.id,
    data?.biz_data?.id,
    data?.biz_data?.chat_session_id,
    data?.biz_data?.session_id,
    data?.data?.id,
    data?.data?.chat_session_id,
    data?.id,
    data?.chat_session_id,
  ]
  for (const v of candidates) {
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return ''
}

function webClientHeaders() {
  return {
    accept: 'application/json',
    origin: DEEPSEEK_ORIGIN,
    referer: `${DEEPSEEK_ORIGIN}/`,
    'x-app-version': '20241129.1',
    'x-client-platform': 'web',
    'x-client-version': '1.0.0-always',
    'x-client-locale': 'zh_CN',
    'user-agent': WEB_UA,
  }
}

export function createDeepSeekWebSession({ env = process.env, fetchImpl = fetch } = {}) {
  let needsRelogin = false

  const authHeaders = () => {
    const store = readDeepSeekWebStore(env)
    if (!store.token && !store.cookie) {
      needsRelogin = true
      throw new Error('尚未登录 DeepSeek 网页版')
    }
    return {
      ...(store.token ? { authorization: `Bearer ${store.token}` } : {}),
      ...(store.cookie ? { cookie: store.cookie } : {}),
      ...webClientHeaders(),
    }
  }

  const webFetch = async (pathname, init = {}) => {
    const res = await fetchImpl(`${DEEPSEEK_ORIGIN}${pathname}`, {
      ...init,
      headers: { ...authHeaders(), ...(init.headers ?? {}) },
      signal: init.signal ?? AbortSignal.timeout(DEEPSEEK_WEB_TIMEOUTS.requestMs),
    })
    if (res.status === 401) {
      needsRelogin = true
      const err = new Error('DeepSeek 网页登录态已失效，请重新登录')
      err.statusCode = 401
      throw err
    }
    if (res.status === 403) {
      const err = new Error('DeepSeek 网页请求被风控或频控拒绝 (403)，请稍后重试')
      err.statusCode = 403
      throw err
    }
    return res
  }

  const verifyCredentials = async ({ token = '', cookie = '' } = {}, signal) => {
    const cleanToken = unwrapDeepSeekToken(token)
    const cleanCookie = String(cookie ?? '').trim()
    if (!cleanToken) {
      const err = new Error('缺少有效的 DeepSeek userToken')
      err.authFailed = true
      throw err
    }
    const res = await fetchImpl(`${DEEPSEEK_ORIGIN}/api/v0/users/current`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${cleanToken}`,
        ...(cleanCookie ? { cookie: cleanCookie } : {}),
        ...webClientHeaders(),
      },
      signal: signal ?? AbortSignal.timeout(DEEPSEEK_WEB_TIMEOUTS.requestMs),
    })
    if (res.status === 401 || res.status === 403) {
      const err = new Error(`DeepSeek 凭证未通过校验 (${res.status})`)
      err.statusCode = res.status
      err.authFailed = res.status === 401
      throw err
    }
    if (!res.ok) {
      const err = new Error(`校验 DeepSeek 登录态失败 (${res.status})`)
      err.statusCode = res.status
      throw err
    }
    let payload
    try {
      payload = await res.json()
    } catch {
      throw new Error('DeepSeek 登录态校验返回非 JSON 内容（可能被风控页拦截）')
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error('DeepSeek 登录态校验返回空响应')
    }
    const hasBizCode = payload?.data?.biz_code !== undefined
    const hasTopCode = payload?.code !== undefined
    const bizCode = hasBizCode ? Number(payload.data.biz_code) : (hasTopCode ? Number(payload.code) : -1)
    if (bizCode !== 0) {
      const err = new Error(`DeepSeek 登录态校验未通过 (${bizCode})：${payload?.data?.biz_msg ?? payload?.msg ?? '请重新登录'}`)
      err.bizCode = bizCode
      err.authFailed = bizCode === 40002 || bizCode === 40003 || bizCode === 401
      throw err
    }
    const user = payload?.data?.biz_data ?? payload?.data ?? null
    if (!user || typeof user !== 'object') {
      throw new Error('DeepSeek 登录态校验未返回用户信息')
    }
    const label = String(user.email || user.mobile_number || user.id || '').trim()
    return { ok: true, accountName: label || 'DeepSeek 网页账号', user }
  }

  const verifySession = async signal => {
    const store = readDeepSeekWebStore(env)
    try {
      return await verifyCredentials({ token: store.token, cookie: store.cookie }, signal)
    } catch (error) {
      if (error?.authFailed === true) needsRelogin = true
      throw error
    }
  }

  const createChatSessionOnce = async (body, signal) => {
    const res = await webFetch('/api/v0/chat_session/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) throw new Error(`创建 DeepSeek 网页会话失败 (${res.status})`)
    let data
    try {
      data = await res.json()
    } catch {
      throw new Error('创建 DeepSeek 网页会话返回非 JSON 内容（可能被风控页拦截）')
    }
    const rawBizCode = data?.data?.biz_code ?? data?.biz_code ?? data?.code ?? 0
    const bizCode = Number(rawBizCode)
    if (Number.isFinite(bizCode) && bizCode !== 0) {
      if (bizCode === 40002 || bizCode === 40003) needsRelogin = true
      const msg = String(data?.data?.biz_msg ?? data?.biz_msg ?? data?.msg ?? '').trim()
      throw new Error(`创建 DeepSeek 会话失败 (${bizCode})：${msg}`)
    }
    if (data?.error && typeof data.error === 'object') {
      const msg = String(data.error.message ?? data.error.msg ?? '上游报错').trim()
      throw new Error(`创建 DeepSeek 会话失败：${msg}`)
    }
    return { id: extractChatSessionId(data), data }
  }

  const createChatSession = async signal => {
    let attempt = await createChatSessionOnce({ agent: 'chat' }, signal)
    if (attempt.id) return attempt.id
    // Backward-compatible fallback for older payload schema
    attempt = await createChatSessionOnce({ character_id: null }, signal)
    if (attempt.id) return attempt.id
    const data = attempt.data
    const keys = data && typeof data === 'object' ? Object.keys(data).slice(0, 8).join(',') : typeof data
    const bizMsg = String(data?.data?.biz_msg ?? data?.biz_msg ?? data?.msg ?? '').trim()
    const detail = [bizMsg, keys ? `keys=${keys}` : ''].filter(Boolean).join('；')
    throw new Error(`DeepSeek 网页接口未返回 chat_session_id${detail ? `（${detail}）` : ''}`)
  }

  const deleteChatSession = async sessionId => {
    if (!sessionId) return
    await webFetch('/api/v0/chat_session/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_session_id: sessionId }),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {})
  }

  return {
    readStore: () => readDeepSeekWebStore(env),
    writeStore: patch => { needsRelogin = false; return writeDeepSeekWebStore(patch, env) },
    isSignedIn: () => {
      const s = readDeepSeekWebStore(env)
      return (s.token !== '' || s.cookie !== '') && !needsRelogin
    },
    needsRelogin: () => needsRelogin,
    webFetch,
    verifyCredentials,
    verifySession,
    createChatSession,
    deleteChatSession,
    logout() {
      needsRelogin = false
      writeDeepSeekWebStore({ token: '', cookie: '', accountName: '' }, env)
      return { ok: true }
    },
  }
}
