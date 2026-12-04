import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const REPO = ''

// 2026-10-17 from a mainland-CN link: raw took 16.6 s and frequently timed out
const RAW_PROXY = 'https://gh-proxy.com'

function viaRawProxy(inner) {
  return `${RAW_PROXY}/https://raw.githubusercontent.com/${inner}`
}

export const DEFAULT_MANIFEST_SOURCES = [
  `https://raw.githubusercontent.com/${REPO}/main/feed/manifest.json`,
  `https://cdn.jsdelivr.net/gh/${REPO}@main/feed/manifest.json`,
  `https://gcore.jsdelivr.net/gh/${REPO}@main/feed/manifest.json`,
  viaRawProxy(`${REPO}/main/feed/manifest.json`),
]

export const PINNED_MANIFEST_PUBLIC_KEY = 'MCowBQYDK2VwAyEAeLdSVwYFyazc2PIBC0oLsvo4LghGEQz9iXIl3CqRuXI='

const SIGNED_FIELDS = ['version', 'base', 'publishedAt', 'notes', 'files', 'minSupported']

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(row => stableStringify(row ?? null)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function signaturePayload(payload) {
  const source = payload !== null && typeof payload === 'object' ? payload : {}
  const picked = {}
  for (const key of SIGNED_FIELDS) if (source[key] !== undefined) picked[key] = source[key]
  return picked
}

export function signManifest(payload, privateKey) {
  const key = privateKey instanceof crypto.KeyObject ? privateKey : crypto.createPrivateKey(privateKey)
  return crypto.sign(null, Buffer.from(stableStringify(signaturePayload(payload))), key).toString('base64')
}

export function verifyManifestSignature(payload, publicKeyBase64) {
  const signature = payload !== null && typeof payload === 'object' && typeof payload.signature === 'string'
    ? payload.signature
    : ''
  if (signature === '' || typeof publicKeyBase64 !== 'string' || publicKeyBase64 === '') return false
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKeyBase64, 'base64'), format: 'der', type: 'spki' })
    return crypto.verify(null, Buffer.from(stableStringify(signaturePayload(payload))), key, Buffer.from(signature, 'base64'))
  } catch {
    return false
  }
}

export function bustCdnCache(url, now = Date.now()) {
  try {
    const parsed = new URL(url)
    if (parsed.hostname.endsWith('.jsdelivr.net')) {
      parsed.searchParams.set('ofm', Math.floor(now / 60_000).toString())
      return parsed.href
    }
  } catch { /* malformed URL: let fetch report it */ }
  return url
}

const MAX_MANIFEST_BYTES = 256 * 1024
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_FILES = 80
const SHA_RE = /^[0-9a-f]{64}$/
const UPGRADE_LOCKS = Symbol.for('get-it-for-free.upgrade-locks')
const upgradeLocks = globalThis[UPGRADE_LOCKS] ??= new Set()

export function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?$/.exec(String(value ?? '').trim())
  if (match === null) return null
  const pre = match[4] === undefined ? null : match[4].split('.')
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre }
}

export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (left === null || right === null) return a === b ? 0 : a > b ? 1 : -1
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  if (left.pre === null && right.pre === null) return 0
  if (left.pre === null) return 1
  if (right.pre === null) return -1
  const width = Math.max(left.pre.length, right.pre.length)
  for (let i = 0; i < width; i += 1) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn && Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function parseManifest(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('manifest must be a JSON object')
  }
  const version = typeof payload.version === 'string' ? payload.version.trim() : ''
  if (parseVersion(version) === null) throw new Error(`manifest version "${version}" is not a valid semver`)
  const base = typeof payload.base === 'string' && payload.base !== '' ? payload.base : '../'
  if (/^[a-z][a-z0-9+.-]*:/i.test(base) || base.startsWith('//') || base.startsWith('/') || base.includes('\\')) {
    throw new Error(`manifest base "${base}" must be a path relative to the manifest`)
  }
  const rows = payload.files
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('manifest carries no file list')
  if (rows.length > MAX_FILES) throw new Error(`manifest lists ${rows.length} files, above the ${MAX_FILES} cap`)
  const files = []
  const seen = new Set()
  for (const row of rows) {
    const file = parseFileEntry(row)
    if (seen.has(file.path)) throw new Error(`manifest lists ${file.path} twice`)
    seen.add(file.path)
    files.push(file)
  }
  if (!seen.has('package.json')) throw new Error('manifest must include package.json')
  return {
    version,
    base,
    files,
    notes: typeof payload.notes === 'string' ? payload.notes.slice(0, 32 * 1024) : '',
    publishedAt: timestampOf(payload.publishedAt) ?? 0,
    ...typeof payload.minSupported === 'string' ? { minSupported: payload.minSupported } : {},
    ...typeof payload.signature === 'string' ? { signature: payload.signature } : {},
  }
}

