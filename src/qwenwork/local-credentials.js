// `~/.dsh/qwenwork-desktop.json`（字段契约见 `login-device-flow.js` 的

import fs from 'node:fs'

import { getValidToken, requestTokenRefresh } from './auth.js'
import { isTokenExpired, loadCredentials } from './credentials.js'
import { relaxTlsForVpc, resolveGatewayEndpoint } from './endpoint.js'
import { ErrorCode, QwenAuthError } from './errors.js'
import { decodeJwt, resolveCredentialPath } from './login-device-flow.js'
import { fetchAccountOverview } from './rest.js'

const EXPIRY_SKEW_MS = 120_000

export function credentialPathOf(explicit) {
  return resolveCredentialPath(explicit)
}

export function readLocalCredential(explicit) {
  const file = credentialPathOf(explicit)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    const raw = JSON.parse(text)
    if (typeof raw?.token !== 'string' || raw.token === '') return undefined
    return { ...raw, file }
  } catch {
    return undefined
  }
}

function writeBack(file, previous, refreshed) {
  const next = {
    ...previous,
    token: refreshed.token,
    refreshToken: refreshed.refreshToken ?? previous.refreshToken,
    expiresAt: refreshed.expiresAt ?? previous.expiresAt,
    refreshedAt: new Date().toISOString(),
  }
  delete next.file
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 })
  } catch {
  }
  return next
}

export async function getLocalCredential(explicit) {
  const held = readLocalCredential(explicit)
  if (held === undefined) return undefined
  if (isTokenExpired(held, EXPIRY_SKEW_MS) !== true) return held
  if (typeof held.refreshToken !== 'string' || held.refreshToken === '') return held
  try {
    const refreshed = await requestTokenRefresh(held.refreshToken)
    if (typeof refreshed?.token === 'string' && refreshed.token !== '') {
      return writeBack(held.file, held, refreshed)
    }
  } catch {
  }
  return held
}

export function describeHold(credential) {
  if (credential === undefined || credential === null) return undefined
  const user = credential.user ?? {}
  let claims = {}
  try {
    claims = credential.token === undefined ? {} : decodeJwt(credential.token)
  } catch {
    claims = {}
  }
  const name = user.name ?? user.username ?? claims.username ?? claims.email ?? user.email
  const email = user.email ?? claims.email
  const text = typeof name === 'string' && name !== '' ? name : undefined
  return {
    name: text,
    email: typeof email === 'string' && email !== '' ? email : undefined,
    source: credential.source ?? 'desktop-app',
    expiresAt: credential.expiresAt ?? undefined,
  }
}

export function clearLocalCredential(explicit) {
  const file = credentialPathOf(explicit)
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}

function unwrapToken(value) {
  if (typeof value === 'string') {
    if (value === '') {
      throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, '凭据中的 token 为空。', {
        recovery: '请重新登录千问办公桌面应用。',
      })
    }
    return value
  }
  if (typeof value === 'object' && value !== null) {
    const token = value.token
    if (typeof token === 'string' && token !== '') return token
  }
  throw new QwenAuthError(
    ErrorCode.CREDENTIALS_MISSING,
    `凭据模块返回的 token 形态不符合预期（收到 ${typeof value}）。`,
    { recovery: '内部接口不匹配，请联系插件维护者。' },
  )
}

export async function getValidCredential(opts = {}) {
  const raw = await getValidToken(opts)
  if (typeof raw === 'object' && raw !== null && typeof raw.credentials === 'object' && raw.credentials !== null) {
    return raw.credentials
  }
  const token = unwrapToken(raw)
  return { ...loadCredentials(opts), token }
}

export async function getAccountContext(opts = {}) {
  const hinted = typeof opts.baseUrl === 'string' ? opts.baseUrl : ''
  const credential = await getValidCredential({
    ...opts,
    fetchImpl: opts.fetchImpl ?? relaxTlsForVpc(hinted),
  })
  const token = typeof credential?.token === 'string' ? credential.token : unwrapToken(credential)
  const baseUrl = opts.baseUrl ?? resolveGatewayEndpoint(
    typeof credential === 'object' && credential !== null && credential.token ? credential : { token },
  )
  const fetchImpl = opts.fetchImpl ?? relaxTlsForVpc(baseUrl)
  return fetchAccountOverview(token, { ...opts, baseUrl, fetchImpl })
}