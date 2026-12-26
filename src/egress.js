import fs from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { spawn } from 'node:child_process'
import { Agent as UndiciAgent } from 'undici'

const RELAY_HOST = '127.0.0.1'
const TARGET_HEADER = 'x-ofm-egress-target'
const KEY_HEADER = 'x-ofm-egress-key'
const DIAL_TIMEOUT_MS = 10_000
const READY_TIMEOUT_MS = 15_000
const CLIENT_SCHEMES = new Set(['http:', 'https:', 'socks5:', 'socks5h:'])
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection'])

let activeRelay = null

export function egressActive() {
  return activeRelay !== null
}

export function getActiveEgressOutlet() {
  return activeRelay?.outlet ?? null
}

export async function egressFetch(url, init, send = fetch) {
  const relay = activeRelay
  if (relay === null) return send(url, init)
  const request = url instanceof Request ? new Request(url, init) : null
  const target = new URL(request ? request.url : String(url))
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`the egress relay only carries http(s) targets, got "${target.protocol}"`)
  }
  const headers = new Headers(request?.headers ?? init?.headers ?? {})
  headers.set(TARGET_HEADER, target.href)
  headers.set(KEY_HEADER, relay.key)
  const outgoing = request ? {
    ...init, method: request.method, body: request.body, signal: request.signal,
    redirect: request.redirect, ...(request.body ? { duplex: 'half' } : {}),
  } : init
  return send(`http://${RELAY_HOST}:${relay.port}${target.pathname}${target.search}`, { ...outgoing, headers })
}

export async function startEgressRelay({ config, dataDir, log = () => {}, onDead }) {
  const cfg = { mode: 'subscription', url: '', mihomoPath: '', ...config() }
  const mode = cfg.mode === 'client' ? 'client' : 'subscription'
  const url = String(cfg.url ?? '').trim()
  if (url === '') throw new Error('the egress outlet is enabled but empty — paste a proxy address or a subscription link')
  const key = randomBytes(16).toString('hex')
  let child = null
  let managed = null
  let outlet
  if (mode === 'client') {
    const parsed = new URL(url)
    if (!CLIENT_SCHEMES.has(parsed.protocol)) {
      throw new Error(`unsupported proxy scheme "${parsed.protocol}" — use http, https, socks5 or socks5h`)
    }
    outlet = { kind: 'url', url: parsed }
  } else {
    const binary = findMihomoBinary(cfg.mihomoPath)
    const dir = path.join(dataDir, 'egress')
    fs.mkdirSync(dir, { recursive: true })
    const mixedPort = await freePort()
    const apiPort = await freePort()
    const secret = randomBytes(16).toString('hex')
    const outletAuth = `ofm:${randomBytes(12).toString('hex')}`
    const configPath = path.join(dir, 'mihomo.yaml')
    fs.writeFileSync(configPath, renderMihomoConfig({
      subscription: url,
      mixedPort,
      apiPort,
      secret,
      auth: outletAuth,
      logFile: path.join(dir, 'mihomo.log'),
    }), { mode: 0o600 })
    child = spawn(binary, ['-d', dir, '-f', configPath], { windowsHide: true, stdio: 'ignore' })
    let spawnError = null
    let exited = null
    child.on('error', error => { spawnError = error })
    child.on('exit', (code, signal) => { if (exited === null && spawnError === null) exited = `mihomo exited (${signal ?? code})` })
    try {
      await waitForPort(RELAY_HOST, mixedPort, READY_TIMEOUT_MS, () => {
        if (spawnError !== null) throw new Error(`mihomo could not start (${spawnError.message})`)
        if (exited !== null) throw new Error(`${exited} — see ${path.join(dir, 'mihomo.log')}`)
      })
    } catch (error) {
      await killChild(child)
      throw error
    }
    log(`managed mihomo on ${RELAY_HOST}:${mixedPort} (controller ${RELAY_HOST}:${apiPort})`)
    outlet = { kind: 'url', url: new URL(`http://${outletAuth}@${RELAY_HOST}:${mixedPort}`) }
    managed = { mixedPort, apiPort, secret, dir }
  }
  const sockets = new Set()
  const server = http.createServer(relayRequest)
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, RELAY_HOST, () => { server.removeListener('error', reject); resolve() })
    })
  } catch (error) {
    await killChild(child)
    throw error
  }
  const port = server.address().port
  const handle = {
    port,
    key,
    mode,
    url,
    outlet,
    managed,
    child,
    log,
    dead: '',
    close: async () => {
      if (activeRelay === handle) activeRelay = null
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
      await killChild(child)
    },
  }
  if (child !== null) {
    child.on('exit', () => {
      handle.dead = 'the managed mihomo process exited'
      log(`${handle.dead}; a restart has been scheduled`)
      try { onDead?.() } catch { /* a diagnostics callback cannot resurrect or worsen the relay */ }
    })
  }
  activeRelay = handle
  return handle
}