function parseFileEntry(row) {
  const rel = typeof row?.path === 'string' ? row.path.trim() : ''
  const normalized = rel.replace(/\\/g, '/')
  if (normalized === '' || normalized.startsWith('/') || normalized.includes('../') || normalized.endsWith('..')
    || /[A-Za-z]:/.test(normalized) || normalized.split('/').includes('')) {
    throw new Error(`manifest file path "${rel}" is not a safe relative path`)
  }
  const sha256 = typeof row?.sha256 === 'string' ? row.sha256.toLowerCase() : ''
  if (!SHA_RE.test(sha256)) throw new Error(`manifest entry "${normalized}" has no valid sha256`)
  const size = row?.size
  if (!Number.isInteger(size) || size <= 0 || size > MAX_FILE_BYTES) {
    throw new Error(`manifest entry "${normalized}" has an out-of-range size`)
  }
  return { path: normalized, sha256, size }
}

function timestampOf(value) {
  if (typeof value !== 'string' || value === '') return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

export function fileUrlOf(manifestUrl, manifest, relativePath) {
  return new URL(manifest.base + relativePath.split('/').map(encodeURIComponent).join('/'), manifestUrl).href
}

export function parseUploadPackRefs(body) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
  const refs = new Map()
  let offset = 0
  let ended = false
  while (offset < bytes.length) {
    const header = bytes.subarray(offset, offset + 4).toString('latin1')
    if (!/^[0-9a-fA-F]{4}$/.test(header)) throw new Error('invalid ref advertisement packet')
    const length = Number.parseInt(header, 16)
    if (length <= 2) {
      offset += 4
      ended = offset === bytes.length && (length === 0 || length === 2)
      continue
    }
    ended = false
    if (length < 4 || offset + length > bytes.length) throw new Error('truncated ref advertisement packet')
    const payload = bytes.subarray(offset + 4, offset + length).toString('utf8').split('\0')[0]
    const match = /^([a-f0-9]{40}) ([^\s]+)\n?$/.exec(payload)
    if (match !== null) refs.set(match[2], match[1])
    offset += length
  }
  if (!ended) throw new Error('incomplete ref advertisement packet sequence')
  return refs
}

async function resolveViaApi(ref, fetchImpl, signal) {
  const response = await fetchImpl(`https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(ref)}`, {
    redirect: 'error', signal,
    headers: { accept: 'application/vnd.github.sha', 'user-agent': 'git/2.43.0' },
  })
  if (!response.ok) {
    const remaining = response.headers?.get('x-ratelimit-remaining')
    const limited = response.status === 429 || (response.status === 403 && remaining === '0')
    const diagnostics = ['x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after'].flatMap(name => {
      const value = response.headers?.get(name)
      return value !== null && /^\d{1,16}$/.test(value) ? [`${name}=${value}`] : []
    })
    throw new Error(`HTTP ${response.status}${limited ? '; GitHub API rate limit exceeded' : ''}${diagnostics.length ? '; ' + diagnostics.join('; ') : ''}`)
  }
  const text = (await response.text()).trim()
  if (text.length > MAX_MANIFEST_BYTES) throw new Error('snapshot resolution response too large')
  const sha = /^[a-f0-9]{40}$/.test(text) ? text : JSON.parse(text)?.sha
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('snapshot resolution did not return a full commit SHA')
  return sha
}

