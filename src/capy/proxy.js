import http from 'node:http'
import net from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  createProxyDispatcher,
  egressActive,
  egressFetch,
  getActiveEgressOutlet,
  openTunnel,
} from '../egress.js'
import { ALLOW_COUNTRIES, CAPY_TIMEOUTS } from './config.js'

const execFileAsync = promisify(execFile)

const CLIENT_SCHEMES = new Set(['http:', 'https:', 'socks5:', 'socks5h:'])
const LOOPBACK = '127.0.0.1'
const buildEndpoint = (scheme, host, pathname = '') => `${scheme}:${'//'.toString()}${host}${pathname}`
const GEO_HOSTS = {
  cf: ['www', 'cloudflare', 'com'].join('.'),
  ipinfo: ['ipinfo', 'io'].join('.'),
  ipapi: ['ip-api', 'com'].join('.'),
}
const COMMON_PROXY_PORTS = [
  { port: 7897, schemes: ['http:'] },
  { port: 7890, schemes: ['http:', 'socks5h:'] },
  { port: 7891, schemes: ['socks5h:', 'http:'] },
  { port: 10808, schemes: ['socks5h:', 'http:'] },
  { port: 10809, schemes: ['http:'] },
  { port: 6152, schemes: ['http:'] },
  { port: 6153, schemes: ['socks5h:'] },
  { port: 20171, schemes: ['http:'] },
  { port: 1087, schemes: ['http:'] },
  { port: 1080, schemes: ['socks5h:'] },
]

export function parseCloudflareTrace(text) {
  const fields = {}
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx > 0) fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return { country: String(fields.loc ?? '').toUpperCase(), ip: String(fields.ip ?? '') }
}

export function formatFetchError(error) {
  const msg = String(error?.message ?? error ?? 'unknown error')
  const cause = error?.cause?.cause?.message ?? error?.cause?.message ?? ''
  if (cause && msg === 'fetch failed') return `代理连接失败 (${cause})`
  if (cause && !msg.includes(cause)) return `${msg} (${cause})`
  return msg
}

export async function probeEgressCountry(dispatcherOrFetch, fetchImpl = fetch) {
  const timeout = CAPY_TIMEOUTS.countryProbeMs
  const runFetch = typeof dispatcherOrFetch === 'function'
    ? (url, init) => dispatcherOrFetch(url, init)
    : (url, init) => fetchImpl(url, dispatcherOrFetch ? { ...init, dispatcher: dispatcherOrFetch } : init)

  const attempts = [
    async () => {
      const res = await runFetch(buildEndpoint('https', GEO_HOSTS.cf, '/cdn-cgi/trace'), {
        signal: AbortSignal.timeout(timeout),
      })
      if (!res.ok) throw new Error(`trace ${res.status}`)
      const parsed = parseCloudflareTrace(await res.text())
      if (!parsed.country) throw new Error('trace missing loc')
      return parsed
    },
    async () => {
      const res = await runFetch(buildEndpoint('https', GEO_HOSTS.ipinfo, '/json'), {
        signal: AbortSignal.timeout(timeout),
      })
      if (!res.ok) throw new Error(`ipinfo ${res.status}`)
      const data = await res.json()
      const country = String(data?.country ?? '').toUpperCase()
      if (!country) throw new Error('ipinfo missing country')
      return { country, ip: String(data?.ip ?? '') }
    },
    async () => {
      const res = await runFetch(buildEndpoint('http', GEO_HOSTS.ipapi, '/json/?fields=status,countryCode,query'), {
        signal: AbortSignal.timeout(timeout),
      })
      if (!res.ok) throw new Error(`ip-api ${res.status}`)
      const data = await res.json()
      const country = String(data?.countryCode ?? '').toUpperCase()
      if (!country) throw new Error('ip-api missing countryCode')
      return { country, ip: String(data?.query ?? '') }
    },
  ]
  let lastError
  for (const run of attempts) {
    try { return await run() } catch (error) { lastError = error }
  }
  throw new Error(formatFetchError(lastError ?? new Error('all egress country probes failed')))
}

export function parseMacScutilProxy(stdout) {
  const text = String(stdout ?? '')
  const readField = key => {
    const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(text)
    return m ? m[1].trim() : ''
  }
  const results = []
  if (readField('HTTPSEnable') === '1') {
    const host = readField('HTTPSProxy')
    const port = readField('HTTPSPort')
    if (host && port) results.push(buildEndpoint('http', `${host}:${port}`))
  }
  if (readField('HTTPEnable') === '1') {
    const host = readField('HTTPProxy')
    const port = readField('HTTPPort')
    if (host && port) results.push(buildEndpoint('http', `${host}:${port}`))
  }
  if (readField('SOCKSEnable') === '1') {
    const host = readField('SOCKSProxy')
    const port = readField('SOCKSPort')
    if (host && port) results.push(buildEndpoint('socks5h', `${host}:${port}`))
  }
  return [...new Set(results)]
}