function relayRequest(req, res) {
  const key = String(req.headers[KEY_HEADER] ?? '')
  delete req.headers[KEY_HEADER]
  if (!sameSecret(key, activeRelay?.key ?? '')) {
    activeRelay?.log?.('relay: refused a caller without this start’s key')
    sendLocal(res, 403, 'the egress relay answers its own plugin only')
    return
  }
  const targetHeader = req.headers[TARGET_HEADER]
  delete req.headers[TARGET_HEADER]
  let upstream
  try {
    upstream = new URL(String(targetHeader ?? ''))
  } catch {
    sendLocal(res, 400, `the egress relay needs a full ${TARGET_HEADER} target URL`)
    return
  }
  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    sendLocal(res, 400, `the egress relay carries http(s) targets only, got "${upstream.protocol}"`)
    return
  }
  const outlet = activeRelayOutlet()
  activeRelay?.log?.(`relay: ${req.method} → ${upstream.protocol}//${upstream.host} (outlet ${outlet === null ? 'none' : 'ok'})`)
  if (outlet === null) {
    sendLocal(res, 502, 'the egress relay is not running')
    return
  }
  void (async () => {
    const socket = await openTunnel(upstream, outlet)
    const agent = new http.Agent({ keepAlive: false })
    agent.createConnection = () => socket
    const headers = { ...req.headers, host: upstream.host }
    delete headers['transfer-encoding']
    const outgoing = http.request({
      method: req.method,
      path: `${upstream.pathname}${upstream.search}`,
      headers,
      agent,
    })
    outgoing.on('response', upstreamRes => {
      const responseHeaders = {}
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (!HOP_BY_HOP.has(name)) responseHeaders[name] = value
      }
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
      activeRelay?.log?.(`relay: response ${upstreamRes.statusCode} for ${upstream.host} started`)
      upstreamRes.on('error', error => {
        activeRelay?.log?.(`egress relay: upstream body for ${upstream.host} failed: ${error?.message ?? error}`)
        res.destroy()
      })
      upstreamRes.pipe(res)
    })
    outgoing.on('error', error => {
      activeRelay?.log?.(`egress relay: tunnel to ${upstream.host} failed: ${error?.message ?? error}`)
      failOnce(res, error)
    })
    res.on('close', () => {
      outgoing.destroy()
      socket.destroy()
      if (!res.writableFinished) {
        activeRelay?.log?.(`relay: response for ${upstream.host} closed before finish (writableEnded=${res.writableEnded})`)
        try { res.destroy() } catch { /* already gone */ }
      }
    })
    req.on('error', () => { outgoing.destroy() })
    req.pipe(outgoing)
  })().catch(error => {
    activeRelay?.log?.(`egress relay: ${upstream.host} failed: ${error?.message ?? error}`)
    failOnce(res, error)
  })
}

function activeRelayOutlet() {
  return activeRelay?.outlet ?? null
}

function sendLocal(res, status, message) {
  if (res.headersSent) { activeRelay?.log?.(`relay: sendLocal(${status}) after headers, destroying`); res.destroy(); return }
  const body = JSON.stringify({ error: message })
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function failOnce(res, error) {
  if (res.headersSent) { res.destroy(); return }
  sendLocal(res, 502, `egress tunnel failed: ${error?.message ?? error}`)
}

export async function openTunnel(upstream, outlet, { forceRemoteDns = false } = {}) {
  const isTls = upstream.protocol === 'https:'
  const host = upstream.hostname
  const port = Number(upstream.port) || (isTls ? 443 : 80)
  let socket
  if (outlet.kind === 'url') {
    const proxy = outlet.url
    if (proxy.protocol === 'http:' || proxy.protocol === 'https:') socket = await httpConnect(proxy, host, port)
    else if (proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:') socket = await socks5Connect(proxy, host, port, forceRemoteDns || proxy.protocol === 'socks5h:')
    else throw new Error(`unsupported proxy scheme "${proxy.protocol}"`)
  } else {
    socket = await netConnect(host, port)
  }
  if (!isTls) return socket
  return await withTimeout(new Promise((resolve, reject) => {
    const secured = tls.connect({
      socket,
      servername: net.isIP(host) === 0 ? host : undefined,
      ALPNProtocols: ['http/1.1'],
    })
    secured.once('secureConnect', () => resolve(secured))
    secured.once('error', error => { secured.destroy(); reject(error) })
  }), DIAL_TIMEOUT_MS, 'target TLS handshake', socket)
}

function netConnect(host, port) {
  return withTimeout(new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    socket.once('connect', () => resolve(socket))
    socket.once('error', reject)
  }), DIAL_TIMEOUT_MS, 'tcp connect')
}

