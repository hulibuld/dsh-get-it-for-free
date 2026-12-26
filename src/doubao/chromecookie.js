// 「该内容涉嫌违反豆包使用规范」。实测：同一台机器、同一账号，把 cookie

import { execFile } from 'node:child_process'
import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { access, copyFile, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const DOMAIN_HINT = 'doubao'
const KEY_COOKIES = ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt', 's_v_web_id', 'ttwid', 'uid_tt', 'uid_tt_ss']
// 一个 profile 里必须同时有这些，才算「这个站点登过」；缺一个就当没登。
const REQUIRED_COOKIES = ['s_v_web_id', 'sessionid']
const IDENTITY_COOKIE = 'sessionid'

function run(file, args, timeoutMs = 4_000) {
  return new Promise(resolve => {
    execFile(file, args, { timeout: timeoutMs, encoding: 'utf8' }, (error, stdout) => {
      resolve(error ? '' : String(stdout ?? '').trim())
    })
  })
}

async function deriveKey(safeStorageService) {
  if (process.platform === 'darwin') {
    const password = await run('security', ['find-generic-password', '-w', '-s', safeStorageService])
    if (password === '') return null
    return pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')
  }
  if (process.platform === 'linux') {
    return pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1')
  }
  return null
}

function decryptValue(key, buffer) {
  if (!buffer || buffer.length === 0) return ''
  const head = buffer.subarray(0, 3).toString('latin1')
  if (head === 'v20') return ''
  if (head !== 'v10') return buffer.toString('utf8')
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
    let out = Buffer.concat([decipher.update(buffer.subarray(3)), decipher.final()])
// Chrome 130 起在明文前塞了 32 字节的域名 SHA256，去掉才是值。
    if (out.length > 32) out = out.subarray(32)
    return out.toString('utf8')
  } catch {
    return ''
  }
}

const BROWSERS = [
  { id: 'chrome', darwin: ['Library/Application Support/Google/Chrome', 'Chrome Safe Storage'], linux: ['.config/google-chrome', ''] },
  { id: 'edge', darwin: ['Library/Application Support/Microsoft Edge', 'Microsoft Edge Safe Storage'], linux: ['.config/microsoft-edge', ''] },
  { id: 'brave', darwin: ['Library/Application Support/BraveSoftware/Brave-Browser', 'Brave Safe Storage'], linux: ['.config/BraveSoftware/Brave-Browser', ''] },
  { id: 'chromium', darwin: ['Library/Application Support/Chromium', 'Chromium Safe Storage'], linux: ['.config/chromium', ''] },
// 实测（scripts/probes/archive/_db-work-cookie.mjs）：豆包桌面端的钥匙串项名是
  { id: 'doubao-desktop', darwin: ['Library/Application Support/Doubao', 'Doubao Browser Safe Storage'], linux: ['.config/Doubao', 'Doubao Browser Safe Storage'], doubaoOnly: true },
  { id: 'doubao-work', darwin: ['Library/Application Support/DoubaoWork', 'DoubaoWork Browser Safe Storage'], linux: ['.config/DoubaoWork', 'DoubaoWork Browser Safe Storage'], doubaoOnly: true },
]

// 这个 profile 里到底有没有 cookie 库。没有库就没有可解的东西，
// 不能为了它去读钥匙串——那样每扫一次就弹一次授权框。
async function hasCookies(dir) {
  for (const relative of ['Cookies', path.join('Network', 'Cookies')]) {
    try {
      await access(path.join(dir, relative))
      return true
    } catch { /* 换下一个位置 */ }
  }
  return false
}

async function profileDirs(root) {
  const out = []
  const names = ['Default', ...Array.from({ length: 20 }, (_, index) => `Profile ${index + 1}`)]
  for (const name of names) {
    const dir = path.join(root, name)
    if (await hasCookies(dir)) out.push(dir)
  }
  return out
}

