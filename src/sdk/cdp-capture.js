import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_BROWSER_ENV_NAMES = ['DSH_BROWSER_PATH', 'CHROME_PATH']

/**
 * Return platform-specific system Chromium-family browser executable candidates.
 */
export function browserCandidates({
  platform = process.platform,
  env = process.env,
  extraDarwin = [],
  preferEdgeOnWin = false,
} = {}) {
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ...extraDarwin,
    ]
  }
  if (platform === 'win32') {
    const roots = [env?.['PROGRAMFILES'], env?.['PROGRAMFILES(X86)'], env?.['LOCALAPPDATA']]
    const relPaths = preferEdgeOnWin
      ? [
          'Microsoft/Edge/Application/msedge.exe',
          'Google/Chrome/Application/chrome.exe',
          'BraveSoftware/Brave-Browser/Application/brave.exe',
        ]
      : [
          'Google/Chrome/Application/chrome.exe',
          'Microsoft/Edge/Application/msedge.exe',
          'BraveSoftware/Brave-Browser/Application/brave.exe',
        ]
    return roots.filter(Boolean).flatMap(root => relPaths.map(rel => path.join(root, rel)))
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ]
}

/**
 * Locate a system browser executable, checking env overrides first and falling
 * back to platform candidate paths when overrides are unset or missing on disk.
 */
export function findSystemBrowser({
  env = process.env,
  envNames = DEFAULT_BROWSER_ENV_NAMES,
  platform = process.platform,
  extraDarwin = [],
  preferEdgeOnWin = false,
  exists = existsSync,
} = {}) {
  for (const name of envNames) {
    const raw = typeof env?.[name] === 'string' ? env[name].trim() : ''
    if (raw !== '' && exists(raw)) return raw
  }
  for (const candidate of browserCandidates({ platform, env, extraDarwin, preferEdgeOnWin })) {
    if (exists(candidate)) return candidate
  }
  return ''
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Fetch and parse a JSON endpoint with a hard timeout; returns null on HTTP error,
 * invalid JSON, network failure, or timeout.
 */
export async function readJson(url, timeoutMs = 2_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Connect to a Chrome DevTools Protocol WebSocket target using Node's built-in WebSocket.
 */
export function connectCdp(url, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') {
      reject(new Error('这个 Node 版本没有内置 WebSocket（需要 22 以上）'))
      return
    }
    const socket = new WebSocket(url)
    const pending = new Map()
    let counter = 0
    const timer = setTimeout(() => {
      try { socket.close() } catch { /* socket already closed */ }
      reject(new Error('连不上调试端口'))
    }, timeoutMs)
    socket.addEventListener('open', () => {
      clearTimeout(timer)
      resolve({
        send(method, params) {
          counter += 1
          const id = counter
          return new Promise((done, fail) => {
            const failTimer = setTimeout(() => {
              pending.delete(id)
              fail(new Error(`${method} 超时`))
            }, timeoutMs)
            pending.set(id, { done, fail, failTimer })
            socket.send(JSON.stringify({ id, method, params }))
          })
        },
        close() {
          try { socket.close() } catch { /* socket already closed */ }
        },
      })
    })
    socket.addEventListener('message', event => {
      let payload = null
      try {
        payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      const row = payload?.id !== undefined ? pending.get(payload.id) : undefined
      if (!row) return
      pending.delete(payload.id)
      clearTimeout(row.failTimer)
      if (payload.error) row.fail(new Error(payload.error.message ?? 'CDP 调用失败'))
      else row.done(payload.result ?? {})
    })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error('调试端口拒绝连接'))
    })
  })
}

function normalizeDomain(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '')
}

function domainMatches(cookieDomain, targetDomain) {
  const target = normalizeDomain(targetDomain)
  if (target === '') return false
  const host = normalizeDomain(cookieDomain)
  if (host === '') return false
  return host === target || host.endsWith(`.${target}`)
}

/**
 * Build a Cookie header string for cookies matching `domain` (exact or subdomain).
 * Skips entries with empty names, applies optional `skipName` filter, and deduplicates
 * by cookie name (keeping the latest value) by default.
 */