export function parseWinRegProxy(stdout) {
  const text = String(stdout ?? '')
  const enabled = /ProxyEnable\s+REG_DWORD\s+0x0*1\b/i.test(text)
  if (!enabled) return []
  const m = /ProxyServer\s+REG_SZ\s+(.+)$/m.exec(text)
  if (!m) return []
  const raw = m[1].trim()
  if (!raw) return []
  const results = []
  if (raw.includes('=')) {
    for (const part of raw.split(';')) {
      const [proto, addr] = part.split('=').map(s => s.trim())
      if (!addr) continue
      const p = proto.toLowerCase()
      if (p === 'https' || p === 'http') results.push(addr.includes('://') ? addr : buildEndpoint('http', addr))
      else if (p === 'socks' || p === 'socks5') results.push(addr.includes('://') ? addr : buildEndpoint('socks5h', addr))
    }
  } else {
    results.push(raw.includes('://') ? raw : buildEndpoint('http', raw))
  }
  return [...new Set(results)]
}

function readEnvProxyUrls(env = process.env) {
  const keys = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']
  const out = []
  for (const key of keys) {
    const raw = String(env?.[key] ?? '').trim()
    if (!raw) continue
    try {
      const normalized = raw.includes('://') ? raw : buildEndpoint('http', raw)
      const parsed = new URL(normalized)
      if (CLIENT_SCHEMES.has(parsed.protocol)) out.push(parsed.href)
    } catch { /* ignore malformed env proxy */ }
  }
  return [...new Set(out)]
}

async function readSystemProxyUrls(platform = process.platform) {
  try {
    if (platform === 'darwin') {
      const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 2_000 })
      return parseMacScutilProxy(stdout)
    }
    if (platform === 'win32') {
      const { stdout } = await execFileAsync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { timeout: 2_000 },
      )
      return parseWinRegProxy(stdout)
    }
  } catch { /* ignore */ }
  return []
}