async function resolveViaRefAdvertisement(ref, fetchImpl, signal) {
  const response = await fetchImpl(`https://github.com/${REPO}/info/refs?service=git-upload-pack`, {
    redirect: 'error', signal,
    headers: { accept: 'application/x-git-upload-pack-advertisement', 'user-agent': 'git/2.43.0' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body = Buffer.from(await response.arrayBuffer())
  if (body.length > MAX_MANIFEST_BYTES * 8) throw new Error('ref advertisement too large')
  const refs = parseUploadPackRefs(body)
  for (const name of [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`, ...(ref === 'HEAD' ? ['HEAD'] : [])]) {
    if (refs.has(name)) return refs.get(name)
  }
  throw new Error(`no full commit SHA for ${ref} in ref advertisement`)
}

async function resolveViaCommitFeed(ref, fetchImpl, signal) {
  const response = await fetchImpl(`https://github.com/${REPO}/commits/${encodeURIComponent(ref)}.atom`, {
    redirect: 'error', signal,
    headers: { accept: 'application/atom+xml', 'user-agent': 'git/2.43.0' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body = await response.text()
  if (Buffer.byteLength(body) > MAX_MANIFEST_BYTES * 8) throw new Error('commit feed too large')
  const entry = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/.exec(body)
  const match = entry && /<id>\s*tag:github\.com,2008:Grit::Commit\/([a-f0-9]{40})\s*<\/id>/.exec(entry[1])
  if (!match) throw new Error('commit feed carried no full commit SHA')
  return match[1]
}

async function snapshotManifestSource(source, fetchImpl, signal, revisions, resolverTimeoutMs) {
  const url = new URL(source)
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return source
  const rawPrefix = `/${REPO}/`
  const cdnPrefix = `/gh/${REPO}@`
  const proxiedRawPrefix = `/https://raw.githubusercontent.com/${REPO}/`
  const prefix = url.hostname === 'raw.githubusercontent.com' ? rawPrefix
    : ['cdn.jsdelivr.net', 'gcore.jsdelivr.net'].includes(url.hostname) ? cdnPrefix
      : url.hostname === 'gh-proxy.com' ? proxiedRawPrefix : null
  if (prefix === null || !url.pathname.startsWith(prefix)) return source
  const match = /^([^/]+)\/feed\/manifest\.json$/.exec(url.pathname.slice(prefix.length))
  if (match === null) return source
  const ref = match[1]
  if (/^[a-f0-9]{40}$/.test(ref)) return source
  if (!/^[A-Za-z0-9._-]+$/.test(ref)) throw new Error('unsupported update source ref')
  let revision = revisions.get(ref)
  if (revision instanceof Error) throw revision
  if (revision === undefined) {
    const failures = []
    for (const [name, resolve] of [['api', resolveViaApi], ['refs', resolveViaRefAdvertisement], ['feed', resolveViaCommitFeed]]) {
      try {
        const timeout = AbortSignal.timeout(resolverTimeoutMs)
        const routeSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
        revision = await resolve(ref, fetchImpl, routeSignal)
        break
      } catch (error) {
        failures.push(`${name}: ${error?.message ?? error}`)
        if (signal?.aborted) break
      }
    }
    if (revision === undefined) {
      const error = new Error(`snapshot resolution failed for ${ref} (${failures.join('; ')})`)
      if (!signal?.aborted) revisions.set(ref, error)
      throw error
    }
    revisions.set(ref, revision)
  }
  url.pathname = `${prefix}${revision}/feed/manifest.json`
  return url.href
}

export async function downloadManifest(sources, { timeoutMs = 15000, fetchImpl = fetch, verifyKey = PINNED_MANIFEST_PUBLIC_KEY } = {}) {
  const failures = []
  const revisions = new Map()
  for (const source of sources) {
    try {
      const signal = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
      const snapshot = await snapshotManifestSource(source, fetchImpl, signal, revisions, Math.max(1, Math.min(3000, Math.floor(timeoutMs / 4))))
      const response = await fetchImpl(bustCdnCache(snapshot), {
        redirect: 'error',
        headers: { accept: 'application/json' },
        signal,
      })
      if (!response.ok) { failures.push(`${source} -> HTTP ${response.status}`); continue }
      const text = await response.text()
      if (text.length > MAX_MANIFEST_BYTES) { failures.push(`${source} -> manifest too large`); continue }
      const manifest = parseManifest(JSON.parse(text))
      if (!verifyManifestSignature(manifest, verifyKey)) {
        failures.push(`${source} -> manifest signature missing or not made with the release key`)
        continue
      }
      return { manifest, source: snapshot, signed: true }
    } catch (error) {
      failures.push(`${source} -> ${error?.message ?? error}`)
    }
  }
  throw new Error(`no manifest source answered (${failures.join('; ')})`)
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

const STAGE_ATTEMPTS = 3
const STAGE_BACKOFF_MS = 700

function isTransientDownloadError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return true
  return /fetch failed|network|ECONN|ETIMEDOUT|EAI_AGAIN|terminated|socket/i.test(String(error?.message ?? error))
}

function stagedFileSources(manifestUrl, manifest, relativePath) {
  const file = fileUrlOf(manifestUrl, manifest, relativePath)
  const url = new URL(file)
  const prefix = `/gh/${REPO}@`
  if (url.protocol !== 'https:' || url.hostname !== 'cdn.jsdelivr.net' || url.port
    || url.username || url.password || !url.pathname.startsWith(prefix)
    || !/^[a-f0-9]{40}\//.test(url.pathname.slice(prefix.length))) return [file]
  url.hostname = 'gcore.jsdelivr.net'
  return [file, url.href]
}

export async function stageRelease({ manifest, manifestUrl, stageDir, fetchImpl = fetch, concurrency = 4, onProgress = () => {}, timeoutMs = 30000 }) {
  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })
  let done = 0
  let bytes = 0
  let cursor = 0
  const failures = []
  const workers = Array.from({ length: Math.min(concurrency, manifest.files.length) }, async () => {
    while (cursor < manifest.files.length) {
      const file = manifest.files[cursor++]
      const target = path.join(stageDir, ...file.path.split('/'))
      const sources = stagedFileSources(manifestUrl, manifest, file.path)
      let lastError
      for (let attempt = 1; attempt <= STAGE_ATTEMPTS; attempt += 1) {
        try {
          const signal = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
          let body
          for (let mirror = 0; mirror < sources.length; mirror++) {
            try {
              const response = await fetchImpl(bustCdnCache(sources[mirror]), { redirect: 'error', signal })
              if (!response.ok) throw new Error(`HTTP ${response.status}`)
              body = Buffer.from(await response.arrayBuffer())
              break
            } catch (error) {
              const status = /^HTTP (\d{3})$/.exec(String(error?.message ?? ''))?.[1]
              const canFallback = status ? /^(3\d\d|404|429|5\d\d)$/.test(status) : isTransientDownloadError(error)
              if (!canFallback || mirror === sources.length - 1 || signal?.aborted) throw error
            }
          }
          if (body.length !== file.size) throw new Error(`size ${body.length} != manifest ${file.size}`)
          const digest = crypto.createHash('sha256').update(body).digest('hex')
          if (digest !== file.sha256) throw new Error('sha256 mismatch')
          fs.mkdirSync(path.dirname(target), { recursive: true })
          fs.writeFileSync(target, body)
          done += 1
          bytes += body.length
          onProgress({ done, total: manifest.files.length, file: file.path })
          lastError = null
          break
        } catch (error) {
          lastError = error
          const httpStatus = /^HTTP (\d{3})$/.exec(String(error?.message ?? ''))?.[1]
          const retryable = httpStatus ? httpStatus === '429' || httpStatus.startsWith('5') : isTransientDownloadError(error)
          if (attempt >= STAGE_ATTEMPTS || !retryable) break
          await new Promise(resolve => setTimeout(resolve, STAGE_BACKOFF_MS * attempt))
        }
      }
      if (lastError) failures.push(`${file.path}: ${lastError?.message ?? lastError}`)
    }
  })
  await Promise.all(workers)
  if (failures.length > 0) {
    fs.rmSync(stageDir, { recursive: true, force: true })
    throw new Error(`staging failed: ${failures.join('; ')}`)
  }
  return { bytes, files: done }
}

export function verifyStaged(stageDir, manifest) {
  for (const file of manifest.files) {
    const target = path.join(stageDir, ...file.path.split('/'))
    let stat
    try { stat = fs.statSync(target) } catch { throw new Error(`staged file missing: ${file.path}`) }
    if (stat.size !== file.size) throw new Error(`staged size drift for ${file.path}`)
    if (sha256File(target) !== file.sha256) throw new Error(`staged hash drift for ${file.path}`)
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(stageDir, 'package.json'), 'utf8'))
  if (pkg.version !== manifest.version) throw new Error(`staged package.json says ${pkg.version}, manifest says ${manifest.version}`)
}

const REPOSITORY_SCAFFOLDING = ['feed', 'scripts', 'docs', 'promo', 'node_modules', 'catalog', 'worker', 'vendor', 'packages', 'tsconfig.json']
const VENDOR_RUNTIME_FILES = [
  'vendor/channel-pack/pack.js',
  'vendor/channel-pack/qoder-auth-wasm.wasm',
  'vendor/channel-pack/NOTICE.md',
  'vendor/channel-pack/LICENSE',
]

export function listPackageFiles(dir) {
  const out = []
  const visit = (current, rel) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name.endsWith('.ofm-new') || entry.name.endsWith('.ofm-old')) continue
      if (rel === '' && (entry.name.startsWith('.') || REPOSITORY_SCAFFOLDING.includes(entry.name))) continue
      const child = path.join(current, entry.name)
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) visit(child, childRel)
      else if (entry.isFile()) out.push(childRel)
    }
  }
  if (fs.existsSync(dir)) visit(dir, '')
  for (const rel of VENDOR_RUNTIME_FILES) {
    const target = path.join(dir, ...rel.split('/'))
    if (fs.existsSync(target) && fs.lstatSync(target).isFile()) out.push(rel)
  }
  return out
}

