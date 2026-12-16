// TRAE 桌面端本地登录态的只读读取。
//
// 桌面端把登录态写在 Electron 的 storage.json 里，键是 `iCubeAuthInfo://icube.cloudide`，
// 值是用 AES-128-CBC 包起来的一层 base64（64 字节 sha512 校验 + 明文 JSON）。
// 这里只解密读出来，从不回写桌面端文件；插件自己的账号池由调用方维护。
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const AUTH_KEY = 'iCubeAuthInfo://icube.cloudide'
const DC_PREFIX = 'iCubeAuthInfo://icube-dc:'

// 两种包装头：老版本（aes）与私有版本（aes-private），盐各由两份内置常量异或得到。
const HEADER_AES = Buffer.from([116, 99, 5, 16, 0, 0])
const HEADER_PRIVATE = Buffer.from([18, 57, 32, 32, 2, 3])
const SALT_A = Buffer.from('Uglq1TA2pTi/QKOegfPX+3zjOYKbL/+HNI5DRMTe6ctUe5QypsIjPe5MlQtC+sNOCC6hZijZJLJ2W6JJbYvRJQ==', 'base64')
const SALT_B = Buffer.from('H92oM4gHxzGxEhBZJ4DsX2BRf6kZtUoNLeV6n5PJnO+g4DtNrir1sMjruzyDU5lhFysEfrp31ibhaRRjVSEMfQ==', 'base64')
const SALT_C = Buffer.from('v8DY+nr23GEf/mIbCEhHsIdjYBJ/Zcto02a/fSVIlpwz5XkjEZmNsW6DloCs//4GEow3Puz5h0CHDHUEWZWo0Q==', 'base64')
const SALT_D = Buffer.from('9swa6OhGgW3fkqnyF/FpkTLEpSr+eAM29M/RVTUGimqvlB/MurqltleOMQonbhqaVjitfRJAxuFjY1NSv4ZMqg==', 'base64')

