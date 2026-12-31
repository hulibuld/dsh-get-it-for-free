// WorkBuddy 国际版桌面端登录态的只读读取。
//
// 桌面端把登录态写在 CodeBuddyExtension/Data/Public/auth/workbuddy-desktop-ai.info
// （国际版）。5.6 起 accessToken / refreshToken 变成 $wbEncrypted 信封
// （AES-256-GCM，suite 1），解封密钥来自桌面端 Electron 自己的存储绑定：
// 以 ELECTRON_RUN_AS_NODE=1 跑一次它的二进制，读 loggerGet() 里的密封串，
// 再 sha256 得到保护密钥。密钥只留在内存，不落盘、不打印。
// 这里只读，从不回写桌面端文件；插件自己的凭据副本由调用方维护。
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const AUTH_DIR = ['CodeBuddyExtension', 'Data', 'Public', 'auth']
const INTL_FILE = 'workbuddy-desktop-ai.info'
const HELPER_SCRIPT = 'process.stdout.write(String(process._linkedBinding("electron_browser_workbuddy_storage").loggerGet()))'
const HELPER_TIMEOUT_MS = 15_000

/** 桌面端登录文件候选路径（只看桌面端自己的 auth 目录，不碰 CLI / 宿主凭据库）。 */
export function workbuddyDesktopAuthCandidates(platform = process.platform, home = os.homedir(), env = process.env) {
  const out = []
  if (platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support')
    out.push({ edition: 'intl', path: path.join(base, ...AUTH_DIR, INTL_FILE) })
    return out
  }
  if (platform === 'win32') {
    for (const root of [env.LOCALAPPDATA, env.APPDATA, path.join(home, 'AppData', 'Local'), path.join(home, 'AppData', 'Roaming')]) {
      if (typeof root !== 'string' || root === '') continue
      const candidate = path.join(root, ...AUTH_DIR, INTL_FILE)
      if (!out.some((entry) => entry.path === candidate)) out.push({ edition: 'intl', path: candidate })
    }
    return out
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config')
  const dataHome = env.XDG_DATA_HOME || path.join(home, '.local', 'share')
  out.push({ edition: 'intl', path: path.join(configHome, ...AUTH_DIR, INTL_FILE) })
  out.push({ edition: 'intl', path: path.join(dataHome, ...AUTH_DIR, INTL_FILE) })
  return out
}

/** 桌面端 Electron 可执行文件候选（用它的私有绑定取解封密钥）。 */
export function workbuddyElectronCandidates(platform = process.platform, home = os.homedir(), env = process.env) {
  const out = []
  const extra = typeof env.WORKBUDDY_ELECTRON_BIN === 'string' ? env.WORKBUDDY_ELECTRON_BIN.trim() : ''
  if (extra !== '') out.push(extra)
  if (platform === 'darwin') {
    out.push('/Applications/WorkBuddy AI.app/Contents/MacOS/Electron')
    out.push(path.join(home, 'Applications', 'WorkBuddy AI.app', 'Contents', 'MacOS', 'Electron'))
  } else if (platform === 'win32') {
    for (const root of [env.LOCALAPPDATA, env.APPDATA, path.join(home, 'AppData', 'Local'), path.join(home, 'AppData', 'Roaming')]) {
      if (typeof root !== 'string' || root === '') continue
      out.push(path.join(root, 'Programs', 'WorkBuddyAI', 'WorkBuddyAI.exe'))
    }
  }
  return [...new Set(out)]
}

function lengthPrefixedUtf8(value) {
  const bytes = Buffer.from(value, 'utf8')
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(bytes.length)
  return Buffer.concat([header, bytes])
}

function contextAad(keyId, suite) {
  const suiteBytes = Buffer.allocUnsafe(4)
  suiteBytes.writeUInt32BE(suite)
  return Buffer.concat([
    Buffer.from('WB-AAD\0', 'ascii'),
    Buffer.from([1]),
    lengthPrefixedUtf8('WBEV1'),
    lengthPrefixedUtf8('sym-v1'),
    suiteBytes,
    lengthPrefixedUtf8(keyId),
    Buffer.from([2]),
    Buffer.from([0]),
    Buffer.from([0]),
  ])
}

function decodeBase64Strict(value, expectedLength) {
  if (typeof value !== 'string' || value === '') return undefined
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length === 0) return undefined
  if (decoded.toString('base64').replace(/=+$/u, '') !== value.replace(/=+$/u, '')) return undefined
  if (expectedLength !== undefined && decoded.length !== expectedLength) return undefined
  return decoded
}

/** 解一个 $wbEncrypted 信封；结构不认识或解不开返回 undefined。 */
export function openWorkbuddyAuthField(field, key) {
  try {
    if (typeof field === 'string') return field
    if (field === null || typeof field !== 'object' || field.$wbEncrypted !== 1 || typeof field.envelope !== 'string') return undefined
    const inner = JSON.parse(Buffer.from(field.envelope, 'base64').toString('utf8'))
    if (inner === null || typeof inner !== 'object' || inner.suite !== 1 || typeof inner.keyId !== 'string') return undefined
    const nonce = decodeBase64Strict(inner.nonce, 12)
    const authTag = decodeBase64Strict(inner.authTag, 16)
    const ciphertext = decodeBase64Strict(inner.ciphertext)
    if (nonce === undefined || authTag === undefined || ciphertext === undefined) return undefined
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 })
    decipher.setAAD(contextAad(inner.keyId, inner.suite))
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return undefined
  }
}

