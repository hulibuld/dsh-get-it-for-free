// 3. 迁移/清理 profile 目录前必须等子进程真的退出：Windows 上 lockfile 还占

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'

import { resolveDshHome } from '../store.js'

export const MEEO_WEB_LOGIN_URL = 'https://meoo.com/'

const PROFILE_DIR_NAME = 'meoo-profiles'

export const STAGING_PROFILE = '_staging'

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const POLL_MS = 1_500
const PORT_TIMEOUT_MS = 20_000
const DEFAULT_TIMEOUT_MS = 5 * 60_000

export function profileRoot() {
  return path.join(resolveDshHome(), 'get-it-for-free', PROFILE_DIR_NAME)
}

export function sanitizeProfileName(accountId) {
  return String(accountId ?? '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80)
}

export function profileDirFor(accountId) {
  const name = sanitizeProfileName(accountId)
  return name === '' ? '' : path.join(profileRoot(), name)
}

export function stagingProfileDir() {
  return path.join(profileRoot(), STAGING_PROFILE)
}

function browserCandidates() {
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
  }
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']]
    return roots
      .filter(Boolean)
      .flatMap(root => [
        path.join(root, 'Microsoft/Edge/Application/msedge.exe'),
        path.join(root, 'Google/Chrome/Application/chrome.exe'),
        path.join(root, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
      ])
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
}

export function findSystemBrowser() {
  for (const candidate of browserCandidates()) {
    if (existsSync(candidate)) return candidate
  }
  return ''
}

export function buildBrowserArgs({ profileDir, headless = false, url = MEEO_WEB_LOGIN_URL }) {
  const args = [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter',
  ]
  if (headless === true) args.push('--headless=new')
  if (url !== '') args.push(url)
  return args
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function connect(url, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') {
      reject(new Error('这个 Node 版本没有内置 WebSocket（需要 22 以上）'))
      return
    }
    const socket = new WebSocket(url)
    const pending = new Map()
    let counter = 0
    const timer = setTimeout(() => {
      try { socket.close() } catch { /* 已经关了 */ }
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
          try { socket.close() } catch { /* 已经关了 */ }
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

async function readJson(url, timeoutMs = 2_000) {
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

// 等子进程真的退出（迁移目录之前必须做，Windows 上否则 EBUSY）。
async function awaitExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child === null || child === undefined) return true
    if (child.exitCode !== null || child.signalCode !== null) return true
    await sleep(100)
  }
  return false
}

export async function closeBrowser(child) {
  if (child === null || child === undefined) return true
  if (child.exitCode !== null || child.signalCode !== null) return true
  try { child.kill('SIGTERM') } catch { /* 已经没了 */ }
  if (await awaitExit(child, 5_000)) return true
  try { child.kill('SIGKILL') } catch { /* 已经没了 */ }
  return awaitExit(child, 2_000)
}

async function readDevtoolsPort(profileDir, child) {
  const file = path.join(profileDir, 'DevToolsActivePort')
  const deadline = Date.now() + PORT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (child !== null && child !== undefined && child.exitCode !== null) {
      throw new Error('浏览器启动后立刻退出了（profile 目录可能被另一个进程占着）')
    }
    try {
      const first = String(await readFile(file, 'utf8')).split('\n')[0].trim()
      if (/^\d+$/.test(first)) return Number(first)
    } catch { /* 还没写出来 */ }
    await sleep(200)
  }
  throw new Error('等不到调试端口（浏览器没起来，或 profile 目录被占用）')
}

async function waitForPage(port, child, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child !== null && child !== undefined && child.exitCode !== null) {
      throw new Error('浏览器启动后立刻退出了')
    }
    const rows = await readJson(`http://127.0.0.1:${port}/json/list`)
    if (Array.isArray(rows)) {
      const page = rows.find(row => row?.type === 'page' && typeof row.webSocketDebuggerUrl === 'string' && row.webSocketDebuggerUrl !== '')
      if (page !== undefined) return page.webSocketDebuggerUrl
    }
    await sleep(300)
  }
  throw new Error('浏览器起来了，但没有可操作的页面')
}

async function readAllCookies(client) {
  try {
    const result = await client.send('Storage.getCookies', {})
    if (Array.isArray(result?.cookies)) return result.cookies
  } catch { /* 换下一个域 */ }
  const result = await client.send('Network.getAllCookies', {})
  return Array.isArray(result?.cookies) ? result.cookies : []
}

