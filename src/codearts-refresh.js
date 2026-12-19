// 不能并发续期 —— 本模块用进程内队列 + 跨进程文件锁保证同一份一次性 refresh_token 只有一个写入方。

import { createPrivateKey, randomBytes, sign as cryptoSign } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const STS_TOKEN_ENDPOINT = 'https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens'
const CLIENT_ID = 'codearts-agent'
const GRANT_REFRESH_TOKEN = 'refresh_token'
const TIMEOUT_MS = 20000
export const EARLY_MS = 30 * 60 * 1000

export const LOCK_STALE_MS = 90_000
export const LOCK_WAIT_MS = 8_000
const LOCK_POLL_MS = 50
const LOCK_RENEW_MS = 20_000
// 文件存在但暂时读不出内容（旧版本 open 后还没写完、或磁盘卡了一下）：给这么久的宽限，
// 期间只等待、绝不删。之前一读到 undefined 就把刚建好的锁当成陈旧锁删掉，
// 导致两个进程同时续期、把一次性 refresh_token 烧掉。
const LOCK_UNREADABLE_GRACE_MS = 1_500

const b64url = value => Buffer.from(value).toString('base64url')
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })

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

// ── 跨进程续期锁：同一 credentialRef 同一时刻只有一个进程能拿 refresh_token 去撞 STS ──
// refresh_token 一次性：并发时后到的一方必然拿到 STS5.1806，所以必须互斥、锁内重读、采纳新值。

export function codeArtsHome(env = process.env) {
  const home = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return home !== '' ? home : path.join(os.homedir(), '.dsh')
}

