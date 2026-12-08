// 不能并发续期 —— 本模块用 ref 级串行队列保证这一点。

import { createPrivateKey, randomBytes, sign as cryptoSign } from 'node:crypto'

const STS_TOKEN_ENDPOINT = 'https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens'
const CLIENT_ID = 'codearts-agent'
const GRANT_REFRESH_TOKEN = 'refresh_token'
const TIMEOUT_MS = 20000
export const EARLY_MS = 30 * 60 * 1000

const b64url = value => Buffer.from(value).toString('base64url')

function derToJose(der, size = 32) {
  let off = 0
  if (der[off++] !== 0x30) throw new Error('bad DER signature')
  if (der[off] & 0x80) off += 1 + (der[off] & 0x7f)
  else off += 1
  const readInt = () => {
    if (der[off++] !== 0x02) throw new Error('bad DER int')
    let length = der[off++]
    let start = off
    if (length & 0x80) {
      const count = length & 0x7f
      length = 0
      for (let i = 0; i < count; i++) length = (length << 8) | der[off++]
      start = off
    }
    let end = start + length
    while (end - start > size) start++
    const out = Buffer.alloc(size)
    der.copy(out, size - (end - start), start, end)
    off = end
    return out
  }
  const r = readInt()
  const s = readInt()
  return Buffer.concat([r, s])
}

export function signDpop(jwk, htm, htu) {
  const key = createPrivateKey({ key: jwk, format: 'jwk' })
  const header = { alg: 'ES256', typ: 'dpop+jwt', jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }
  const payload = { htm, htu, iat: Math.floor(Date.now() / 1000), jti: randomBytes(32).toString('hex') }
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  const der = cryptoSign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'der' })
  return `${signingInput}.${b64url(derToJose(der))}`
}

export function hasRefreshMaterial(credential) {
  return Boolean(credential?.refresh_token && credential?.code_verifier && credential?.dpop_private_key_jwk)
}

const DAY_MS = 24 * 60 * 60 * 1000

// 从 refresh_token（JWT）的 payload 段解出绝对到期时刻。只读 payload，不验签；解不出返回 null，不抛异常。
export function decodeAuthExpiry(refreshToken, now = Date.now()) {
  if (typeof refreshToken !== 'string' || refreshToken === '') return null
  const parts = refreshToken.split('.')
  if (parts.length < 2) return null
  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return null
  }
  const exp = Number(payload?.exp)
  if (!Number.isFinite(exp) || exp <= 0) return null
  const expMs = exp * 1000
  return {
    authExpiresAt: new Date(expMs).toISOString(),
    authDaysLeft: Math.max(0, Math.floor((expMs - now) / DAY_MS)),
  }
}

export function msUntilExpiry(credential, now = Date.now()) {
  const parsed = credential?.expires_at ? Date.parse(credential.expires_at) : Number.NaN
  return Number.isFinite(parsed) ? parsed - now : null
}

export function needsRefresh(credential, { now = Date.now(), earlyMs = EARLY_MS } = {}) {
  if (!hasRefreshMaterial(credential)) return false
  const left = msUntilExpiry(credential, now)
  if (left === null) return true
  return left <= earlyMs
}

