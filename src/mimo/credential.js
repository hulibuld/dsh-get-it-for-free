import {
  readFileSync,
  readdirSync,
  existsSync,
  copyFileSync,
  unlinkSync,
  mkdirSync,
  renameSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { CookieJar } from './cookie-jar.js'
import { resolveDshHome } from '../sdk/store.js'

export const REQUIRED_COOKIES = ['passToken', 'cUserId', 'userId']

export const OWN_AUTH_FILENAME = '.mimo-connect-auth.json'

export const OWN_FORMAT_VERSION = 1

export const MIMO_SERVER = 'https://mimo-server-cn.xiaomimimo.com'

export function desktopCookieCandidates(env = process.env) {
  const out = []
  const override = env.MIMO_COOKIE_DB
  if (typeof override === 'string' && override.trim().length > 0) out.push(override.trim())
  const roots = []
  const appData = env.APPDATA
  if (typeof appData === 'string' && appData.length > 0) {
    roots.push(join(appData, 'Xiaomi MiMo'))
  }
  const home = env.HOME ?? env.USERPROFILE
  if (typeof home === 'string' && home.length > 0) {
    roots.push(join(home, '.config', 'Xiaomi MiMo'))
    roots.push(join(home, 'Library', 'Application Support', 'Xiaomi MiMo'))
  }
  for (const root of roots) {
    out.push(join(root, 'Partitions', 'xiaomi-account', 'Network', 'Cookies'))
    out.push(join(root, 'Partitions', 'xiaomi-account', 'Cookies'))
    out.push(join(root, 'Network', 'Cookies'))
    out.push(join(root, 'Cookies'))
    out.push(...partitionCookiePaths(root))
  }
  return [...new Set(out)]
}

function partitionCookiePaths(root) {
  const base = join(root, 'Partitions')
  let entries
  try {
    entries = readdirSync(base, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    out.push(join(base, entry.name, 'Network', 'Cookies'))
    out.push(join(base, entry.name, 'Cookies'))
  }
  return out
}

// WAL mode (measured), which is what makes the fallback in `readDesktopCookies`
function readCookieRows(path) {
  if (!existsSync(path)) return undefined
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      return db.prepare('SELECT host_key, name, value FROM cookies').all()
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}

// but reports `no such table: cookies` — measured, and the opposite of what the
export function readDesktopCookies(dbPath, options = {}) {
  if (!existsSync(dbPath)) return undefined
  const copyFile = options.copyFile ?? copyFileSync
  const scratch = join(tmpdir(), `mimo-ck-${process.pid}-${Date.now()}.db`)
  const sidecars = ['', '-journal', '-wal', '-shm']
  const copied = []
  for (const suffix of sidecars) {
    if (existsSync(dbPath + suffix)) {
      try {
        copyFile(dbPath + suffix, scratch + suffix)
        copied.push(scratch + suffix)
      } catch {
      }
    }
  }
  try {
    const rows = readCookieRows(scratch) ?? readCookieRows(dbPath)
    if (rows === undefined) return undefined
    const byDomain = {}
    let seen = 0
    for (const row of rows) {
      const name = row?.name
      const value = row?.value
      const host = row?.host_key
      if (typeof name !== 'string' || typeof value !== 'string' || value.length === 0) continue
      if (typeof host !== 'string' || host.length === 0) continue
      if (!REQUIRED_COOKIES.includes(name) && name !== 'uLocale') continue
      ;(byDomain[host] ??= {})[name] = value
      if (REQUIRED_COOKIES.includes(name)) seen++
    }
    return seen > 0 ? byDomain : undefined
  } catch {
    return undefined
  } finally {
    for (const path of copied) {
      try {
        unlinkSync(path)
      } catch {}
    }
  }
}

export function ownAuthPath(env = process.env) {
  return join(resolveDshHome(env), OWN_AUTH_FILENAME)
}

export function parseOwnCredential(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined
  if (parsed.version !== undefined && parsed.version !== OWN_FORMAT_VERSION) return undefined
  const c = parsed.credential ?? parsed
  const passToken = typeof c.passToken === 'string' ? c.passToken : ''
  if (passToken.length === 0) return undefined
  return {
    passToken,
    cUserId: typeof c.cUserId === 'string' ? c.cUserId : '',
    userId: typeof c.userId === 'string' ? c.userId : '',
    region: typeof c.region === 'string' && c.region.trim().length > 0 ? c.region.trim().toLowerCase() : undefined,
    serverUrl: typeof c.serverUrl === 'string' && c.serverUrl.trim().length > 0 ? c.serverUrl.trim() : undefined,
    savedAtMs: typeof c.savedAtMs === 'number' ? c.savedAtMs : undefined,
  }
}

export class MiMoCredentialStore {
  #env
  #candidates
  #ownPath
  constructor(options = {}) {
    this.#env = options.env ?? process.env
    this.#ownPath = options.ownPath ?? ownAuthPath(this.#env)
    this.#candidates = options.cookieCandidates ?? desktopCookieCandidates(this.#env)
  }
  cookieCandidates() {
    return [...this.#candidates]
  }
  ownPath() {
    return this.#ownPath
  }
  readOwn() {
    try {
      if (!existsSync(this.#ownPath)) return undefined
      const parsed = parseOwnCredential(readFileSync(this.#ownPath, 'utf-8'))
      if (parsed === undefined) return undefined
      return { ...parsed, source: 'plugin' }
    } catch {
      return undefined
    }
  }
  readDesktop() {
    for (const path of this.#candidates) {
      const byDomain = readDesktopCookies(path)
      if (byDomain === undefined) continue
      let found
      for (const [domain, cookies] of Object.entries(byDomain)) {
        if (domain.includes('account.xiaomi.com') && typeof cookies.passToken === 'string') {
          found = cookies
          break
        }
      }
      if (found === undefined) continue
      return {
        passToken: found.passToken,
        cUserId: found.cUserId ?? '',
        userId: found.userId ?? '',
        source: 'desktop',
        cookiePath: path,
      }
    }
    return undefined
  }
  async resolve() {
    const own = this.readOwn()
    if (own !== undefined) return own
    const desktop = this.readDesktop()
    if (desktop !== undefined) return desktop
    throw new Error(
      'MiMo 尚未登录。请先运行 `dsh plugin --profile <profile> exec dsh-mimo-connect login` ' +
        '完成一次登录，或在 Xiaomi MiMo 桌面端登录后重试。' +
        `（已查找：${this.#candidates.join(', ') || '无可用路径'}）`,
    )
  }
  async status() {
    try {
      return { signedIn: true, credential: await this.resolve() }
    } catch (error) {
      return { signedIn: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }
  identityOf(credential) {
    if (credential === undefined || credential === null) return undefined
    const passToken = typeof credential.passToken === 'string' ? credential.passToken : ''
    if (passToken.length === 0) return undefined
    const id =
      typeof credential.userId === 'string' && credential.userId.length > 0
        ? credential.userId
        : typeof credential.cUserId === 'string' && credential.cUserId.length > 0
          ? credential.cUserId
          : ''
    const digest = createHash('sha256').update(passToken).digest('hex').slice(0, 16)
    return id.length > 0 ? `${id}#${digest}` : `passToken#${digest}`
  }
  static jarFor(credential) {
    const jar = new CookieJar()
    jar.set('.account.xiaomi.com', 'passToken', credential.passToken)
    if (credential.cUserId.length > 0) {
      jar.set('.account.xiaomi.com', 'cUserId', credential.cUserId)
      jar.set('.xiaomi.com', 'cUserId', credential.cUserId)
    }
    if (credential.userId.length > 0) {
      jar.set('.account.xiaomi.com', 'userId', credential.userId)
      jar.set('.xiaomi.com', 'userId', credential.userId)
    }
    return jar
  }
}