function xor(a, b) {
  const out = Buffer.alloc(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ (b[i] ?? 0)
  return out
}

/** 解一个 iCubeAuthInfo 值；明文 JSON 直接返回。解不开抛错。 */
export function decryptTraeStorageValue(encoded) {
  const trimmed = String(encoded ?? '').trim()
  if (trimmed === '') throw new Error('empty trae auth value')
  if (trimmed.startsWith('{')) return trimmed
  const buf = Buffer.from(trimmed, 'base64')
  if (buf.length <= 102) throw new Error('trae ciphertext too short')
  const header = buf.subarray(0, 6)
  let salt
  if (header.equals(HEADER_AES)) salt = xor(SALT_A, SALT_B)
  else if (header.equals(HEADER_PRIVATE)) salt = xor(SALT_C, SALT_D)
  else throw new Error('unsupported trae cipher header')
  const random = buf.subarray(6, 38)
  const cipherText = buf.subarray(38)
  const first = crypto.createHash('sha512').update(random).digest()
  const derived = crypto.createHash('sha512').update(Buffer.concat([first, salt])).digest()
  const decipher = crypto.createDecipheriv('aes-128-cbc', derived.subarray(0, 16), derived.subarray(16, 32))
  const plain = Buffer.concat([decipher.update(cipherText), decipher.final()])
  if (plain.length < 64) throw new Error('trae plaintext too short')
  const expected = plain.subarray(0, 64)
  const body = plain.subarray(64)
  if (!expected.equals(crypto.createHash('sha512').update(body).digest())) throw new Error('trae integrity check failed')
  return body.toString('utf8')
}

function parseJson(value) {
  try {
    const parsed = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/** 桌面端 storage.json 的候选路径（只列桌面端，不碰 CLI 的令牌文件）。 */
export function traeDesktopStorageCandidates(platform = process.platform, home = os.homedir(), env = process.env, explicitDirs = []) {
  if (Array.isArray(explicitDirs) && explicitDirs.length > 0) {
    const fromExplicit = []
    for (const entry of explicitDirs) {
      if (typeof entry !== 'string' || entry.trim() === '') continue
      const edition = /solo/i.test(entry) ? (/sg|global|intl/i.test(entry) ? 'solo-sg' : 'solo') : (/trae(\s|$|_|-)?(ai|sg|global|intl)/i.test(entry) || /^(trae|trae-ai|trae-global)$/i.test(entry) ? 'sg' : 'cn')
      fromExplicit.push({ edition, path: path.join(entry, 'User', 'globalStorage', 'storage.json') })
    }
    if (fromExplicit.length > 0) return fromExplicit
  }
  const editions = [
    { edition: 'cn', app: 'Trae CN' },
    { edition: 'solo', app: 'TRAE SOLO CN' },
    { edition: 'sg', app: 'Trae' },
    { edition: 'solo-sg', app: 'TRAE SOLO' },
  ]
  const out = []
  for (const { edition, app } of editions) {
    let roots
    let names
    if (platform === 'darwin') {
      roots = [path.join(home, 'Library', 'Application Support')]
      names = [app]
    } else if (platform === 'win32') {
      roots = [env.APPDATA, path.join(home, 'AppData', 'Roaming')].filter((v, i, all) => typeof v === 'string' && v !== '' && all.indexOf(v) === i)
      names = edition === 'solo' ? ['TRAE SOLO CN', 'trae-solo-cn'] : edition === 'solo-sg' ? ['TRAE SOLO'] : edition === 'cn' ? ['Trae CN', 'trae-cn'] : ['Trae']
    } else {
      roots = [env.XDG_CONFIG_HOME || path.join(home, '.config')]
      names = edition === 'cn' ? ['trae-cn', 'Trae CN'] : edition === 'sg' ? ['trae', 'Trae'] : edition === 'solo' ? ['trae-solo-cn', 'TRAE SOLO CN'] : ['trae-solo', 'TRAE SOLO']
    }
    for (const root of roots) for (const name of names) {
      out.push({ edition, path: path.join(root, name, 'User', 'globalStorage', 'storage.json') })
    }
  }
  return out
}

export function jwtIssuedAtMs(token) {
  try {
    const parts = String(token).split('.')
    if (parts.length < 2) return 0
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    const iat = Number(payload?.iat)
    return Number.isFinite(iat) && iat > 0 ? iat * 1000 : 0
  } catch {
    return 0
  }
}

function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value > 1e12 ? value : value * 1000
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value)
    if (Number.isFinite(numeric) && numeric > 0) return numeric > 1e12 ? numeric : numeric * 1000
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

/**
 * 把一个 storage.json 的文本解析成账号池能用的凭据；读不出来返回 undefined。
 * 只读、不抛：桌面端升级改了格式，插件照常走原来的凭据。
 */
export function parseTraeDesktopStorage(text, edition = 'cn') {
  const storage = parseJson(String(text))
  if (storage === undefined) return undefined
  const encoded = storage[AUTH_KEY]
  if (typeof encoded !== 'string' || encoded.trim() === '') return undefined
  let auth
  try {
    auth = parseJson(decryptTraeStorageValue(encoded))
  } catch {
    return undefined
  }
  if (auth === undefined) return undefined
  const accessToken = typeof auth.token === 'string' ? auth.token : typeof auth.accessToken === 'string' ? auth.accessToken : ''
  const refreshToken = typeof auth.refreshToken === 'string' ? auth.refreshToken : ''
  const userId = typeof auth.userId === 'string' ? auth.userId : typeof auth.userId === 'number' ? String(auth.userId) : ''
  if (accessToken === '' || userId === '') return undefined
  const account = auth.account && typeof auth.account === 'object' ? auth.account : {}
  const region = auth.userRegion && typeof auth.userRegion === 'object' ? auth.userRegion.region : auth.userRegion
  const expiresAt = toMs(auth.expiredAt)
  const refreshExpiresAt = toMs(auth.refreshExpiredAt)
  const issuedAt = jwtIssuedAtMs(accessToken) || toMs(auth.tokenReleaseAt) || (expiresAt > 0 ? expiresAt - 14 * 86400000 : 0)
  const phone = typeof account.nonPlainTextMobile === 'string' ? account.nonPlainTextMobile : ''
  const email = typeof account.email === 'string' ? account.email : ''
  const nickname = typeof account.username === 'string' && account.username.trim() !== ''
    ? account.username.trim()
    : phone || email || userId
  const enterpriseId = typeof account.cloudIdeTenantId === 'string' && account.cloudIdeTenantId !== ''
    ? account.cloudIdeTenantId
    : typeof account.tenant_id === 'string' ? account.tenant_id : ''
  const host = typeof auth.host === 'string' ? auth.host : ''
  const dcKeys = Object.keys(storage).filter(key => key.startsWith(DC_PREFIX) && /^\d+$/.test(key.slice(DC_PREFIX.length)))
  const machineId = typeof storage['telemetry.machineId'] === 'string' ? storage['telemetry.machineId'] : ''
  const dcKey = dcKeys[0]
  const deviceId = dcKey !== undefined ? dcKey.slice(DC_PREFIX.length) : (typeof storage['telemetry.devDeviceId'] === 'string' ? storage['telemetry.devDeviceId'] : '')
  // 设备私钥只用来签续期请求的 DeviceProof，不写进凭据库。桌面端没生成过密钥对时留空。
  let deviceKeyPair
  if (dcKey !== undefined) {
    try {
      const pair = parseJson(decryptTraeStorageValue(storage[dcKey]))
      if (pair !== undefined && typeof pair.privateKeyPEM === 'string' && typeof pair.publicKeyPEM === 'string' && pair.privateKeyPEM !== '' && pair.publicKeyPEM !== '') {
        deviceKeyPair = { privateKeyPEM: pair.privateKeyPEM, publicKeyPEM: pair.publicKeyPEM }
      }
    } catch {
      deviceKeyPair = undefined
    }
  }
  const credential = {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: expiresAt > 0 ? String(expiresAt) : '',
    uid: userId,
    nickname,
    machine_id: machineId,
    device_id: deviceId,
    enterprise_id: enterpriseId,
  }
  if (phone !== '') credential.phone = phone
  if (email !== '') credential.email = email
  if (refreshExpiresAt > 0) credential.refresh_expires_at = String(refreshExpiresAt)
  if (host !== '') credential.api_host = host
  return {
    uid: userId,
    edition,
    issuedAt,
    expiresAt,
    refreshExpiresAt,
    credential,
    region: typeof region === 'string' ? region : '',
    machineId,
    deviceId,
    ...deviceKeyPair === undefined ? {} : { deviceKeyPair },
  }
}

/** 扫描本机所有桌面端候选文件；每个可读的登录态一条，按 uid 去重（后读到的旧版本不覆盖新的）。 */
export function readTraeDesktopLogins(candidates = traeDesktopStorageCandidates()) {
  const byUid = new Map()
  for (const candidate of candidates) {
    let text
    try {
      text = fs.readFileSync(candidate.path, 'utf8')
    } catch {
      continue
    }
    const parsed = parseTraeDesktopStorage(text, candidate.edition)
    if (parsed === undefined) continue
    const incumbent = byUid.get(parsed.uid)
    if (incumbent === undefined || parsed.issuedAt > incumbent.issuedAt) byUid.set(parsed.uid, { ...parsed, storagePath: candidate.path })
  }
  return [...byUid.values()]
}


/** 桌面端续期用的 OAuth 客户端标识（与桌面端安装包一致，凭证按它绑定）。 */
export const TRAE_DESKTOP_CLIENT_ID = 'ono9krqynydwx5'
export const TRAE_DESKTOP_EXCHANGE_PATH = '/trae/api/v3/oauth/ExchangeToken'
export const TRAE_DESKTOP_DEFAULT_HOST = 'https://api.trae.cn' // attribution-ok 上游续期接口地址

function osInfoOf(platform = process.platform) {
  return platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : platform
}

/**
 * 用桌面端安装私钥签名的 DeviceProof 换新令牌（v3 契约）。
 * 返回 { accessToken, refreshToken, expiresAt, refreshExpiresAt }；HTTP 或业务拒绝时抛出带 httpStatus / code 的错误。
 */
export async function exchangeTraeDesktopToken(credential, device, { fetcher = fetch, now = Date.now(), host = '', clientId = TRAE_DESKTOP_CLIENT_ID, platformCode = 'IDE_PC' } = {}) {
  const refreshToken = typeof credential?.refresh_token === 'string' ? credential.refresh_token : ''
  if (refreshToken === '') throw new Error('TRAE 凭据没有 refresh_token')
  if (device === undefined || device === null || typeof device.privateKeyPEM !== 'string') throw new Error('TRAE 桌面端设备密钥不可用')
  const base = String(host || credential?.api_host || TRAE_DESKTOP_DEFAULT_HOST).replace(/\/+$/, '')
  const timestamp = Math.floor(now / 1000)
  const nonce = crypto.randomBytes(16).toString('hex')
  const message = ['POST', TRAE_DESKTOP_EXCHANGE_PATH, clientId, refreshToken, String(timestamp), nonce].join('\n')
  const signature = crypto.sign('sha256', Buffer.from(message, 'utf8'), device.privateKeyPEM).toString('base64')
  const body = {
    ClientID: clientId,
    ClientSecret: '',
    RefreshToken: refreshToken,
    DeviceInfo: {
      DeviceID: device.deviceId ?? '',
      MachineID: device.machineId ?? '',
      PlatformCode: platformCode,
      DeviceType: 'PC',
      DevicePublicKey: device.publicKeyPEM ?? '',
      OSInfo: osInfoOf(),
      OSVersion: osInfoOf() === 'mac' ? 'macOS' : osInfoOf(),
    },
    DeviceProof: { Signature: signature, Timestamp: timestamp, Nonce: nonce },
  }
  let response
  try {
    response = await fetcher(`${base}${TRAE_DESKTOP_EXCHANGE_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Trae/3.4.37' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
  } catch (error) {
    const failure = new Error(`TRAE 桌面端续期网络失败：${error instanceof Error ? error.message : String(error)}`)
    failure.httpStatus = 0
    throw failure
  }
  const text = await response.text().catch(() => '')
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = undefined }
  const result = parsed && typeof parsed === 'object' ? (parsed.Result ?? parsed.result) : undefined
  const accessToken = typeof result?.Token === 'string' ? result.Token : ''
  if (accessToken === '') {
    const err = parsed?.ResponseMetadata?.Error
    const code = err?.Code !== undefined ? String(err.Code) : ''
    const messageText = typeof err?.Message === 'string' ? err.Message : text.trim().slice(0, 160)
    const failure = new Error(`TRAE 桌面端续期被拒（HTTP ${response.status}${code ? ` / ${code}` : ''}）：${messageText}`)
    failure.httpStatus = response.status
    failure.code = code
    throw failure
  }
  let expiresAt = 0
  const rawExp = result?.TokenExpireAt
  if (typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > 0) expiresAt = rawExp > 1e12 ? rawExp : rawExp * 1000
  else if (typeof rawExp === 'string') { const parsedDate = Date.parse(rawExp); if (Number.isFinite(parsedDate)) expiresAt = parsedDate }
  if (expiresAt === 0) expiresAt = jwtIssuedAtMs(accessToken)
  let refreshExpiresAt = 0
  const rawRefreshExp = result?.RefreshExpireAt
  if (typeof rawRefreshExp === 'number' && Number.isFinite(rawRefreshExp) && rawRefreshExp > 0) refreshExpiresAt = rawRefreshExp > 1e12 ? rawRefreshExp : rawRefreshExp * 1000
  return {
    accessToken,
    refreshToken: typeof result?.RefreshToken === 'string' ? result.RefreshToken : '',
    expiresAt,
    refreshExpiresAt,
  }
}
