import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  closeBrowser,
  connectCdp,
  cookieHeaderFor,
  findSystemBrowser,
  isBrowserAlive,
  listPageTargets,
  readAllCookies,
  readDevtoolsPort,
  sleep,
  waitForPage,
} from '../sdk/cdp-capture.js'
import { DEEPSEEK_CHAT_HOST, DEEPSEEK_ORIGIN, DEEPSEEK_WEB_TIMEOUTS } from './config.js'
import { unwrapDeepSeekToken } from './session.js'

export function createDeepSeekWebLoginController({ env = process.env, session, onSignedIn } = {}) {
  let active = null
  let lastError = ''

  const cancel = async () => {
    if (!active) return { pending: false, cancelled: false }
    const current = active
    active = null
    current.cancelled = true
    lastError = '已取消登录'
    try { current.cdp?.close?.() } catch { /* ignore */ }
    try { await closeBrowser(current.child) } catch { /* ignore */ }
    return { pending: false, cancelled: true }
  }

  const loginWithToken = async ({ token = '', cookie = '', accountName = '' } = {}) => {
    const cleanToken = unwrapDeepSeekToken(token)
    const cleanCookie = String(cookie ?? '').trim()
    if (!cleanToken) throw new Error('请提供有效的 DeepSeek 网页 userToken（仅 Cookie 无法通过接口鉴权）')
    let resolvedName = accountName || 'DeepSeek 网页账号'
    if (typeof session.verifyCredentials === 'function') {
      const verified = await session.verifyCredentials({ token: cleanToken, cookie: cleanCookie })
      if (verified?.accountName) resolvedName = verified.accountName
    }
    lastError = ''
    session.writeStore({ token: cleanToken, cookie: cleanCookie, accountName: resolvedName })
    await onSignedIn?.()
    return { ok: true, signedIn: true, accountName: resolvedName }
  }

  const startBrowserLogin = async () => {
    if (active?.promise) return active.promise
    lastError = ''
    const browserPath = findSystemBrowser({ env, preferEdgeOnWin: true })
    if (!browserPath) {
      lastError = '未检测到本机 Chrome/Edge/Brave 浏览器，可使用卡片下方「手动凭证」粘贴登录'
      return { ok: false, error: lastError }
    }

    const profileDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-deepseek-login-'))
    const args = [
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-features=Translate,MediaRouter',
      '--new-window',
      DEEPSEEK_ORIGIN,
    ]
    const child = spawn(browserPath, args, { stdio: 'ignore' })
    let spawnError = null
    child.on('error', err => { spawnError = err })

    const flow = { child, cdp: null, cancelled: false, promise: null }
    active = flow

    flow.promise = (async () => {
      try {
        if (spawnError) throw spawnError
        const port = await readDevtoolsPort(profileDir, child, {
          timeoutMs: 20_000,
          exitMessage: '浏览器启动后立刻退出了（可能被系统拦截或参数异常）',
          timeoutMessage: '未能获取浏览器调试端口',
        })
        if (flow.cancelled) return { ok: false, error: '已取消登录' }
        let wsUrl = await waitForPage(port, child, {
          timeoutMs: 20_000,
          pattern: /deepseek\.com/i,
          exitMessage: '浏览器启动后立刻退出了',
          timeoutMessage: '浏览器已启动，但未找到可操作的登录页面',
        })
        if (flow.cancelled) return { ok: false, error: '已取消登录' }
        let cdp = await connectCdp(wsUrl)
        flow.cdp = cdp
        const deadline = Date.now() + DEEPSEEK_WEB_TIMEOUTS.loginTimeoutMs
        const rejectedUntil = new Map()
        while (!flow.cancelled && Date.now() < deadline && isBrowserAlive(child)) {
          if (spawnError) throw spawnError
          if (cdp.isClosed?.()) {
            const pages = await listPageTargets(port)
            if (!pages || pages.length === 0) {
              return { ok: false, error: '浏览器窗口已关闭，登录未完成' }
            }
            const nextPage = pages.find(p => /deepseek\.com/i.test(String(p.url ?? ''))) ?? pages[0]
            wsUrl = nextPage.webSocketDebuggerUrl
            cdp = await connectCdp(wsUrl)
            flow.cdp = cdp
          }
          const evalRes = await cdp.send('Runtime.evaluate', {
            expression: '(() => { try { return localStorage.getItem("userToken") || ""; } catch { return ""; } })()',
            returnByValue: true,
          }).catch(() => null)
          const token = unwrapDeepSeekToken(evalRes?.result?.value)
          const now = Date.now()
          const blockedUntil = rejectedUntil.get(token) ?? 0
          if (token && now >= blockedUntil) {
            const cookies = await readAllCookies(cdp, { preferStorage: true }).catch(() => [])
            const cookie = cookieHeaderFor(cookies, DEEPSEEK_CHAT_HOST)
            if (typeof session.verifyCredentials === 'function') {
              try {
                const verified = await session.verifyCredentials({ token, cookie })
                if (flow.cancelled) return { ok: false, error: '已取消登录' }
                const accountName = verified?.accountName || 'DeepSeek 网页账号'
                session.writeStore({ token, cookie, accountName })
                await onSignedIn?.()
                return { ok: true, signedIn: true, accountName }
              } catch (err) {
                rejectedUntil.set(token, Date.now() + (err?.authFailed ? 15_000 : 4_000))
              }
            } else {
              if (flow.cancelled) return { ok: false, error: '已取消登录' }
              session.writeStore({ token, cookie, accountName: 'DeepSeek 网页账号' })
              await onSignedIn?.()
              return { ok: true, signedIn: true, accountName: 'DeepSeek 网页账号' }
            }
          }
          await sleep(1_500)
        }
        if (flow.cancelled) { lastError = '已取消登录'; return { ok: false, error: lastError } }
        if (!isBrowserAlive(child)) { lastError = '浏览器窗口已关闭，登录未完成'; return { ok: false, error: lastError } }
        lastError = '等待登录超时，请重试'
        return { ok: false, error: lastError }
      } catch (error) {
        lastError = String(error?.message ?? error)
        return { ok: false, error: lastError }
      } finally {
        if (active === flow) active = null
        try { flow.cdp?.close?.() } catch { /* ignore */ }
        try { await closeBrowser(child) } catch { /* ignore */ }
        const cleanTimer = setTimeout(() => { void rm(profileDir, { recursive: true, force: true }).catch(() => {}) }, 3_000)
        cleanTimer.unref?.()
      }
    })()

    return flow.promise
  }

  return {
    startBrowserLogin,
    loginWithToken,
    cancel,
    isPending: () => active !== null,
    getLastError: () => lastError,
    dispose: cancel,
  }
}
