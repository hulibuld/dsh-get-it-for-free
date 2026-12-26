import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  closeBrowser,
  connectCdp,
  findSystemBrowser,
  isBrowserAlive,
  listPageTargets,
  readAllCookies,
  readDevtoolsPort,
  sleep,
  waitForPage,
} from '../sdk/cdp-capture.js'
import { CAPY_APP_HOST, CAPY_CLERK_HOST, CAPY_ORIGIN, CAPY_TIMEOUTS } from './config.js'

export function extractClerkClientCookie(cookies) {
  let fallback = ''
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || c.name !== '__client' || !c.value) continue
    const domain = String(c.domain ?? '').toLowerCase().replace(/^\./, '')
    if (domain === CAPY_CLERK_HOST) return String(c.value)
    if (domain === CAPY_APP_HOST || domain.endsWith(`.${CAPY_APP_HOST}`)) {
      fallback = String(c.value)
    }
  }
  return fallback
}

export function createCapyLoginController({ env = process.env, proxy, session, onSignedIn } = {}) {
  let active = null

  const cancel = async () => {
    if (!active) return { pending: false, cancelled: false }
    const current = active
    active = null
    current.cancelled = true
    try { current.cdp?.close?.() } catch { /* ignore */ }
    try { await closeBrowser(current.child) } catch { /* ignore */ }
    try { await current.bridge?.close?.() } catch { /* ignore */ }
    return { pending: false, cancelled: true }
  }

  const loginWithCookie = async rawCookie => {
    const cookie = String(rawCookie ?? '').trim().replace(/^__client=/i, '').split(';')[0].trim()
    if (!cookie) throw new Error('请粘贴有效的 __client Cookie')
    if (!proxy.isQualified()) await proxy.testEgress()
    if (!proxy.isQualified()) {
      throw new Error(proxy.status().reason || '请先将本机代理切到 US/CA/GB/AU/NZ/IE 节点后再验证 Cookie')
    }
    const discovered = await session.discoverSession(cookie)
    session.writeStore({ cookie, ...discovered })
    await onSignedIn?.()
    return { ok: true, signedIn: true, accountName: discovered.accountName }
  }

  const startBrowserLogin = async () => {
    if (active?.promise) return active.promise
    const browserPath = findSystemBrowser({ env, preferEdgeOnWin: true })
    if (!browserPath) {
      return { ok: false, error: '未检测到本机 Chrome/Edge/Brave 浏览器，可使用手动粘贴 Cookie 方式登录' }
    }
    if (!proxy.isQualified()) await proxy.testEgress()
    let bridge
    try {
      bridge = await proxy.openBrowserBridge()
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }

    let profileDir = ''
    let child = null
    try {
      profileDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-capy-login-'))
      const args = [
        `--user-data-dir=${profileDir}`,
        '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1',
        ...(!bridge.direct && bridge.port ? [`--proxy-server=127.0.0.1:${bridge.port}`] : []),
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--disable-features=Translate,MediaRouter',
        '--new-window',
        CAPY_ORIGIN,
      ]
      child = spawn(browserPath, args, { stdio: 'ignore' })
    } catch (error) {
      try { await bridge.close() } catch { /* ignore */ }
      if (profileDir) void rm(profileDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: String(error?.message ?? error) }
    }

    let spawnError = null
    child.on('error', err => { spawnError = err })

    const flow = { child, bridge, cdp: null, cancelled: false, promise: null }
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
          pattern: /capy\.ai/i,
          exitMessage: '浏览器启动后立刻退出了',
          timeoutMessage: '浏览器已启动，但未找到可操作的登录页面',
        })
        if (flow.cancelled) return { ok: false, error: '已取消登录' }
        let cdp = await connectCdp(wsUrl)
        flow.cdp = cdp
        const deadline = Date.now() + CAPY_TIMEOUTS.loginTimeoutMs
        while (!flow.cancelled && Date.now() < deadline && isBrowserAlive(child)) {
          if (spawnError) throw spawnError
          if (cdp.isClosed?.()) {
            const pages = await listPageTargets(port)
            if (!pages || pages.length === 0) {
              return { ok: false, error: '浏览器窗口已关闭，登录未完成' }
            }
            const nextPage = pages.find(p => /capy\.ai/i.test(String(p.url ?? ''))) ?? pages[0]
            wsUrl = nextPage.webSocketDebuggerUrl
            cdp = await connectCdp(wsUrl)
            flow.cdp = cdp
          }
          const cookies = await readAllCookies(cdp, { preferStorage: true }).catch(() => [])
          const clientCookie = extractClerkClientCookie(cookies)
          if (clientCookie) {
            try {
              const discovered = await session.discoverSession(clientCookie)
              if (flow.cancelled) return { ok: false, error: '已取消登录' }
              session.writeStore({ cookie: clientCookie, ...discovered })
              await onSignedIn?.()
              return { ok: true, signedIn: true, accountName: discovered.accountName }
            } catch {
              // Not yet active session; keep polling until sign-in completes
            }
          }
          await sleep(1_500)
        }
        if (flow.cancelled) return { ok: false, error: '已取消登录' }
        if (!isBrowserAlive(child)) return { ok: false, error: '浏览器窗口已关闭，登录未完成' }
        return { ok: false, error: '等待登录超时，请重试' }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      } finally {
        if (active === flow) active = null
        try { flow.cdp?.close?.() } catch { /* ignore */ }
        try { await closeBrowser(child) } catch { /* ignore */ }
        try { await bridge.close() } catch { /* ignore */ }
        const cleanTimer = setTimeout(() => { void rm(profileDir, { recursive: true, force: true }).catch(() => {}) }, 3_000)
        cleanTimer.unref?.()
      }
    })()

    return flow.promise
  }

  return {
    startBrowserLogin,
    loginWithCookie,
    cancel,
    isPending: () => active !== null,
    dispose: cancel,
  }
}