async function httpConnect(proxy, targetHost, targetPort) {
  let socket = await netConnect(proxy.hostname, Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80))
  try {
    if (proxy.protocol === 'https:') {
      socket = await withTimeout(new Promise((resolve, reject) => {
        const secured = tls.connect({ socket, servername: net.isIP(proxy.hostname) === 0 ? proxy.hostname : undefined })
        secured.once('secureConnect', () => resolve(secured))
        secured.once('error', error => { secured.destroy(); reject(error) })
      }), DIAL_TIMEOUT_MS, 'proxy TLS handshake', socket)
    }
    const auth = proxy.username === '' ? '' : `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n`
    socket.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${auth}\r\n`)
    const { rest } = await readUntil(socket, DIAL_TIMEOUT_MS, 'CONNECT response', buffer => {
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return null
      const head = buffer.subarray(0, end).toString('latin1')
      const match = /^HTTP\/1\.[01] (\d{3})/.exec(head)
      if (match === null) throw new Error(`the proxy answered "${head.split('\r\n')[0] ?? ''}" to CONNECT`)
      if (Number(match[1]) < 200 || Number(match[1]) >= 300) throw new Error(`the proxy refused CONNECT with ${match[1]}`)
      return end + 4
    })
    if (rest.length > 0) socket.unshift(rest)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

async function socks5Connect(proxy, targetHost, targetPort, resolveAtProxy) {
  const socket = await netConnect(proxy.hostname, Number(proxy.port) || 1080)
  try {
    const withAuth = proxy.username !== ''
    socket.write(Buffer.from(withAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]))
    const greeting = await readUntil(socket, DIAL_TIMEOUT_MS, 'socks5 greeting', buffer => (buffer.length < 2 ? null : 2 + buffer[1]))
    if (greeting.rest.length > 0) socket.unshift(greeting.rest)
    if (greeting.head[0] !== 0x05) throw new Error(`the socks5 proxy answered version ${greeting.head[0] ?? 'nothing'}`)
    const selected = greeting.head[1]
    if (selected === 0x02) {
      if (!withAuth) throw new Error('the socks5 proxy demands credentials this outlet does not have')
      const user = Buffer.from(decodeURIComponent(proxy.username), 'utf8')
      const pass = Buffer.from(decodeURIComponent(proxy.password), 'utf8')
      socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]))
      const auth = await readUntil(socket, DIAL_TIMEOUT_MS, 'socks5 auth', buffer => (buffer.length >= 2 ? 2 : null))
      if (auth.rest.length > 0) socket.unshift(auth.rest)
      if (auth.head[0] !== 0x01 || auth.head[1] !== 0x00) throw new Error('the socks5 proxy rejected the credentials')
    } else if (selected !== 0x00) {
      throw new Error(`the socks5 proxy selected method ${selected}, expected 0 (none) or 2 (user/pass)`)
    }
    let address
    if (resolveAtProxy) {
      address = { type: 0x03, bytes: Buffer.concat([Buffer.from([Buffer.byteLength(targetHost)]), Buffer.from(targetHost, 'utf8')]) }
    } else {
      address = encodeAddress(await lookup(targetHost))
    }
    const request = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, address.type]),
      address.bytes,
      Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
    ])
    socket.write(request)
    const reply = await readUntil(socket, DIAL_TIMEOUT_MS, 'socks5 connect reply', buffer => {
      if (buffer.length < 4) return null
      if (buffer[0] !== 0x05) throw new Error(`the socks5 reply started with ${buffer[0]}`)
      if (buffer[1] !== 0x00) throw new Error(`the socks5 proxy refused the connection (code ${buffer[1]})`)
      const atyp = buffer[3]
      if (atyp === 0x01) return buffer.length >= 10 ? 10 : null
      if (atyp === 0x04) return buffer.length >= 22 ? 22 : null
      if (atyp === 0x03) {
        if (buffer.length < 5) return null
        const full = 4 + 1 + buffer[4] + 2
        return buffer.length >= full ? full : null
      }
      throw new Error(`the socks5 reply used unknown address type ${atyp}`)
    })
    if (reply.rest.length > 0) socket.unshift(reply.rest)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

function encodeAddress(resolved) {
  if (resolved.family !== 6) {
    return { type: 0x01, bytes: Buffer.from(resolved.address.split('.').map(part => Number(part) & 0xff)) }
  }
  const [head, tail, ...extra] = resolved.address.split('::')
  if (extra.length > 0) throw new Error(`unexpected IPv6 literal "${resolved.address}"`)
  const headGroups = head === '' ? [] : head.split(':')
  const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':')
  const groups = tail === undefined
    ? headGroups
    : [...headGroups, ...Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups]
  const bytes = Buffer.alloc(16)
  groups.forEach((group, index) => {
    const value = Number.parseInt(group, 16)
    bytes[index * 2] = (value >> 8) & 0xff
    bytes[index * 2 + 1] = value & 0xff
  })
  return { type: 0x04, bytes }
}

function readUntil(socket, timeoutMs, what, matcher) {
  return withTimeout(new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const onData = chunk => {
      chunks.push(chunk)
      size += chunk.length
      const buffer = Buffer.concat(chunks, size)
      let mark
      try {
        mark = matcher(buffer)
      } catch (error) {
        cleanup()
        reject(error)
        return
      }
      if (mark === null) {
        if (size > 16 * 1024) {
          cleanup()
          reject(new Error(`the proxy sent more than 16KB without finishing the ${what}`))
        }
        return
      }
      cleanup()
      resolve({ head: buffer.subarray(0, mark), rest: buffer.subarray(mark) })
    }
    const onError = error => { cleanup(); reject(error) }
    const onClose = () => { cleanup(); reject(new Error(`the proxy closed during the ${what}`)) }
    const cleanup = () => {
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onClose)
    }
    socket.on('data', onData)
    socket.on('error', onError)
    socket.on('close', onClose)
    socket.resume()
  }), timeoutMs, what, socket)
}

function withTimeout(promise, ms, what, socket) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        socket?.destroy?.()
        reject(new Error(`timed out after ${ms}ms: ${what}`))
      }, ms)
      timer.unref?.()
    }),
  ])
}

export function createProxyDispatcher(outlet, { forceRemoteDns = true, ...agentOptions } = {}) {
  const normalized = outlet instanceof URL ? { kind: 'url', url: outlet } : outlet
  return new UndiciAgent({
    ...agentOptions,
    connect(connectOpts, callback) {
      const protocol = connectOpts.protocol === 'https:' ? 'https:' : 'http:'
      const hostname = connectOpts.hostname
      const port = Number(connectOpts.port) || (protocol === 'https:' ? 443 : 80)
      const formattedHost = net.isIPv6(hostname) ? `[${hostname}]` : hostname
      const upstream = new URL(`${protocol}//${formattedHost}:${port}`)
      openTunnel(upstream, normalized, { forceRemoteDns })
        .then(socket => callback(null, socket), error => callback(error, null))
    },
  })
}

