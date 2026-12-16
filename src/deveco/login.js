// DevEco Code 的浏览器授权：本机起一个回环回调口，等浏览器把 tempToken 送回来，
// 换长期 jwtToken，再用它换一次 30 分钟的 access token。
//
// 三件事都不要省：
//   1. code 必须等于本进程生成的 secret —— 否则别人的页面也能往这个口塞 token；
//   2. siteId 只认 "1"（中国区），别的区换到了也发不出请求；
//   3. 换完立刻校验一次 JWT —— 换到一根坏 token 却显示「已登录」，用户只会以为插件坏了。

import crypto from 'node:crypto'
import http from 'node:http'

import {
  ACCESS_TOKEN_TTL_MS,
  BROWSER_UA,
  CALLBACK_PORTS,
  DEVECO_APP_ID,
  ENDPOINTS,
  LOGIN_TIMEOUT_MS,
  REGION_ACCOUNT_MESSAGE,
} from './config.js'
import { validJwt } from './store.js'

const CALLBACK_PATH = '/callback'

const AUTH_TIMEOUT_MS = 20_000

function hexSecret() {
  return crypto.randomBytes(16).toString('hex')
}

function parseJwt(token) {
  if (!validJwt(token)) return null
  const part = token.split('.')[1]
  const padded = part.replace(/-/g, '+').replace(/_/g, '/')
  const json = Buffer.from(padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), '='), 'base64').toString('utf8')
  try {
    const parsed = JSON.parse(json)
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function identityOf(token) {
  const payload = parseJwt(token)
  if (payload === null) return null
  return {
    userId: typeof payload.userId === 'string' ? payload.userId : '',
    userName: typeof payload.userName === 'string' ? payload.userName : '',
    nationalCode: typeof payload.nationalCode === 'string' ? payload.nationalCode.trim().toUpperCase() : '',
    expiresAt: typeof payload.exp === 'number' ? payload.exp * 1000 : 0,
  }
}

function jwtExpired(token) {
  const identity = identityOf(token)
  return identity !== null && identity.expiresAt > 0 && Date.now() >= identity.expiresAt
}

function realNameOf(value) {
  if (typeof value === 'boolean') return value
  return value === 'true'
}

async function readJsonResponse(response) {
  const contentType = String(response.headers.get('content-type') ?? '').toLowerCase()
  const body = (await response.text()).trim()
  if (contentType.includes('html') || /^\s*<(!doctype|html)/i.test(body)) {
    throw new Error('授权接口返回了 HTML 而不是 JSON：中间被网关或代理的错误页截住了')
  }
  try {
    return JSON.parse(body)
  } catch {
    throw new Error(`授权接口的响应不是 JSON：${body.slice(0, 200)}`)
  }
}

async function postCheck(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`授权接口返回 HTTP ${response.status}`)
  return readJsonResponse(response)
}

// ---------------------------------------------------------------------------
// 回环回调服务器
// ---------------------------------------------------------------------------

function listenOn(port, secret, resolveCallback) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      req.on('error', () => {})
      res.on('error', () => {})
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end('Not Found')
        return
      }
      const done = body => {
        const code = body.get('code')
        if (code !== secret) {
          // 不是本进程发起的授权：静默丢弃，别给对面任何反馈。
          res.writeHead(400).end('Bad Request')
          return
        }
        const quit = body.get('quit')
        if (quit === 'true' || quit === 'access_denied') {
          res.writeHead(302, { Location: ENDPOINTS.loginFailed }).end()
          resolveCallback({ ok: false, cancelled: true, error: '你在授权页里取消了登录' })
          return
        }
        const tempToken = body.get('tempToken')
        const siteId = body.get('siteId')
        if (typeof tempToken !== 'string' || tempToken === '' || typeof siteId !== 'string') {
          res.writeHead(302, { Location: ENDPOINTS.loginFailed }).end()
          resolveCallback({ ok: false, error: '授权回包里没有 tempToken' })
          return
        }
        res.writeHead(302, { Location: ENDPOINTS.loginSuccess }).end()
        resolveCallback({ ok: true, tempToken, siteId })
      }
      if (req.method === 'POST') {
        let raw = ''
        req.on('data', chunk => { raw += chunk.toString() })
        req.on('end', () => done(new URLSearchParams(raw.trim() === '' ? url.search : raw)))
        return
      }
      done(url.searchParams)
    })
    server.on('error', error => reject(error))
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

// ---------------------------------------------------------------------------
// 登录服务
// ---------------------------------------------------------------------------