const keyCache = new Map()

/** 取桌面端的解封密钥；只在内存里缓存。拿不到返回 undefined。 */
export function resolveWorkbuddyStorageKey(platform = process.platform, home = os.homedir(), env = process.env) {
  for (const bin of workbuddyElectronCandidates(platform, home, env)) {
    if (keyCache.has(bin)) return keyCache.get(bin)
    let raw = ''
    try {
      raw = execFileSync(bin, ['-e', HELPER_SCRIPT], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: HELPER_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString()
    } catch {
      continue
    }
    try {
      const payload = JSON.parse(raw.trim())
      if (payload?.version !== 1 || typeof payload.atRestSecretKey !== 'string' || payload.atRestSecretKey === '') continue
      const key = crypto.createHash('sha256').update(payload.atRestSecretKey, 'utf8').digest()
      keyCache.set(bin, key)
      return key
    } catch {
      continue
    }
  }
  return undefined
}

/**
 * 解析一份桌面端 auth 文件文本。 tokens 可能是明文或 $wbEncrypted 信封；
 * 解不出来返回 undefined（不抛）。
 */
export function parseWorkbuddyDesktopAuth(text, key) {
  let document
  try {
    document = JSON.parse(String(text))
  } catch {
    return undefined
  }
  if (document === null || typeof document !== 'object') return undefined
  const auth = document.auth
  const account = document.account
  if (auth === null || typeof auth !== 'object' || account === null || typeof account !== 'object') return undefined
  const accessToken = openWorkbuddyAuthField(auth.accessToken, key)
  const refreshToken = openWorkbuddyAuthField(auth.refreshToken, key)
  if (typeof accessToken !== 'string' || accessToken === '' || typeof refreshToken !== 'string') return undefined
  const uid = typeof account.uid === 'string' ? account.uid : typeof account.uid === 'number' ? String(account.uid) : ''
  if (uid === '') return undefined
  const domain = typeof auth.domain === 'string' ? auth.domain : ''
  if (!/(^|\.)workbuddy\.ai$/i.test(domain)) return undefined
  const nickname = openWorkbuddyAuthField(account.nickname, key) || (typeof account.email === 'string' ? account.email : '') || uid
  const expiresAt = Number.isFinite(auth.expiresAt) ? (auth.expiresAt > 1e12 ? auth.expiresAt : auth.expiresAt * 1000) : 0
  const refreshExpiresAt = Number.isFinite(auth.refreshExpiresAt) ? (auth.refreshExpiresAt > 1e12 ? auth.refreshExpiresAt : auth.refreshExpiresAt * 1000) : 0
  return {
    uid,
    nickname,
    email: typeof account.email === 'string' ? account.email : '',
    domain,
    accessToken,
    refreshToken,
    expiresAt,
    refreshExpiresAt,
  }
}

/** 读取本机 WorkBuddy 国际版桌面端当前登录的账号；读不到返回 undefined。 */
export function readWorkbuddyDesktopLogin({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  for (const candidate of workbuddyDesktopAuthCandidates(platform, home, env)) {
    let text
    try {
      text = fs.readFileSync(candidate.path, 'utf8')
    } catch {
      continue
    }
    if (text.trim() === '') continue
    let document
    try { document = JSON.parse(text) } catch { continue }
    const accessToken = document?.auth?.accessToken
    const needsKey = accessToken !== null && typeof accessToken === 'object'
    const key = needsKey ? resolveWorkbuddyStorageKey(platform, home, env) : undefined
    const login = parseWorkbuddyDesktopAuth(text, key)
    if (login === undefined) continue
    return { ...login, path: candidate.path }
  }
  return undefined
}

let identityCache

/**
 * 聊天请求的客户端版本：应用版本取桌面端缓存里的 genieVersion，CLI 版本取安装包
 * 里自带的 package.json。读不到就退回内置常量。
 */
export function workbuddyClientIdentity(home = os.homedir(), platform = process.platform) {
  if (identityCache !== undefined) return identityCache
  let appVersion = '5.13.4'
  let cliVersion = '2.185.0'
  try {
    const dir = path.join(home, '.workbuddy-ai', 'cache')
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith('acc-product-config-v3') || !name.endsWith('.json')) continue
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      if (typeof record?.genieVersion === 'string' && /^\d+\.\d+\.\d+$/.test(record.genieVersion)) {
        appVersion = record.genieVersion
        break
      }
    }
  } catch {
  }
  const cliCandidates = platform === 'darwin'
    ? [
        '/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/package.json',
        path.join(home, 'Applications', 'WorkBuddy AI.app', 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'package.json'),
      ]
    : []
  for (const candidate of cliCandidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8'))
      if (typeof pkg?.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version)) {
        cliVersion = pkg.version
        break
      }
    } catch {
    }
  }
  identityCache = { appVersion, cliVersion }
  return identityCache
}