export function cookieHeaderFor(cookies, domain, { skipName = null, dedupe = true } = {}) {
  const skipRe = skipName instanceof RegExp ? skipName : null
  const skipFn = typeof skipName === 'function' ? skipName : null
  const rows = Array.isArray(cookies) ? cookies : []
  const pairs = dedupe ? new Map() : []
  for (const cookie of rows) {
    if (!domainMatches(cookie?.domain, domain)) continue
    const name = typeof cookie?.name === 'string' ? cookie.name : ''
    if (name.trim() === '') continue
    if (skipRe !== null && skipRe.test(name)) continue
    if (skipFn !== null && skipFn(name, cookie)) continue
    const value = cookie?.value ?? ''
    if (dedupe) {
      pairs.set(name, value)
    } else {
      pairs.push(`${name}=${value}`)
    }
  }
  if (dedupe) {
    return Array.from(pairs, ([name, value]) => `${name}=${value}`).join('; ')
  }
  return pairs.join('; ')
}

async function awaitExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child === null || child === undefined) return true
    if (child.exitCode !== null || child.signalCode !== null) return true
    await sleep(100)
  }
  return false
}

/**
 * Terminate a spawned browser process cleanly (SIGTERM, then SIGKILL fallback)
 * and wait for exit so profile directories are safe to move or delete.
 */
export async function closeBrowser(child, { termTimeoutMs = 5_000, killTimeoutMs = 2_000 } = {}) {
  if (child === null || child === undefined) return true
  if (child.exitCode !== null || child.signalCode !== null) return true
  try { child.kill('SIGTERM') } catch { /* process already gone */ }
  if (await awaitExit(child, termTimeoutMs)) return true
  try { child.kill('SIGKILL') } catch { /* process already gone */ }
  return awaitExit(child, killTimeoutMs)
}

/**
 * Poll DevToolsActivePort inside `profileDir` until Chromium writes a numeric port.
 */
export async function readDevtoolsPort(profileDir, child, {
  timeoutMs = 20_000,
  exitMessage = '浏览器启动后立刻退出了',
  timeoutMessage = '浏览器没有开放调试端口',
} = {}) {
  const file = path.join(profileDir, 'DevToolsActivePort')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child !== null && child !== undefined && child.exitCode !== null) {
      throw new Error(exitMessage)
    }
    try {
      const first = String(await readFile(file, 'utf8')).split('\n')[0]?.trim() ?? ''
      if (/^\d+$/.test(first)) return Number(first)
    } catch { /* port file not written yet */ }
    await sleep(200)
  }
  throw new Error(timeoutMessage)
}

/**
 * Poll `/json/list` on the local CDP port until a page target exposes a WebSocket URL.
 * When `pattern` is provided, pages matching it are preferred over other page targets.
 */
export async function waitForPage(port, child, {
  timeoutMs = 15_000,
  pattern = null,
  exitMessage = '浏览器启动后立刻退出了',
  timeoutMessage = '浏览器起来了，但没有可操作的页面',
} = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child !== null && child !== undefined && child.exitCode !== null) {
      throw new Error(exitMessage)
    }
    const rows = await readJson(`http://127.0.0.1:${port}/json/list`)
    if (Array.isArray(rows)) {
      const hasWs = row => row?.type === 'page' && typeof row.webSocketDebuggerUrl === 'string' && row.webSocketDebuggerUrl !== ''
      const page = pattern !== null
        ? (rows.find(row => hasWs(row) && pattern.test(String(row.url ?? ''))) ?? rows.find(hasWs))
        : rows.find(hasWs)
      if (page !== undefined) return page.webSocketDebuggerUrl
    }
    await sleep(300)
  }
  throw new Error(timeoutMessage)
}

/**
 * Read all browser cookies via CDP. When `preferStorage` is true, tries
 * `Storage.getCookies` first and falls back to `Network.getAllCookies`.
 */
export async function readAllCookies(client, { preferStorage = true } = {}) {
  if (preferStorage) {
    try {
      const result = await client.send('Storage.getCookies', {})
      if (Array.isArray(result?.cookies)) return result.cookies
    } catch { /* fall back to Network domain */ }
  }
  const result = await client.send('Network.getAllCookies', {})
  return Array.isArray(result?.cookies) ? result.cookies : []
}