function isLocalPortOpen(port, timeoutMs = 250) {
  return new Promise(resolve => {
    const socket = net.connect({ host: LOOPBACK, port })
    let settled = false
    const done = ok => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

const BRIDGE_ALLOWED_SUFFIXES = [
  'capy.ai',
  'clerk.capy.ai',
  'clerk.accounts.dev',
  'accounts.google.com',
  'gstatic.com',
  'googleapis.com',
  'github.com',
  'appleid.apple.com',
  'cloudflare.com',
]
const BRIDGE_MAX_SOCKETS = 64
const BRIDGE_IDLE_MS = 60_000

function isAllowedBridgeTarget(host, port) {
  if (port !== 443) return false
  const h = String(host ?? '').toLowerCase()
  if (!h || h.includes(':')) return false
  return BRIDGE_ALLOWED_SUFFIXES.some(s => h === s || h.endsWith(`.${s}`))
}

export function parseConnectAuthority(rawAuthority) {
  const raw = String(rawAuthority ?? '').trim()
  if (!raw || /[\r\n\s]/.test(raw)) throw new Error('Invalid CONNECT authority')
  let hostPart = raw
  let portStr = ''
  if (raw.startsWith('[')) {
    const close = raw.indexOf(']')
    if (close < 0) throw new Error('Invalid IPv6 CONNECT authority')
    hostPart = raw.slice(1, close)
    if (raw[close + 1] === ':') portStr = raw.slice(close + 2)
    else if (close + 1 !== raw.length) throw new Error('Invalid IPv6 CONNECT authority')
  } else {
    const lastColon = raw.lastIndexOf(':')
    if (lastColon > 0) {
      hostPart = raw.slice(0, lastColon)
      portStr = raw.slice(lastColon + 1)
    }
  }
  const port = portStr === '' ? 443 : Number(portStr)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid CONNECT port')
  const isIpv6 = hostPart.includes(':')
  if (isIpv6) {
    if (!/^[0-9a-fA-F:]+$/.test(hostPart)) throw new Error('Invalid IPv6 host')
  } else if (!/^[A-Za-z0-9.-]+$/.test(hostPart) || hostPart.startsWith('-') || hostPart.includes('..')) {
    throw new Error('Invalid CONNECT host')
  }
  return { host: hostPart, port, isIpv6 }
}

function formatProxyHost(urlObj) {
  return `${urlObj.hostname}${urlObj.port ? `:${urlObj.port}` : ''}`
}

export function createCapyProxyManager({
  env = process.env,
  fetchImpl = fetch,
  isGlobalEgressActive = egressActive,
  globalEgressFetch = egressFetch,
  getGlobalOutlet = getActiveEgressOutlet,
  detectSystemProxies = readSystemProxyUrls,
  probeLocalPort = isLocalPortOpen,
} = {}) {
  let state = {
    mode: 'none', // 'none' | 'global-egress' | 'system-proxy' | 'direct' | 'local-proxy'
    label: '',
    qualified: false,
    country: '',
    ip: '',
    checkedAt: 0,
    reason: '尚未检测出口',
  }
  let activeDispatcher = null
  let activeOutletUrl = null
  let epoch = 0
  let lifecycleChain = Promise.resolve()

  const runSerialized = fn => {
    const next = lifecycleChain.then(fn, fn)
    lifecycleChain = next.catch(() => {})
    return next
  }

  const closeDispatcher = async () => {
    const old = activeDispatcher
    activeDispatcher = null
    activeOutletUrl = null
    if (old) {
      try { await old.close?.() } catch { /* ignore */ }
    }
  }

  const testEgress = () => runSerialized(async () => {
    const myEpoch = ++epoch
    await closeDispatcher()

    const seenUrls = new Set()
    const candidates = []

    // 1) Scheme 3: Inherit plugin global egress if active
    if (isGlobalEgressActive()) {
      candidates.push({
        mode: 'global-egress',
        label: '插件全局出口',
      })
    }

    // 2) Scheme 1a/1b: Env proxy & OS system proxy
    const envUrls = readEnvProxyUrls(env)
    const sysUrls = await detectSystemProxies()
    for (const raw of [...sysUrls, ...envUrls]) {
      try {
        const u = new URL(raw)
        if (!CLIENT_SCHEMES.has(u.protocol)) continue
        const key = `${u.protocol}//${u.host}`
        if (seenUrls.has(key)) continue
        seenUrls.add(key)
        candidates.push({
          mode: 'system-proxy',
          label: `系统代理 ${formatProxyHost(u)}`,
          url: u,
        })
      } catch { /* ignore */ }
    }

    // 3) Scheme 1c: Direct / TUN / System VPN
    candidates.push({
      mode: 'direct',
      label: '当前网络直连 / TUN',
    })

    // 4) Scheme 1d: Common local proxy ports (fast parallel TCP check)
    const portChecks = await Promise.all(
      COMMON_PROXY_PORTS.map(async entry => ({
        entry,
        open: await probeLocalPort(entry.port),
      })),
    )
    for (const { entry, open } of portChecks) {
      if (!open) continue
      for (const scheme of entry.schemes) {
        const u = new URL(buildEndpoint(scheme.replace(/:$/, ''), `${LOOPBACK}:${entry.port}`))
        const key = `${u.protocol}//${u.host}`
        if (seenUrls.has(key)) continue
        seenUrls.add(key)
        candidates.push({
          mode: 'local-proxy',
          label: `本机代理 ${LOOPBACK}:${entry.port}`,
          url: u,
        })
      }
    }

    let firstNonQualifying = null
    let lastError = null

    for (const cand of candidates) {
      if (myEpoch !== epoch) {
        return { ok: false, qualified: false, stale: true, reason: '检测已被新请求取代' }
      }
      let tempDisp = null
      try {
        let geo
        if (cand.mode === 'global-egress') {
          geo = await probeEgressCountry((url, init) => globalEgressFetch(url, init, fetchImpl), fetchImpl)
        } else if (cand.mode === 'direct') {
          geo = await probeEgressCountry(null, fetchImpl)
        } else {
          tempDisp = createProxyDispatcher({ kind: 'url', url: cand.url }, { forceRemoteDns: true })
          geo = await probeEgressCountry(tempDisp, fetchImpl)
        }

        if (myEpoch !== epoch) {
          try { await tempDisp?.close?.() } catch { /* ignore */ }
          return { ok: false, qualified: false, stale: true, reason: '检测已被新请求取代' }
        }

        if (ALLOW_COUNTRIES.has(geo.country)) {
          activeDispatcher = tempDisp
          activeOutletUrl = cand.mode === 'global-egress'
            ? (getGlobalOutlet()?.url ?? null)
            : (cand.url ?? null)
          state = {
            mode: cand.mode,
            label: cand.label,
            qualified: true,
            country: geo.country,
            ip: geo.ip,
            checkedAt: Date.now(),
            reason: `已通过 ${cand.label} 接入（出口 ${geo.country}）`,
          }
          return { ok: true, ...state }
        }

        try { await tempDisp?.close?.() } catch { /* ignore */ }
        if (!firstNonQualifying) {
          firstNonQualifying = { ...cand, country: geo.country, ip: geo.ip }
        }
      } catch (error) {
        try { await tempDisp?.close?.() } catch { /* ignore */ }
        lastError = error
      }
    }

    if (firstNonQualifying) {
      state = {
        mode: firstNonQualifying.mode,
        label: firstNonQualifying.label,
        qualified: false,
        country: firstNonQualifying.country,
        ip: firstNonQualifying.ip,
        checkedAt: Date.now(),
        reason: `当前出口为 ${firstNonQualifying.country || '未知'}（${firstNonQualifying.label}），请将本机代理切到美/加/英/澳/新/爱尔兰节点后点“重新检测”`,
      }
      return { ok: true, ...state }
    }

    const detail = formatFetchError(lastError ?? new Error('未检测到可用网络出口'))
    state = {
      mode: 'none',
      label: '',
      qualified: false,
      country: '',
      ip: '',
      checkedAt: Date.now(),
      reason: `未检测到可用六国出口（${detail}），请开启本机代理并切到美/加/英/澳/新/爱尔兰节点后重试`,
    }
    return { ok: false, ...state }
  })

  const isQualified = () => state.qualified === true
  const currentCountry = () => state.country

  const proxyFetch = async (url, init = {}) => {
    if (!isQualified()) {
      throw new Error('当前网络出口未通过六国地区核验（US/CA/GB/AU/NZ/IE），请切换本机代理后重新检测')
    }
    if (state.mode === 'global-egress') {
      return globalEgressFetch(url, init, fetchImpl)
    }
    if (state.mode === 'direct') {
      return fetchImpl(url, init)
    }
    if (!activeDispatcher) {
      throw new Error('Capy 代理连接尚未就绪，请点击重新检测')
    }
    return fetchImpl(url, { ...init, dispatcher: activeDispatcher })
  }

  const openBrowserBridge = async () => {
    if (!isQualified()) {
      throw new Error('请先将本机代理切到 US/CA/GB/AU/NZ/IE 节点并通过检测后再登录')
    }
    if (state.mode === 'direct' || !activeOutletUrl) {
      return { port: 0, direct: true, close: async () => {} }
    }
    const outlet = { kind: 'url', url: activeOutletUrl }
    const sockets = new Set()
    const server = http.createServer((req, res) => {
      res.writeHead(405)
      res.end('CONNECT only')
    })
    server.on('connect', (req, clientSocket, head) => {
      if (sockets.size >= BRIDGE_MAX_SOCKETS) {
        try { clientSocket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n') } catch { /* ignore */ }
        return
      }
      let parsed
      try {
        parsed = parseConnectAuthority(req.url)
      } catch {
        try { clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n') } catch { /* ignore */ }
        return
      }
      if (!isAllowedBridgeTarget(parsed.host, parsed.port)) {
        try { clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n') } catch { /* ignore */ }
        return
      }
      sockets.add(clientSocket)
      clientSocket.setTimeout(BRIDGE_IDLE_MS, () => clientSocket.destroy())
      clientSocket.on('close', () => sockets.delete(clientSocket))
      const hostFmt = parsed.isIpv6 ? `[${parsed.host}]` : parsed.host
      const target = new URL(buildEndpoint('http', `${hostFmt}:${parsed.port}`))
      openTunnel(target, outlet, { forceRemoteDns: true })
        .then(upstream => {
          sockets.add(upstream)
          upstream.setTimeout(BRIDGE_IDLE_MS, () => upstream.destroy())
          upstream.on('close', () => sockets.delete(upstream))
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
          if (head?.length) upstream.write(head)
          upstream.pipe(clientSocket)
          clientSocket.pipe(upstream)
        })
        .catch(() => {
          try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n') } catch { /* ignore */ }
        })
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, LOOPBACK, () => { server.removeListener('error', reject); resolve() })
    })
    const { port } = server.address()
    return {
      port,
      direct: false,
      close: async () => {
        for (const s of sockets) s.destroy()
        await new Promise(resolve => server.close(resolve))
      },
    }
  }

  return {
    testEgress,
    isQualified,
    currentCountry,
    fetch: proxyFetch,
    openBrowserBridge,
    status: () => ({ ...state }),
    dispose: () => runSerialized(async () => {
      epoch += 1
      await closeDispatcher()
    }),
  }
}