export async function spawnManagedMihomo({
  binary,
  dataDir,
  configYaml,
  readyPorts = [],
  logFile,
  onExit,
  readyTimeoutMs = READY_TIMEOUT_MS,
}) {
  fs.mkdirSync(dataDir, { recursive: true })
  const configPath = path.join(dataDir, 'mihomo.yaml')
  fs.writeFileSync(configPath, configYaml, { mode: 0o600 })
  const child = spawn(binary, ['-d', dataDir, '-f', configPath], { windowsHide: true, stdio: 'ignore' })
  let spawnError = null
  let exited = null
  child.on('error', error => { spawnError = error })
  child.on('exit', (code, signal) => {
    if (exited === null && spawnError === null) exited = `mihomo exited (${signal ?? code})`
    try { onExit?.(code, signal) } catch { /* ignore listener failure */ }
  })
  const check = () => {
    if (spawnError !== null) throw new Error(`mihomo could not start (${spawnError.message})`)
    if (exited !== null) throw new Error(`${exited}${logFile ? ` — see ${logFile}` : ''}`)
  }
  try {
    for (const port of readyPorts) {
      await waitForPort(RELAY_HOST, port, readyTimeoutMs, check)
    }
  } catch (error) {
    await killChild(child)
    throw error
  }
  return {
    child,
    dir: dataDir,
    configPath,
    close: async () => { await killChild(child) },
  }
}

