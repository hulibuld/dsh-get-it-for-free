// 迁移/清理 profile 目录前必须等子进程退出：Windows 上否则会出现 EBUSY / lockfile 占用。

import { spawn } from 'node:child_process'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

import {
  closeBrowser as closeCdpBrowser,
  connectCdp,
  cookieHeaderFor as sharedCookieHeaderFor,
  findSystemBrowser as findCdpBrowser,
  readAllCookies,
  readDevtoolsPort,
  sleep,
  waitForPage,
} from '../sdk/cdp-capture.js'
import { resolveDshHome } from '../store.js'

export const MEEO_WEB_LOGIN_URL = 'https://meoo.com/'

const PROFILE_DIR_NAME = 'meoo-profiles'

export const STAGING_PROFILE = '_staging'

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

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

export function findSystemBrowser() {
  return findCdpBrowser({ preferEdgeOnWin: true })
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

export { connectCdp as connect }

export async function closeBrowser(child) {
  return closeCdpBrowser(child)
}

export function cookieHeaderFor(cookies, domain = 'meoo.com') {
  return sharedCookieHeaderFor(cookies, domain)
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
    const port = await readDevtoolsPort(profileDir, child, {
      timeoutMs: PORT_TIMEOUT_MS,
      exitMessage: '浏览器启动后立刻退出了（profile 目录可能被另一个进程占着）',
      timeoutMessage: '等不到调试端口（浏览器没起来，或 profile 目录被占用）',
    })
    const wsUrl = await waitForPage(port, child, {
      timeoutMs: 15_000,
      exitMessage: '浏览器启动后立刻退出了',
      timeoutMessage: '浏览器起来了，但没有可操作的页面',
    })
    client = await connectCdp(wsUrl)
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (child !== null && child.exitCode !== null) break
      const cookies = await readAllCookies(client, { preferStorage: true })
      const header = cookieHeaderFor(cookies, domain)
      const required = Array.isArray(options?.requireCookies) && options.requireCookies.length > 0 ? options.requireCookies : ['oneday_sid', 'login_oneday_ticket']
      if (hasCookies(header, required)) {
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