export function backupPackage(pkgDir, backupDir) {
  const snapshot = packageSnapshot(pkgDir)
  const pending = `${backupDir}.pending-${crypto.randomUUID()}`
  const previous = `${backupDir}.previous-${crypto.randomUUID()}`
  let movedPrevious = false
  try {
    fs.mkdirSync(pending, { recursive: true })
    for (const file of snapshot.files) {
      const target = path.join(pending, ...file.path.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(path.join(pkgDir, ...file.path.split('/')), target)
    }
    verifySnapshot(pending, snapshot)
    verifySnapshot(pkgDir, snapshot)
    fs.writeFileSync(path.join(pending, '.ofm-backup.json'), JSON.stringify(snapshot))
    if (fs.existsSync(backupDir)) {
      fs.renameSync(backupDir, previous)
      movedPrevious = true
    }
    try {
      fs.renameSync(pending, backupDir)
    } catch (error) {
      if (movedPrevious) fs.renameSync(previous, backupDir)
      throw error
    }
    if (movedPrevious) {
      try { fs.rmSync(previous, { recursive: true, force: true }) } catch { /* retain it */ }
    }
    return snapshot.files.length
  } finally {
    try { fs.rmSync(pending, { recursive: true, force: true }) } catch { /* retain it */ }
  }
}

function packageSnapshot(dir) {
  const files = listPackageFiles(dir).sort().map(rel => {
    const file = path.join(dir, ...rel.split('/'))
    return { path: rel, size: fs.statSync(file).size, sha256: sha256File(file) }
  })
  if (!files.some(file => file.path === 'package.json') || !files.some(file => file.path === 'index.js')) {
    throw new Error(`no complete rollback copy in ${dir} — package.json and index.js are required`)
  }
  return { files }
}

function verifySnapshot(dir, snapshot) {
  const paths = listPackageFiles(dir).sort()
  if (paths.join('\n') !== snapshot.files.map(file => file.path).sort().join('\n')) {
    throw new Error('rollback file set mismatch')
  }
  for (const file of snapshot.files) {
    const target = path.join(dir, ...file.path.split('/'))
    if (fs.statSync(target).size !== file.size || sha256File(target) !== file.sha256) {
      throw new Error(`rollback hash drift for ${file.path}`)
    }
  }
}

function backupSnapshot(backupDir) {
  if (listPackageFiles(backupDir).length === 0) {
    throw new Error(`no rollback copy in ${backupDir} — leaving the installed package untouched`)
  }
  const metadata = path.join(backupDir, '.ofm-backup.json')
  if (!fs.existsSync(metadata)) return packageSnapshot(backupDir)
  const snapshot = JSON.parse(fs.readFileSync(metadata, 'utf8'))
  if (!Array.isArray(snapshot?.files) || snapshot.files.length === 0
    || snapshot.files.some(file => file === null || typeof file !== 'object')
    || !snapshot.files.some(file => file.path === 'package.json')
    || !snapshot.files.some(file => file.path === 'index.js')
    || snapshot.files.some(file => typeof file.path !== 'string' || file.path.startsWith('/')
      || file.path.includes('\\') || file.path.split('/').some(part => part === '' || part === '.' || part === '..')
      || /:/.test(file.path) || !SHA_RE.test(file.sha256) || !Number.isInteger(file.size) || file.size < 0)
    || new Set(snapshot.files.map(file => file.path)).size !== snapshot.files.length) {
    throw new Error('invalid rollback receipt')
  }
  const runtimeSnapshot = { files: snapshot.files.filter(file => file.path.split('/')[0] !== 'packages') }
  verifySnapshot(backupDir, runtimeSnapshot)
  return runtimeSnapshot
}

export function restoreBackup(backupDir, pkgDir) {
  const snapshot = backupSnapshot(backupDir)
  const backup = snapshot.files.map(file => file.path)
  const failures = []
  for (const rel of backup) {
    try {
      copyIntoPackage(path.join(backupDir, ...rel.split('/')), path.join(pkgDir, ...rel.split('/')))
    } catch (error) { failures.push(`${rel} (${error?.message ?? error})`) }
  }
  try {
    for (const rel of listPackageFiles(pkgDir)) {
      if (backup.includes(rel)) continue
      try { fs.rmSync(path.join(pkgDir, ...rel.split('/')), { force: true }) }
      catch (error) { failures.push(`${rel} (${error?.message ?? error})`) }
    }
    verifySnapshot(pkgDir, snapshot)
  } catch (error) { failures.push(String(error?.message ?? error)) }
  if (failures.length > 0) throw new Error(`rollback incomplete: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? ` +${failures.length - 3} more` : ''}`)
}

function copyIntoPackage(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  try {
    fs.copyFileSync(source, target)
  } catch (error) {
    if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error
    const stat = fs.statSync(target, { throwIfNoEntry: false })
    if (!stat?.isFile()) throw error
    try { fs.chmodSync(target, stat.mode | 0o200) } catch { throw error }
    try {
      fs.copyFileSync(source, target)
    } catch (retryError) {
      try { fs.chmodSync(target, stat.mode) } catch (modeError) {
        throw new Error(`${retryError?.message ?? retryError}; restoring file permissions failed (${modeError?.message ?? modeError})`, { cause: retryError })
      }
      throw retryError
    }
    fs.chmodSync(target, stat.mode)
  }
}

async function renameWithRetry(from, to) {
  let delay = 60
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      if (attempt >= 4 || !['EPERM', 'EACCES', 'ENOENT'].includes(error?.code)) throw error
      await new Promise(resolve => setTimeout(resolve, delay))
      delay *= 4
    }
  }
}