export function cookieHeaderFor(cookies, domain = 'meoo.com') {
  return (Array.isArray(cookies) ? cookies : [])
    .filter(cookie => String(cookie?.domain ?? '').includes(domain))
    .filter(cookie => typeof cookie?.name === 'string' && cookie.name !== '')
    .map(cookie => `${cookie.name}=${cookie.value}`)
    .join('; ')
}

function hasCookies(header, names) {
  const want = Array.isArray(names) ? names.filter(name => typeof name === 'string' && name !== '') : []
  if (want.length === 0) return header !== ''
  const have = new Set(String(header).split(';').map(part => part.split('=')[0].trim()))
  return want.every(name => have.has(name))
}

export async function collectViaBrowser(profileDir, options = {}) {
  const browser = typeof options?.browser === 'string' && options.browser !== ''
    ? options.browser
    : findSystemBrowser()
  if (browser === '') throw new Error('这台机器上没有找到可用的 Chrome / Edge，改用手贴 Cookie 吧')
  const timeoutMs = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS
  const domain = typeof options?.domain === 'string' && options.domain !== '' ? options.domain : 'meoo.com'
  await mkdir(profileDir, { recursive: true })
  let child = null
  let client = null
  try {
    child = spawn(browser, buildBrowserArgs({ profileDir, headless: options?.headless === true, url: options?.url ?? MEEO_WEB_LOGIN_URL }), { stdio: 'ignore' })
    const port = await readDevtoolsPort(profileDir, child)
    const wsUrl = await waitForPage(port, child)
    client = await connect(wsUrl)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (child !== null && child.exitCode !== null) break
      const cookies = await readAllCookies(client)
      const header = cookieHeaderFor(cookies, domain)
      if (hasCookies(header, options?.requireCookies)) {
        return { cookieHeader: header, browser, cookies: cookies.length }
      }
      await sleep(POLL_MS)
    }
    throw new Error('等登录超时了：窗口里完成 meoo.com 的登录再试，或直接手贴 Cookie')
  } finally {
    if (client !== null) client.close()
    await closeBrowser(child)
  }
}

export async function resetProfile(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return false
  try {
    await rm(profileDir, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

export async function migrateProfile(from, to) {
  if (from === '' || to === '') return { ok: false, error: 'profile 路径无效' }
  if (from === to) return { ok: true, method: 'rename' }
  try {
    await rm(to, { recursive: true, force: true })
    const { rename } = await import('node:fs/promises')
    await rename(from, to)
    return { ok: true, method: 'rename' }
  } catch { /* EXDEV / 占用：退化成复制 */ }
  try {
    await cp(from, to, { recursive: true, force: true, errorOnExist: false })
    const rows = await readdir(to)
    if (rows.length === 0) return { ok: false, error: '复制后目标目录是空的' }
    await rm(from, { recursive: true, force: true })
    return { ok: true, method: 'copy' }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 160) }
  }
}

export async function probeMeooUser(cookieHeader, options = {}) {
  const header = typeof cookieHeader === 'string' ? cookieHeader.trim() : ''
  if (header === '') return { dead: true, status: 0, user: null, userId: '', error: '没有 cookie' }
  const timeoutMs = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : 15_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch('https://meoo.com/api/v1/user/me', {
      headers: { cookie: header, 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: controller.signal,
    })
    if (response.status === 401 || response.status === 403) {
      return { dead: true, status: response.status, user: null, userId: '' }
    }
    if (!response.ok) return { dead: false, status: response.status, user: null, userId: '' }
    const body = await response.json().catch(() => null)
    const data = body?.data
    if (data === null || typeof data !== 'object') {
      return { dead: true, status: response.status, user: null, userId: '' }
    }
    return { dead: false, status: response.status, user: data, userId: userIdOf(data) }
  } catch (error) {
    return { dead: false, status: 0, user: null, userId: '', error: String(error?.message ?? error).slice(0, 160) }
  } finally {
    clearTimeout(timer)
  }
}

export function userIdOf(user) {
  if (user === null || typeof user !== 'object') return ''
  for (const key of ['id', 'userId', 'user_id', 'uid']) {
    const value = user[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}