async function readCookiesFile(source, key, domainHint) {
  let dir = ''
  try {
    dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-doubao-ck-'))
    await copyFile(source, path.join(dir, 'Cookies'))
    for (const suffix of ['-wal', '-shm']) {
      await copyFile(source + suffix, path.join(dir, `Cookies${suffix}`)).catch(() => {})
    }
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(dir, 'Cookies'))
    let rows = []
    try {
      rows = db.prepare("SELECT name, encrypted_value, value FROM cookies WHERE host_key LIKE ?").all(`%${domainHint}%`)
    } finally {
      db.close?.()
    }
    const jar = new Map()
    for (const row of rows) {
      const raw = row.value || decryptValue(key, Buffer.from(row.encrypted_value ?? []))
      if (typeof raw === 'string' && raw !== '') jar.set(String(row.name), raw)
    }
    return jar
  } catch {
    return null
  } finally {
    if (dir !== '') await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function readProfileCookies(profile, key, domainHint) {
  for (const relative of ['Cookies', path.join('Network', 'Cookies')]) {
    const jar = await readCookiesFile(path.join(profile, relative), key, domainHint)
    if (jar !== null && jar.size > 0) return jar
  }
  return null
}

function issuedAt(jar) {
  const guard = decodeURIComponent(jar.get('sid_guard') ?? '')
  const [, issued] = guard.split('|')
  const value = Number(issued)
  return Number.isFinite(value) && value > 0 ? value : 0
}

// domainHint 换个站点就能复用（豆包默认；秒悟网页版传 'meoo.com'）。
export async function browserCookieSnapshot({
  preferSessionId = '',
  domainHint = DOMAIN_HINT,
  requireCookies = REQUIRED_COOKIES,
  sessionCookie = IDENTITY_COOKIE,
// 没登过 / 解不开 / 不是要找的那个号，就照旧全扫 —— 向后兼容，不传等于没有。
  preferredProfile = '',
} = {}) {
  if (process.platform === 'win32') return null
  const home = os.homedir()
  const roots = []
  for (const browser of BROWSERS) {
    if (browser.doubaoOnly === true && domainHint !== DOMAIN_HINT) continue
    const [relative, service] = process.platform === 'darwin' ? browser.darwin : browser.linux
    roots.push({ id: browser.id, root: path.join(home, relative), service })
  }
  async function readOne(browserId, profile, key) {
    const jar = await readProfileCookies(profile, key, domainHint)
    if (!jar || jar.size === 0) return null
    if (!requireCookies.every(name => jar.has(name))) return null
    return { jar, stamp: issuedAt(jar), browser: browserId, profile }
  }
  const found = []
  const wanted = typeof preferredProfile === 'string' ? preferredProfile : ''
  if (wanted !== '') {
    const owner = roots.find(row => wanted.startsWith(row.root + path.sep))
    if (owner && await hasCookies(wanted)) {
      const key = await deriveKey(owner.service)
      const hit = key === null ? null : await readOne(owner.id, wanted, key)
      if (hit !== null && (preferSessionId === '' || hit.jar.get(sessionCookie) === preferSessionId)) found.push(hit)
    }
  }
  if (found.length === 0) {
    for (const row of roots) {
      const profiles = (await profileDirs(row.root)).filter(profile => profile !== wanted)
      // 这个浏览器在这台机器上没有可读的 cookie 库，就别碰它的钥匙串。
      if (profiles.length === 0) continue
      const key = await deriveKey(row.service)
      if (key === null) continue
      for (const profile of profiles) {
        const hit = await readOne(row.id, profile, key)
        if (hit !== null) found.push(hit)
      }
    }
  }
  if (found.length === 0) return null
  const exact = preferSessionId === '' ? null : found.find(row => row.jar.get(sessionCookie) === preferSessionId)
  const best = exact ?? found.reduce((a, b) => (b.stamp > a.stamp ? b : a))
  const parts = []
  for (const [name, value] of best.jar) parts.push(`${name}=${value}`)
  const candidates = found.map(row => ({
    browser: row.browser,
    profile: row.profile,
    issuedAt: row.stamp,
    cookieHeader: [...row.jar].map(([name, value]) => `${name}=${value}`).join('; '),
  }))
  return {
    browser: best.browser,
    profile: best.profile,
    jar: best.jar,
    issuedAt: best.stamp,
    cookieHeader: parts.join('; '),
    candidates,
  }
}

function parseJar(cookieHeader) {
  const jar = new Map()
  for (const part of String(cookieHeader ?? '').split(';')) {
    const row = part.trim()
    if (row === '') continue
    const index = row.indexOf('=')
    if (index <= 0) continue
    jar.set(row.slice(0, index), row.slice(index + 1))
  }
  return jar
}

export function serializeJar(jar) {
  const parts = []
  for (const [name, value] of jar) parts.push(`${name}=${value}`)
  return parts.join('; ')
}

export function mergeCookie(stored, snapshot) {
  const current = parseJar(stored)
  if (!snapshot) return { cookieHeader: String(stored ?? ''), changed: false, reason: 'no-browser' }
  const incoming = snapshot.jar
  const storedFp = current.get('s_v_web_id') ?? ''
  const liveFp = incoming.get('s_v_web_id') ?? ''
  const storedIssued = issuedAt(current)
  const newer = storedFp !== liveFp || snapshot.issuedAt > storedIssued
  if (!newer) return { cookieHeader: String(stored ?? ''), changed: false, reason: 'stored-is-fresh' }
  const next = new Map(current)
  for (const [name, value] of incoming) if (!next.has(name)) next.set(name, value)
  for (const name of KEY_COOKIES) if (incoming.has(name)) next.set(name, incoming.get(name))
  return {
    cookieHeader: serializeJar(next),
    changed: true,
    reason: storedFp !== liveFp ? 'fresh-fingerprint' : 'fresh-session',
  }
}