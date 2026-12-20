import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  closeBrowser,
  connectCdp,
  cookieHeaderFor,
  findSystemBrowser,
  readAllCookies,
  readDevtoolsPort,
  sleep,
  waitForPage,
} from '../sdk/cdp-capture.js'
import { hasSession, uidFromCookie } from './client.js'

const LOGIN_URL = 'https://www.doubao.com/chat/'
const POLL_MS = 1_500
const START_TIMEOUT_MS = 20_000
const DEFAULT_TIMEOUT_MS = 5 * 60_000
const SKIP_COOKIE = /^LARK_SUITE_|^feishu_dpop_keypair$/
const DOUBAO_EXTRA_DARWIN = [
  '/Applications/DoubaoWork.app/Contents/MacOS/DoubaoWork',
  '/Applications/豆包工作.app/Contents/MacOS/DoubaoWork',
]

export function findBrowser() {
  return findSystemBrowser({
    extraDarwin: DOUBAO_EXTRA_DARWIN,
    preferEdgeOnWin: false,
  })
}

export { connectCdp as connect }

// 默认那套参数是豆包的；秒悟网页版（meoo.com）这类「登录态就是 cookie」的站点
export function createLoginFlow({
  logger,
  addAccount,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  loginUrl = LOGIN_URL,
  domain = 'doubao.com',
  isSignedIn = hasSession,
} = {}) {
  let state = { status: 'idle', at: 0, account: null, error: null, browser: '', steps: [] }
  let running = null
  const hostPattern = new RegExp(domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  function cookieUid(header) {
    try { return uidFromCookie(header) } catch { return '' }
  }
  function snapshot() {
    return { ...state, steps: [...state.steps] }
  }
  async function loop(child, profileDir) {
    const port = await readDevtoolsPort(profileDir, child, {
      timeoutMs: START_TIMEOUT_MS,
      exitMessage: '浏览器启动失败（可能是 profile 目录被占用）',
      timeoutMessage: '浏览器没有开放调试端口',
    })
    state.steps.push({ step: 'browser', port })
    const wsUrl = await waitForPage(port, child, {
      timeoutMs: START_TIMEOUT_MS,
      pattern: hostPattern,
      exitMessage: '浏览器启动后立刻退出了',
      timeoutMessage: '浏览器起来了但没找到页面（可能在等首启提示）',
    })
    const client = await connectCdp(wsUrl)
    state.steps.push({ step: 'cdp', url: loginUrl })
    try {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (state.status === 'canceled') return null
        if (child.exitCode !== null) throw new Error('浏览器被关掉了')
        const cookies = await readAllCookies(client, { preferStorage: false })
        const header = cookieHeaderFor(cookies, domain, { skipName: SKIP_COOKIE })
        if (header !== '' && isSignedIn(header)) {
          state.steps.push({ step: 'cookie', uid: cookieUid(header) })
          return header
        }
        await sleep(POLL_MS)
      }
      throw new Error('等了五分钟还没登录上，重开一次就行')
    } finally {
      client.close()
    }
  }
  async function start() {
    if (running) return snapshot()
    state = { status: 'waiting', at: Date.now(), account: null, error: null, browser: '', steps: [] }
    running = (async () => {
      let child = null
      let profileDir = ''
      try {
        const browser = findBrowser()
        if (browser === '') throw new Error('没找到 Chrome / Edge / Brave / 豆包工作，改成手动粘贴')
        state.browser = browser
        profileDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-doubao-login-'))
        child = spawn(
          browser,
          [
            `--user-data-dir=${profileDir}`,
            '--remote-debugging-port=0',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-features=Translate,MediaRouter',
            loginUrl,
          ],
          { stdio: 'ignore' },
        )
        const header = await loop(child, profileDir)
        if (header === null) {
          state = { ...state, status: state.status === 'canceled' ? 'canceled' : 'idle', error: null }
          return
        }
        const saved = await addAccount({ cookie: header, name: '' })
        state = { ...state, status: 'done', account: saved?.account ?? null, error: null }
        logger?.info?.(`[doubao] 登录完成，账号 ${saved?.account?.id ?? '?'}`)
      } catch (error) {
        const message = String(error?.message ?? error).slice(0, 200)
        logger?.warn?.(`[doubao] 登录失败：${message}`)
        state = { ...state, status: 'error', error: message }
      } finally {
        await closeBrowser(child)
        if (profileDir !== '') {
          setTimeout(() => {
            void rm(profileDir, { recursive: true, force: true }).catch(() => {})
          }, 3_000)
        }
        running = null
      }
    })()
    return snapshot()
  }
  function cancel() {
    if (running === null) return snapshot()
    state = { ...state, status: 'canceled' }
    return snapshot()
  }
  return { start, status: snapshot, cancel, get busy() { return running !== null } }
}