export async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, RELAY_HOST, resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

export async function waitForPort(host, port, timeoutMs, check) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    check?.()
    const open = await new Promise(resolve => {
      const socket = net.connect({ host, port })
      const settle = ok => {
        socket.removeAllListeners()
        socket.destroy()
        resolve(ok)
      }
      socket.once('connect', () => settle(true))
      socket.once('error', () => settle(false))
    })
    if (open) return
    if (Date.now() > deadline) throw new Error(`the port ${host}:${port} never opened within ${timeoutMs}ms`)
    await new Promise(resolve => { const t = setTimeout(resolve, 250); t.unref?.() })
  }
}

export async function killChild(proc) {
  if (proc === null || proc.exitCode !== null || proc.signalCode !== null) return
  proc.removeAllListeners('exit')
  try { proc.kill() } catch { /* already gone */ }
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 3_000)
    proc.once('exit', () => { clearTimeout(timer); resolve() })
  })
  if (proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL') } catch { /* already gone */ }
  }
}

function sameSecret(given, expected) {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(String(expected ?? ''))
  return a.length >= 16 && a.length === b.length && timingSafeEqual(a, b)
}

export function renderMihomoConfig({ subscription, mixedPort, apiPort, secret, auth, logFile }) {
  return [
    '# Managed by dsh-get-it-for-free. Edits are overwritten on the next sync.',
    `mixed-port: ${mixedPort}`,
    'bind-address: 127.0.0.1',
    'allow-lan: false',
    ...(auth === undefined ? [] : [
      'authentication:',
      `  - ${JSON.stringify(auth)}`,
    ]),
    'mode: rule',
    'log-level: warning',
    ...(logFile === undefined ? [] : [`log-file: ${JSON.stringify(logFile)}`]),
    `external-controller: ${RELAY_HOST}:${apiPort}`,
    `secret: ${JSON.stringify(secret)}`,
    'dns:',
    '  enable: false',
    'proxy-providers:',
    '  egress:',
    '    type: http',
    `    url: ${JSON.stringify(subscription)}`,
    '    interval: 86400',
    '    path: ./egress-provider.yaml',
    '    health-check:',
    '      enable: true',
    '      url: "http://www.gstatic.com/generate_204"',
    '      interval: 300',
    '      timeout: 5000',
    '      expected-status: 204',
    'proxy-groups:',
    '  - name: ofm-outlet',
    '    type: url-test',
    '    use:',
    '      - egress',
    '    url: "http://www.gstatic.com/generate_204"',
    '    interval: 300',
    '    tolerance: 50',
    'rules:',
    '  - MATCH,ofm-outlet',
    '',
  ].join('\n')
}

export function findMihomoBinary(explicit) {
  const given = String(explicit ?? '').trim()
  if (given !== '') {
    const stat = statOrNull(given)
    if (stat === null) throw new Error(`the mihomo path "${given}" does not exist`)
    const found = stat.isDirectory()
      ? scanMihomo([
          given,
          path.join(given, 'bin'),
          path.join(given, 'resources'),
          path.join(given, 'Contents', 'MacOS'),
          path.join(given, 'Contents', 'Resources'),
          path.join(given, 'Contents', 'Resources', 'sidecar'),
        ], mihomoNames())
      : scanMihomo([path.dirname(given)], [path.basename(given)])
    if (found === null) throw new Error(`the mihomo path "${given}" holds no mihomo binary`)
    if (!found.executable) throw notExecutable(found.path)
    return found.path
  }
  const found = scanMihomo(mihomoSearchRoots(), mihomoNames())
  if (found === null) {
    const hint = process.platform === 'darwin'
      ? 'run "brew install mihomo", install Clash Verge / Mihomo Party, or switch to Single Proxy mode (e.g. 127.0.0.1:7897)'
      : 'set its path in the egress settings (Clash Verge installs one, or get it from MetaCubeX/mihomo)'
    throw new Error(`no mihomo binary found - ${hint}`)
  }
  if (!found.executable) throw notExecutable(found.path)
  return found.path
}

function mihomoNames() {
  if (process.platform === 'win32') {
    return ['mihomo.exe', 'verge-mihomo.exe', 'verge-mihomo-alpha.exe', 'clash-meta.exe', 'clash.exe']
  }
  if (process.platform === 'darwin') {
    return ['mihomo', 'verge-mihomo', 'verge-mihomo-alpha', 'mihomo-alpha', 'clash-meta', 'ClashMeta', 'clash']
  }
  return ['mihomo', 'clash-meta', 'clash']
}