export function createLoginService() {
  async function pickServer(secret, resolveCallback) {
    for (const port of CALLBACK_PORTS) {
      try {
        const server = await listenOn(port, secret, resolveCallback)
        return { server, port }
      } catch (error) {
        if (error?.code === 'EADDRINUSE' || error?.code === 'EACCES') continue
        throw error
      }
    }
    throw new Error('授权回调要用的几个回环端口都被占着，先关掉其它 DevEco 授权窗口再试')
  }

  async function exchange(tempToken) {
    const url = new URL(ENDPOINTS.tempTokenCheck)
    url.searchParams.set('tempToken', tempToken.split('&')[0])
    url.searchParams.set('site', 'CN')
    url.searchParams.set('version', '1.0.0')
    url.searchParams.set('appid', DEVECO_APP_ID)
    const response = await fetch(url, {
      headers: { 'user-agent': BROWSER_UA, 'accept-language': 'zh-CN' },
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`换长期令牌失败：HTTP ${response.status}`)
    const jwt = (await response.text()).trim()
    if (!validJwt(jwt)) throw new Error('换回来的长期令牌格式不对')
    return jwt
  }

  async function inspect(jwt) {
    const token = await postCheck(ENDPOINTS.jwtCheck, {
      refresh: 'false', jwtToken: jwt, 'user-agent': BROWSER_UA, 'accept-language': 'zh-CN',
    })
    if (token?.status !== true || token?.userInfo === undefined || token?.userInfo === null) {
      throw new Error('校验长期令牌失败：授权接口没给出用户信息')
    }
    return token.userInfo
  }

  async function refresh(jwt) {
    if (!validJwt(jwt)) return null
    if (jwtExpired(jwt)) return null
    try {
      const token = await postCheck(ENDPOINTS.jwtCheck, {
        refresh: 'true', jwtToken: jwt, 'user-agent': BROWSER_UA, 'accept-language': 'zh-CN',
      })
      if (token?.status !== true || token?.userInfo === undefined || token?.userInfo === null) return null
      return {
        accessToken: String(token.userInfo.accessToken ?? ''),
        refreshToken: String(token.userInfo.refreshToken ?? ''),
        realName: realNameOf(token.userInfo.realName),
        expiresAt: Date.now() + ACCESS_TOKEN_TTL_MS,
      }
    } catch {
      return null
    }
  }

  // 返回 { url, result }：url 一拿到就能交给界面打开，result 是整条授权的结局。
  // 拆成两段是因为等回调最长十分钟 —— 让调用方同步等，看起来就是「点了没反应」。
  let activeCancel = null

  function begin() {
    const secret = hexSecret()
    let settle
    let settled = false
    const callback = new Promise(resolve => { settle = resolve })
    const onCallback = value => {
      if (settled) return
      settled = true
      activeCancel = null
      settle(value)
    }
    const opened = (async () => {
      const { server, port } = await pickServer(secret, onCallback)
      activeCancel = () => onCallback({ ok: false, cancelled: true, error: '取消这次登录' })
      const timer = setTimeout(
        () => onCallback({ ok: false, cancelled: true, error: '授权页停留太久，这次登录按超时处理' }),
        LOGIN_TIMEOUT_MS,
      )
      timer.unref?.()
      const url = new URL(ENDPOINTS.loginPage)
      url.searchParams.set('port', String(port))
      url.searchParams.set('appid', DEVECO_APP_ID)
      url.searchParams.set('code', secret)
      const result = (async () => {
        try {
          const back = await callback
          if (back.ok !== true) return { ok: false, cancelled: back.cancelled === true, error: back.error }
          if (back.siteId !== '1') return { ok: false, error: REGION_ACCOUNT_MESSAGE }
          const jwt = await exchange(back.tempToken)
          const userInfo = await inspect(jwt)
          const identity = identityOf(jwt)
          const countryCode = identity?.nationalCode !== undefined && identity.nationalCode !== ''
            ? identity.nationalCode
            : 'CN'
          if (countryCode !== 'CN') return { ok: false, error: REGION_ACCOUNT_MESSAGE }
          return {
            ok: true,
            account: {
              jwtToken: jwt,
              userId: identity?.userId ?? String(userInfo.userId ?? ''),
              name: identity?.userName !== undefined && identity.userName !== ''
                ? identity.userName
                : String(userInfo.userName ?? 'DevEco'),
              countryCode,
              realName: realNameOf(userInfo.realName),
              accessToken: String(userInfo.accessToken ?? ''),
              refreshToken: String(userInfo.refreshToken ?? ''),
            },
          }
        } finally {
          clearTimeout(timer)
          try { server.close() } catch { /* 已经关了 */ }
        }
      })()
      return { url: url.href, result }
    })()
    return opened
  }

  function cancel() {
    if (activeCancel !== null) activeCancel()
  }

  return { begin, cancel, refresh, identityOf }
}