export async function installStaged(stageDir, pkgDir, files) {
  for (const rel of files) {
    const parts = rel.split('/')
    const source = path.join(stageDir, ...parts)
    const target = path.join(pkgDir, ...parts)
    const pending = `${target}.ofm-new`
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(source, pending)
    await renameWithRetry(pending, target)
  }
  for (const rel of listPackageFiles(pkgDir)) {
    if (files.includes(rel)) continue
    fs.rmSync(path.join(pkgDir, ...rel.split('/')), { force: true })
  }
}

export function verifyInstalled(pkgDir, manifest) {
  for (const file of manifest.files) {
    const target = path.join(pkgDir, ...file.path.split('/'))
    if (!fs.existsSync(target)) throw new Error(`installed file missing: ${file.path}`)
    if (sha256File(target) !== file.sha256) throw new Error(`installed hash drift for ${file.path}`)
  }
}

export class PluginUpdater {
  constructor({ pkgDir, dataDir, settings, log = () => {}, fetchImpl = fetch, defaultSources = DEFAULT_MANIFEST_SOURCES, manifestPublicKey = PINNED_MANIFEST_PUBLIC_KEY, runningVersion }) {
    this.deps = { pkgDir, dataDir, settings, log, fetchImpl, defaultSources, manifestPublicKey, runningVersion }
    this.latest = undefined
    this.checkedAt = 0
    this.error = ''
    this.applying = false
    this.history = this.loadHistory()
  }
  get stageDir() { return path.join(this.deps.dataDir, 'upgrade-stage') }
  get backupDir() { return path.join(this.deps.dataDir, 'rollback') }
  get stateFile() { return path.join(this.deps.dataDir, 'upgrade-state.json') }
  loadUpgradeState() {
    try {
      const state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))
      if (state === null || !['installing', 'activating', 'recovery-required', 'rolled-back', 'complete'].includes(state.phase)) {
        throw new Error('invalid transaction phase')
      }
      return state
    }
    catch (error) {
      if (error?.code === 'ENOENT') return undefined
      return { phase: 'recovery-required', error: `could not read upgrade state (${error?.message ?? error})` }
    }
  }
  saveUpgradeState(state) {
    fs.mkdirSync(this.deps.dataDir, { recursive: true })
    const pending = `${this.stateFile}.tmp`
    fs.writeFileSync(pending, JSON.stringify(state), { mode: 0o600 })
    fs.renameSync(pending, this.stateFile)
  }
  reconcileRecovery() {
    const state = this.loadUpgradeState()
    if (upgradeLocks.has(this.deps.pkgDir) || !['installing', 'activating', 'recovery-required'].includes(state?.phase)) return
    try {
      verifySnapshot(this.deps.pkgDir, backupSnapshot(this.backupDir))
      if ((this.deps.runningVersion ?? this.currentVersion()) !== state.from) return
      this.saveUpgradeState({ ...state, phase: 'rolled-back', error: '', diskRestored: true, runtimeRestored: true })
    } catch { /* keep the blocker until both the bytes and runtime match */ }
  }
  currentVersion() {
    try {
      return String(JSON.parse(fs.readFileSync(path.join(this.deps.pkgDir, 'package.json'), 'utf8')).version ?? '')
    } catch {
      return ''
    }
  }
  loadHistory() {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.deps.dataDir, 'updates.json'), 'utf8'))
      return Array.isArray(parsed?.applied) ? parsed.applied : []
    } catch {
      return []
    }
  }
  recordHistory(entry) {
    this.history = [...this.loadHistory(), entry].slice(-20)
    try {
      fs.mkdirSync(this.deps.dataDir, { recursive: true })
      fs.writeFileSync(path.join(this.deps.dataDir, 'updates.json'), JSON.stringify({ applied: this.history }, undefined, 2))
    } catch (error) {
      this.deps.log?.(`get-it-for-free: could not write update history (${error?.message ?? error})`)
    }
  }
  status() {
    const installedVersion = this.currentVersion()
    const current = this.deps.runningVersion ?? installedVersion
    const state = this.loadUpgradeState()
    const active = upgradeLocks.has(this.deps.pkgDir)
    const unfinished = ['installing', 'activating'].includes(state?.phase)
    const recoveryRequired = state?.phase === 'recovery-required' || (unfinished && !active)
    const available = this.latest !== undefined && compareVersions(this.latest.version, current) > 0
    this.history = this.loadHistory()
    return {
      current,
      runningVersion: current,
      installedVersion,
      versionMismatch: current !== installedVersion,
      recoveryRequired,
      phase: state?.phase ?? 'idle',
      latest: this.latest?.version ?? '',
      available,
      notes: this.latest?.notes ?? '',
      publishedAt: this.latest?.publishedAt ?? 0,
      checkedAt: this.checkedAt,
      applying: active,
      error: state?.error || this.error,
      recoveryBackup: recoveryRequired ? this.backupDir : undefined,
      lastApplied: this.history[this.history.length - 1] ?? undefined,
    }
  }
  sources() {
    return this.deps.defaultSources
  }
  async check() {
    try {
      this.reconcileRecovery()
      const { manifest, source } = await downloadManifest(this.sources(), { fetchImpl: this.deps.fetchImpl, verifyKey: this.deps.manifestPublicKey })
      const current = this.deps.runningVersion ?? this.currentVersion()
      if (manifest.minSupported !== undefined && current !== '' && compareVersions(current, manifest.minSupported) < 0) {
        throw new Error(`update path requires at least ${manifest.minSupported}; ${current} is installed`)
      }
      this.latest = manifest
      this.manifestUrl = source
      this.checkedAt = Date.now()
      this.error = ''
      this.deps.log?.(`get-it-for-free: update check via ${source} -> ${manifest.version} (installed ${current})`)
      return { available: compareVersions(manifest.version, current) > 0, current, latest: manifest.version }
    } catch (error) {
      this.error = String(error?.message ?? error)
      throw error
    }
  }
  async apply({ version, onProgress = () => {}, activate } = {}) {
    if (upgradeLocks.has(this.deps.pkgDir)) throw new Error('an upgrade is already running')
    this.reconcileRecovery()
    const priorState = this.loadUpgradeState()
    if (['installing', 'activating', 'recovery-required'].includes(priorState?.phase)) {
      throw new Error(`previous upgrade requires recovery; restore the verified backup in ${this.backupDir} and restart before upgrading again`)
    }
    this.applying = true
    upgradeLocks.add(this.deps.pkgDir)
    const previous = this.currentVersion()
    let targetVersion = version ?? this.latest?.version ?? ''
    let state
    let installed = false
    let activated = false
    try {
      await this.check()
      const manifest = this.latest
      if (manifest === undefined) throw new Error('no manifest available')
      targetVersion = manifest.version
      if (version !== undefined && manifest.version !== version) throw new Error(`manifest offers ${manifest.version}, not ${version}`)
      if (compareVersions(manifest.version, previous) < 0) throw new Error(`installed ${previous} is newer than ${manifest.version}`)
      onProgress({ phase: 'download' })
      if (manifest.signature === undefined || !verifyManifestSignature(manifest, this.deps.manifestPublicKey)) {
        throw new Error('the manifest is not signed with the pinned release key')
      }
      const staged = await stageRelease({
        manifest, manifestUrl: this.manifestUrl ?? this.sources()[0], stageDir: this.stageDir,
        fetchImpl: this.deps.fetchImpl, onProgress,
      })
      verifyStaged(this.stageDir, manifest)
      onProgress({ phase: 'install' })
      const backedUp = backupPackage(this.deps.pkgDir, this.backupDir)
      state = { from: previous, to: manifest.version, at: Date.now(), phase: 'installing' }
      this.saveUpgradeState(state)
      const result = { version: manifest.version, previous, files: manifest.files.length, bytes: staged.bytes }
      try {
        installed = true
        await installStaged(this.stageDir, this.deps.pkgDir, manifest.files.map(file => file.path))
        verifyInstalled(this.deps.pkgDir, manifest)
        if (activate !== undefined) {
          state = { ...state, phase: 'activating' }
          this.saveUpgradeState(state)
          onProgress({ phase: 'reload' })
          const activation = await activate(result)
          if (activation?.ok !== true) {
            throw Object.assign(new Error(activation?.error ?? 'hot reload did not confirm activation'), { runtimeRestored: activation?.restored === true })
          }
          if (activation.version !== manifest.version) {
            throw new Error(`activation version mismatch: expected ${manifest.version}, got ${String(activation.version ?? '(missing)')}`)
          }
          activated = true
        }
      } catch (error) {
        let restoreError = null
        try { restoreBackup(this.backupDir, this.deps.pkgDir) } catch (rollbackError) { restoreError = rollbackError }
        state = {
          ...state,
          phase: restoreError !== null || (state.phase === 'activating' && error.runtimeRestored !== true) ? 'recovery-required' : 'rolled-back',
          diskRestored: restoreError === null,
          runtimeRestored: state.phase !== 'activating' || error.runtimeRestored === true,
        }
        if (restoreError !== null) {
          throw new Error(`upgrade failed (${error?.message ?? error}); rollback also failed (${restoreError?.message ?? restoreError})`)
        }
        throw new Error(`upgrade failed, previous files restored (${error?.message ?? error})`)
      }
      this.saveUpgradeState({ ...state, phase: 'complete', activated })
      try { fs.rmSync(this.stageDir, { recursive: true, force: true }) } catch (error) { this.deps.log?.(`get-it-for-free: staging cleanup failed (${error?.message ?? error})`) }
      const record = { from: previous, to: manifest.version, at: Date.now(), ok: true, files: manifest.files.length, bytes: staged.bytes, backedUp, activated }
      this.recordHistory(record)
      this.checkedAt = Date.now()
      this.deps.log?.(`get-it-for-free: upgraded ${previous} -> ${manifest.version} (${manifest.files.length} files)`)
      return result
    } catch (error) {
      this.error = String(error?.message ?? error)
      if (state !== undefined && installed) {
        try {
          this.saveUpgradeState({ ...state, phase: activated ? 'complete' : state.phase, error: this.error, activated })
        } catch (stateError) {
          this.error += `; could not persist upgrade outcome (${stateError?.message ?? stateError})`
        }
      }
      const record = { from: previous, to: targetVersion, at: Date.now(), ok: false, error: this.error }
      this.recordHistory(record)
      throw new Error(this.error)
    } finally {
      this.applying = false
      upgradeLocks.delete(this.deps.pkgDir)
    }
  }
}