export async function refreshCredential(credential, { fetchImpl = fetch } = {}) {
  const dpop = signDpop(credential.dpop_private_key_jwk, 'POST', STS_TOKEN_ENDPOINT)
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    code_verifier: credential.code_verifier,
    grant_type: GRANT_REFRESH_TOKEN,
    refresh_token: credential.refresh_token,
  }).toString()
  let response
  try {
    response = await fetchImpl(STS_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { DPoP: dpop, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    const wrapped = new Error(`network: ${String(error?.message ?? error)}`)
    wrapped.terminal = false
    throw wrapped
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || !data?.credentials) {
    const error = new Error(`STS ${response.status}${data ? ` ${JSON.stringify(data)}` : ''}`)
    const code = String(data?.error_code ?? '')
// 华为把"这份 refresh_token 已经被用过/已失效"回成 STS5.1806 / invalid_grant，
    error.terminal = data?.error === 'invalid_grant'
      || /ExpiredRefreshToken/.test(code)
      || /STS5\.1806|has been used|invalid refresh token/i.test(String(data?.error_msg ?? ''))
    throw error
  }
  return {
    access_key_id: data.credentials.access_key_id ?? '',
    secret_access_key: data.credentials.secret_access_key ?? '',
    security_token: data.credentials.security_token ?? '',
    expires_at: data.credentials.expiration ?? '',
    refresh_token: data.refresh_token,
    code_verifier: credential.code_verifier,
    dpop_private_key_jwk: credential.dpop_private_key_jwk,
  }
}

function isSameCredential(a, b) {
  return a?.refresh_token === b?.refresh_token && a?.security_token === b?.security_token
}

async function adoptRotatedCredential({ credential, ref, read }) {
  let latest
  try {
    const resolved = await read(ref)
    if (!resolved?.value) return null
    latest = JSON.parse(resolved.value)
  } catch {
    return null
  }
  if (isSameCredential(latest, credential)) return null
  return latest
}

export async function sweepCodeArts({ read, write, accounts, log, force = false, fetchImpl = fetch, now = Date.now() }) {
  const rows = await accounts()
  const result = { at: new Date(now).toISOString(), checked: 0, refreshed: 0, skipped: 0, failed: 0, accounts: [] }
  const chains = new Map()
  for (const row of rows) {
    if (typeof row?.credentialRef !== 'string' || row.credentialRef === '') continue
    const previous = chains.get(row.credentialRef) ?? Promise.resolve()
    const current = previous.then(async () => {
      const entry = { id: row.id, ref: row.credentialRef, action: 'skipped' }
      result.checked++
      let credential
      try {
        const resolved = await read(row.credentialRef)
        if (!resolved?.value) {
          entry.action = 'missing'
          result.skipped++
          result.accounts.push(entry)
          return
        }
        credential = JSON.parse(resolved.value)
      } catch (error) {
        entry.action = 'unreadable'
        entry.error = String(error?.message ?? error).slice(0, 200)
        result.failed++
        result.accounts.push(entry)
        return
      }
      entry.expiresAt = credential?.expires_at ?? null
      const left = msUntilExpiry(credential, now)
      entry.minutesLeft = left === null ? null : Math.round(left / 60000)
      const auth = decodeAuthExpiry(credential?.refresh_token, now)
      if (auth !== null) {
        entry.authExpiresAt = auth.authExpiresAt
        entry.authDaysLeft = auth.authDaysLeft
      }
      if (!hasRefreshMaterial(credential)) {
        entry.action = 'no-refresh-material'
        result.skipped++
        result.accounts.push(entry)
        return
      }
      if (!force && !needsRefresh(credential, { now })) {
        entry.action = 'fresh'
        result.skipped++
        result.accounts.push(entry)
        return
      }
      try {
        const next = await refreshCredential(credential, { fetchImpl })
        await write(row.credentialRef, JSON.stringify(next))
        entry.action = 'refreshed'
        entry.newExpiresAt = next.expires_at
        result.refreshed++
      } catch (error) {
        const rotated = error?.terminal
          ? await adoptRotatedCredential({ credential, ref: row.credentialRef, read })
          : null
        if (rotated !== null) {
          entry.action = 'refreshed-externally'
          entry.newExpiresAt = rotated.expires_at ?? null
          result.refreshed++
        } else {
          entry.action = 'failed'
          entry.error = String(error?.message ?? error).slice(0, 300)
          entry.terminal = Boolean(error?.terminal)
          entry.needsRelogin = Boolean(error?.terminal)
          result.failed++
        }
      }
      result.accounts.push(entry)
    })
    chains.set(row.credentialRef, current)
  }
  await Promise.all(chains.values())
  for (const entry of result.accounts) {
    if (entry.action === 'failed') {
      log?.(`codearts ${entry.id}: 续期失败${entry.terminal ? '（refresh_token 已失效，需要重新登录）' : ''} — ${entry.error}`)
    } else if (entry.action === 'refreshed') {
      log?.(`codearts ${entry.id}: 已续期至 ${entry.newExpiresAt}`)
    } else if (entry.action === 'refreshed-externally') {
      log?.(`codearts ${entry.id}: 令牌已由他处续期，采纳新值（至 ${entry.newExpiresAt}）`)
    }
    if (Number.isFinite(entry.authDaysLeft)) {
      const msLeft = typeof entry.authExpiresAt === 'string' ? Date.parse(entry.authExpiresAt) - now : entry.authDaysLeft * DAY_MS
      if (msLeft <= 3 * DAY_MS) {
        const span = msLeft <= 0 ? '已过期' : `仅剩 ${entry.authDaysLeft} 天`
        log?.(`[WARN] codearts ${entry.id}: 授权（refresh_token）${span}，到期日 ${entry.authExpiresAt}${msLeft <= 0 ? '，需要重新登录' : ''}`)
      } else if (msLeft <= 7 * DAY_MS) {
        log?.(`codearts ${entry.id}: 授权（refresh_token）剩 ${entry.authDaysLeft} 天（${entry.authExpiresAt}），到期后需重新登录`)
      }
    }
  }
  return result
}