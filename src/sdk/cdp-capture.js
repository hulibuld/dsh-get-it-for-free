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

export function isBrowserAlive(child) {
  return child !== null && child !== undefined && child.exitCode === null && child.signalCode === null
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
    let opened = false
    let closed = false

    const rejectAll = reason => {
      for (const [id, row] of pending.entries()) {
        pending.delete(id)
        clearTimeout(row.failTimer)
        row.fail(reason)
      }
    }

    const timer = setTimeout(() => {
      closed = true
      try { socket.close() } catch { /* socket already closed */ }
      reject(new Error('连不上调试端口'))
    }, timeoutMs)

    socket.addEventListener('open', () => {
      opened = true
      clearTimeout(timer)
      resolve({
        isClosed() {
          return closed || socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED
        },
        send(method, params) {
          if (closed || socket.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('CDP 连接已断开'))
          }
          counter += 1
          const id = counter
          return new Promise((done, fail) => {
            const failTimer = setTimeout(() => {
              pending.delete(id)
              fail(new Error(`${method} 超时`))
            }, timeoutMs)
            pending.set(id, { done, fail, failTimer })
            try {
              socket.send(JSON.stringify({ id, method, params }))
            } catch (err) {
              pending.delete(id)
              clearTimeout(failTimer)
              fail(err instanceof Error ? err : new Error(String(err)))
            }
          })
        },
        close() {
          if (closed) return
          closed = true
          rejectAll(new Error('CDP 连接已关闭'))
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
    socket.addEventListener('close', () => {
      closed = true
      clearTimeout(timer)
      const err = new Error('CDP 连接已断开')
      if (!opened) reject(err)
      rejectAll(err)
    })
    socket.addEventListener('error', () => {
      closed = true
      clearTimeout(timer)
      const err = new Error('调试端口拒绝连接')
      if (!opened) reject(err)
      rejectAll(err)
    })
  })
}

function normalizeDomain(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '')
}

/**
 * Match cookies for `targetDomain`, supporting both RFC 6265 parent-domain cookies
 * (e.g. `.deepseek.com` for `chat.deepseek.com`) and subdomain cookies when a root
 * domain (e.g. `doubao.com`) is queried.
 */
function domainMatches(cookieDomain, targetDomain) {
  const target = normalizeDomain(targetDomain)
  if (target === '') return false
  const host = normalizeDomain(cookieDomain)
  if (host === '') return false
  return host === target || target.endsWith(`.${host}`) || host.endsWith(`.${target}`)
}

/**
 * Build a Cookie header string for cookies matching `domain` (exact, parent, or subdomain).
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
    if (!isBrowserAlive(child)) return true
    await sleep(100)
  }
  return false
}

/**
 * Terminate a spawned browser process cleanly (SIGTERM, then SIGKILL fallback)
 * and wait for exit so profile directories are safe to move or delete.
 */
export async function closeBrowser(child, { termTimeoutMs = 5_000, killTimeoutMs = 2_000 } = {}) {
  if (!isBrowserAlive(child)) return true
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
    if (child !== null && child !== undefined && !isBrowserAlive(child)) {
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
 * List open page targets on the local CDP port.
 */
export async function listPageTargets(port) {
  const rows = await readJson(`http://127.0.0.1:${port}/json/list`)
  if (!Array.isArray(rows)) return null
  return rows.filter(row => row?.type === 'page' && typeof row.webSocketDebuggerUrl === 'string' && row.webSocketDebuggerUrl !== '')
}

/**
 * Poll `/json/list` on the local CDP port until a page target exposes a WebSocket URL.
 * When `pattern` is provided, waits for a matching page and only falls back to any open
 * page in the final 3 seconds before timeout (avoiding hijacking `about:blank` on boot).
 */
export async function waitForPage(port, child, {
  timeoutMs = 15_000,
  pattern = null,
  exitMessage = '浏览器启动后立刻退出了',
  timeoutMessage = '浏览器起来了，但没有可操作的页面',
} = {}) {
  const deadline = Date.now() + timeoutMs
  const fallbackAt = deadline - Math.min(3_000, Math.floor(timeoutMs / 4))
  while (Date.now() < deadline) {
    if (child !== null && child !== undefined && !isBrowserAlive(child)) {
      throw new Error(exitMessage)
    }
    const pages = await listPageTargets(port)
    if (Array.isArray(pages) && pages.length > 0) {
      if (pattern !== null) {
        const matched = pages.find(row => pattern.test(String(row.url ?? '')))
        if (matched !== undefined) return matched.webSocketDebuggerUrl
        if (Date.now() >= fallbackAt) return pages[0].webSocketDebuggerUrl
      } else {
        return pages[0].webSocketDebuggerUrl
      }
    }
    await sleep(300)
  }
  throw new Error(timeoutMessage)
}

/**
 * Read all browser cookies via CDP. When `preferStorage` is true, tries
 * `Storage.getCookies` first and falls back to `Network.getAllCookies` only if
 * the connection is still open.
 */
export async function readAllCookies(client, { preferStorage = true } = {}) {
  if (client?.isClosed?.()) throw new Error('CDP 连接已断开')
  if (preferStorage) {
    try {
      const result = await client.send('Storage.getCookies', {})
      if (Array.isArray(result?.cookies)) return result.cookies
    } catch (err) {
      if (client?.isClosed?.()) throw err
      /* fall back to Network domain */
    }
  }
  if (client?.isClosed?.()) throw new Error('CDP 连接已断开')
  const result = await client.send('Network.getAllCookies', {})
  return Array.isArray(result?.cookies) ? result.cookies : []
}