function mihomoSearchRoots() {
  const roots = []
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    if (entry.trim() !== '') roots.push(entry)
  }
  let home = ''
  try { home = os.homedir() } catch { /* no home in this environment */ }
  if (typeof home !== 'string' || !path.isAbsolute(home)) home = ''
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || (home === '' ? '' : path.join(home, 'AppData', 'Local'))
    const installs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    if (local !== '' && path.isAbsolute(local)) installs.push(path.join(local, 'Programs'))
    for (const root of installs) {
      if (typeof root !== 'string' || !path.isAbsolute(root)) continue
      roots.push(path.join(root, 'Clash Verge'), path.join(root, 'clash-verge'), path.join(root, 'mihomo'))
    }
    return roots
  }
  if (home !== '') roots.push(path.join(home, '.local', 'bin'), path.join(home, 'bin'))
  const prefix = String(process.env.PREFIX ?? '').trim()
  if (prefix !== '' && path.isAbsolute(prefix)) roots.push(path.join(prefix, 'bin'))
  roots.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  if (process.platform === 'darwin') {
    const appBases = ['/Applications', ...(home !== '' ? [path.join(home, 'Applications')] : [])]
    const bundleSubpaths = [
      ['Clash Verge.app', 'Contents', 'MacOS'],
      ['Clash Verge.app', 'Contents', 'Resources'],
      ['Mihomo Party.app', 'Contents', 'Resources', 'sidecar'],
      ['Sparkle.app', 'Contents', 'Resources', 'sidecar'],
      ['FlClash.app', 'Contents', 'MacOS'],
      ['FlClash.app', 'Contents', 'Resources'],
      ['ClashX Meta.app', 'Contents', 'Resources'],
      ['ClashX Meta.app', 'Contents', 'MacOS'],
    ]
    for (const base of appBases) {
      for (const sub of bundleSubpaths) roots.push(path.join(base, ...sub))
    }
    if (home !== '') {
      roots.push(path.join(home, 'Library', 'Application Support', 'io.github.clash-verge-rev.clash-verge-rev'))
    }
  }
  return roots
}

function scanMihomo(dirs, names) {
  let blocked = null
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (statOrNull(candidate)?.isFile() !== true) continue
      try {
        if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK)
        return { path: candidate, executable: true }
      } catch {
        blocked ??= candidate
      }
    }
  }
  return blocked === null ? null : { path: blocked, executable: false }
}

function statOrNull(target) {
  try { return fs.statSync(target) } catch { return null }
}

function notExecutable(target) {
  return new Error(`the mihomo at "${target}" is not executable - run: chmod +x "${target}"`)
}

export function outletLabel(url) {
  try {
    const parsed = new URL(String(url))
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return ''
  }
}

export async function readOutletSelection(relay, { timeoutMs = 4000 } = {}) {
  const managed = relay?.managed
  if (managed === null || managed === undefined) return null
  const group = await controllerJson(managed, '/proxies/ofm-outlet', timeoutMs)
  const node = typeof group?.now === 'string' ? group.now : ''
  if (node === '') return null
  const provider = await controllerJson(managed, '/providers/proxies/egress', timeoutMs).catch(() => null)
  const ranked = Array.isArray(provider?.proxies) ? provider.proxies.find(item => item?.name === node) : undefined
  return { node, delayMs: lastDelay(ranked) ?? lastDelay(group) ?? 0 }
}

function lastDelay(proxy) {
  const history = proxy?.history
  if (!Array.isArray(history) || history.length === 0) return undefined
  const delay = history[history.length - 1]?.delay
  return typeof delay === 'number' && delay > 0 ? delay : undefined
}

function controllerJson(managed, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: RELAY_HOST,
        port: managed.apiPort,
        path,
        headers: { authorization: `Bearer ${managed.secret}` },
        timeout: timeoutMs,
      },
      response => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { body += chunk })
        response.on('end', () => {
          if (response.statusCode !== 200) {
            reject(new Error(`mihomo controller ${path} answered ${response.statusCode}`))
            return
          }
          try {
            resolve(JSON.parse(body))
          } catch {
            reject(new Error(`mihomo controller ${path} sent unparsable JSON`))
          }
        })
      },
    )
    request.on('timeout', () => request.destroy(new Error(`mihomo controller ${path} timed out`)))
    request.on('error', reject)
    request.end()
  })
}