export function codeArtsLockPath(refName, home = codeArtsHome()) {
  const safe = String(refName ?? 'default').replace(/[^A-Za-z0-9_.-]/g, '_')
  return path.join(home, 'channel-pack', 'locks', `codearts-${safe}.lock`)
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  if (process.platform === 'win32') return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

async function readLock(lockPath) {
  try {
    const parsed = JSON.parse(await fsp.readFile(lockPath, 'utf8'))
    if (typeof parsed?.pid === 'number' && typeof parsed?.at === 'number') return parsed
  } catch { /* 读不到或半截内容按可清理处理 */ }
  return undefined
}

function lockIsStale(lock, now) {
  if (now - lock.at > LOCK_STALE_MS) return true
  return !pidAlive(lock.pid)
}

async function breakStale(lockPath, seen) {
  const now = await readLock(lockPath)
  if (seen === undefined) {
    // 刚才没读出内容：如果现在能读出完整内容，说明是别人刚写好的正常锁，不能碰。
    if (now !== undefined) return
    // 仍然读不出：只有确实放了超过宽限期（半截文件 / 崩溃遗留）才清理。
    try {
      const stat = await fsp.stat(lockPath)
      if (Date.now() - stat.mtimeMs < LOCK_UNREADABLE_GRACE_MS) return
    } catch { return }
    try { await fsp.unlink(lockPath) } catch { /* 已被别人清掉 */ }
    return
  }
  if (now === undefined) return
  if (now.pid !== seen.pid || now.at !== seen.at || now.nonce !== seen.nonce) return
  try { await fsp.unlink(lockPath) } catch { /* 已被别人清掉 */ }
}

export async function acquireCodeArtsLock(lockPath, { waitMs = LOCK_WAIT_MS, now = () => Date.now() } = {}) {
  try { fs.mkdirSync(path.dirname(lockPath), { recursive: true }) } catch { /* 目录建不出来时下面的 open 会失败并返回未拿到 */ }
  const deadline = now() + waitMs
  for (;;) {
    const payload = { pid: process.pid, at: now(), nonce: randomBytes(8).toString('hex') }
    // 先把内容完整写进同目录临时文件，再用 link 原子地发布成锁文件：
    // 别人看到的锁从第一刻起就是完整 JSON，不会出现「文件存在但内容为空」的窗口。
    const temp = `${lockPath}.${process.pid}.${payload.nonce}.tmp`
    try {
      await fsp.writeFile(temp, JSON.stringify(payload), { mode: 0o600, flag: 'wx' })
      await fsp.link(temp, lockPath)
      await fsp.unlink(temp).catch(() => {})
      return makeReleaser(lockPath, payload)
    } catch (error) {
      await fsp.unlink(temp).catch(() => {})
      if (error?.code !== 'EEXIST') return undefined
    }
    const held = await readLock(lockPath)
    if (held === undefined || lockIsStale(held, now())) {
      await breakStale(lockPath, held)
      continue
    }
    if (now() >= deadline) return undefined
    await sleep(LOCK_POLL_MS + Math.floor(Math.random() * LOCK_POLL_MS))
  }
}

function makeReleaser(lockPath, payload) {
  let released = false
  const renew = setInterval(() => {
    if (released) return
    void (async () => {
      const current = await readLock(lockPath)
      if (current === undefined || current.pid !== payload.pid || current.nonce !== payload.nonce) {
        clearInterval(renew)
        return
      }
      payload.at = Date.now()
      const temp = `${lockPath}.${payload.pid}.${payload.nonce}.renew`
      try {
        await fsp.writeFile(temp, JSON.stringify(payload), { mode: 0o600 })
        await fsp.rename(temp, lockPath)
      } catch {
        await fsp.unlink(temp).catch(() => {})
      }
    })()
  }, LOCK_RENEW_MS)
  renew.unref?.()
  return async () => {
    if (released) return
    released = true
    clearInterval(renew)
    const now = await readLock(lockPath)
    if (now !== undefined && (now.pid !== payload.pid || now.nonce !== payload.nonce)) return
    try { await fsp.unlink(lockPath) } catch { /* 已经没了 */ }
  }
}

// 拿不到锁返回 undefined（调用方据此跳过本轮，不当失败、不写盘、不判死）。
export async function withCodeArtsLock(lockPath, fn, options = {}) {
  const release = await acquireCodeArtsLock(lockPath, options)
  if (release === undefined) return undefined
  try {
    return await fn()
  } finally {
    await release()
  }
}

// ── STS 续期请求 ──

function tokenError(response, data) {
  const code = String(data?.error_code ?? '')
  const message = String(data?.error_msg ?? data?.error ?? '')
  const error = new Error(`STS ${response.status}${data ? ` ${JSON.stringify(data)}` : ''}`)
  error.status = response.status
  error.code = code
  error.tokenUsed = response.status === 400 && (code === 'STS5.1806' || /has been used|invalid refresh token/i.test(message))
  // 只有真正的 invalid_grant / 过期类才判死；1806 是「这份已被别处用掉」，先重读磁盘，不能和真失效混为一谈。
  error.terminal = !error.tokenUsed && (data?.error === 'invalid_grant' || /ExpiredRefreshToken/.test(code))
  error.retryable = !error.terminal && !error.tokenUsed
  return error
}

export async function refreshCredential(credential, { fetchImpl = fetch, signal, timeoutMs = TIMEOUT_MS } = {}) {
  const dpop = signDpop(credential.dpop_private_key_jwk, 'POST', STS_TOKEN_ENDPOINT)
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    code_verifier: credential.code_verifier,
    grant_type: GRANT_REFRESH_TOKEN,
    refresh_token: credential.refresh_token,
  }).toString()
  const timeout = AbortSignal.timeout(timeoutMs)
  let response
  try {
    response = await fetchImpl(STS_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { DPoP: dpop, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
    })
  } catch (error) {
    const wrapped = new Error(`network: ${String(error?.message ?? error)}`)
    wrapped.terminal = false
    wrapped.retryable = true
    wrapped.code = 'NETWORK'
    throw wrapped
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || !data?.credentials) {
    throw tokenError(response, data)
  }
  if (!data.refresh_token) {
    const error = new Error('STS response missing refresh_token')
    error.retryable = true
    error.terminal = false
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

function rotatedSince(latest, attempted) {
  if (!latest || typeof latest !== 'object' || !hasRefreshMaterial(latest)) return false
  return latest.refresh_token !== attempted.refresh_token || latest.security_token !== attempted.security_token
}

async function readLatest(read, ref) {
  try {
    const resolved = await read(ref)
    if (!resolved?.value) return null
    return JSON.parse(resolved.value)
  } catch {
    return null
  }
}

export async function sweepCodeArts({
  read,
  write,
  accounts,
  log,
  force = false,
  fetchImpl = fetch,
  now = Date.now(),
  lockHome = codeArtsHome(),
  lockWaitMs = LOCK_WAIT_MS,
  usedRecheckMs = 300,
  markDead,
  revive,
  isAlive = () => true,
}) {
  const rows = await accounts()
  const result = { at: new Date(now).toISOString(), checked: 0, refreshed: 0, skipped: 0, failed: 0, accounts: [] }
  const safeMarkDead = async (row, reason, entry) => {
    try { if (typeof markDead === 'function') await markDead(row, reason, entry) } catch (error) { log?.(`codearts ${row.id}: 写入需重登标记失败（不影响结果）— ${String(error?.message ?? error)}`) }
  }
  const safeRevive = async (row, next) => {
    try { if (typeof revive === 'function') await revive(row, next) } catch { /* 下次 sweep 再对齐 */ }
  }
  for (const row of rows) {
    if (typeof row?.credentialRef !== 'string' || row.credentialRef === '') continue
    if (!isAlive()) { result.skipped++; result.accounts.push({ id: row.id, ref: row.credentialRef, action: 'stopped' }); continue }
    const entry = { id: row.id, ref: row.credentialRef, action: 'skipped' }
    result.checked++
    if (row.enabled === false) {
      entry.action = 'disabled'
      result.skipped++
      result.accounts.push(entry)
      continue
    }
    if (row.dead === true || row.needsRelogin === true) {
      entry.action = 'needs-relogin'
      entry.needsRelogin = true
      entry.terminal = true
      result.skipped++
      result.accounts.push(entry)
      continue
    }
    let credential
    try {
      const resolved = await read(row.credentialRef)
      if (!resolved?.value) {
        entry.action = 'missing'
        result.skipped++
        result.accounts.push(entry)
        continue
      }
      credential = JSON.parse(resolved.value)
    } catch (error) {
      entry.action = 'unreadable'
      entry.error = String(error?.message ?? error).slice(0, 200)
      result.failed++
      result.accounts.push(entry)
      continue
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
      continue
    }
    if (!force && !needsRefresh(credential, { now })) {
      entry.action = 'fresh'
      result.skipped++
      result.accounts.push(entry)
      continue
    }
    const lockPath = codeArtsLockPath(row.credentialRef, lockHome)
    const outcome = await withCodeArtsLock(lockPath, async () => {
      // 锁内重读：另一个进程/另一轮 sweep 可能刚写回新值，那份新值绝不能拿旧 token 覆盖。
      const latest = (await readLatest(read, row.credentialRef)) ?? credential
      if (rotatedSince(latest, credential)) {
        entry.action = 'refreshed-externally'
        entry.newExpiresAt = latest.expires_at ?? null
        entry.adopted = true
        result.refreshed++
        await safeRevive(row, latest)
        return
      }
      if (!force && !needsRefresh(latest, { now })) {
        entry.action = 'fresh'
        result.skipped++
        return
      }
      let next
      try {
        next = await refreshCredential(latest, { fetchImpl })
      } catch (error) {
        if (error?.tokenUsed) {
          // 一次性令牌已被别处用掉：等一小会儿再读一次磁盘，看是不是另一写入方刚写回了新值。
          if (usedRecheckMs > 0) await sleep(usedRecheckMs)
          const again = await readLatest(read, row.credentialRef)
          if (rotatedSince(again, latest)) {
            entry.action = 'refreshed-externally'
            entry.newExpiresAt = again.expires_at ?? null
            entry.adopted = true
            result.refreshed++
            await safeRevive(row, again)
            return
          }
          entry.action = 'failed'
          entry.error = String(error?.message ?? error).slice(0, 300)
          entry.terminal = true
          entry.needsRelogin = true
          result.failed++
          await safeMarkDead(row, '授权已失效（refresh_token 已被用掉，STS5.1806），需要重新登录', entry)
          return
        }
        entry.action = 'failed'
        entry.error = String(error?.message ?? error).slice(0, 300)
        entry.terminal = Boolean(error?.terminal)
        entry.needsRelogin = Boolean(error?.terminal)
        entry.retryable = !entry.terminal
        result.failed++
        if (entry.terminal) await safeMarkDead(row, '授权已失效（refresh_token 被上游拒绝），需要重新登录', entry)
        return
      }
      try {
        await write(row.credentialRef, JSON.stringify(next))
      } catch (error) {
        // 已经拿到新令牌但写盘失败：不能清标记，也不能回写旧值；下一轮重读磁盘再判断。
        entry.action = 'failed'
        entry.error = `写入新凭据失败: ${String(error?.message ?? error)}`.slice(0, 300)
        entry.retryable = true
        result.failed++
        return
      }
      entry.action = 'refreshed'
      entry.newExpiresAt = next.expires_at
      result.refreshed++
      await safeRevive(row, next)
    }, { waitMs: lockWaitMs })
    if (outcome === undefined && entry.action === 'skipped') {
      entry.action = 'busy'
      entry.busy = true
      result.skipped++
    }
    result.accounts.push(entry)
  }
  for (const entry of result.accounts) {
    if (entry.action === 'failed') {
      log?.(`codearts ${entry.id}: 续期失败${entry.terminal ? '（refresh_token 已失效，需要重新登录）' : entry.retryable ? '（暂时性错误，下轮重试）' : ''} — ${entry.error}`)
    } else if (entry.action === 'refreshed') {
      log?.(`codearts ${entry.id}: 已续期至 ${entry.newExpiresAt}`)
    } else if (entry.action === 'refreshed-externally') {
      log?.(`codearts ${entry.id}: 令牌已由他处续期，采纳新值（至 ${entry.newExpiresAt}）`)
    } else if (entry.action === 'busy') {
      log?.(`codearts ${entry.id}: 另一处正在续期（锁被占用），本轮跳过`)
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
