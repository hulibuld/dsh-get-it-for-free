import { CookieJar, domainMatches } from './cookie-jar.js'

export const MIMO_SERVER = 'https://mimo-server-cn.xiaomimimo.com'

export const XIAOMI_ACCOUNT = 'https://account.xiaomi.com'

export const MIMO_USER_AGENT = 'MiClaw/1.0'

const SERVER_HOST = new URL(MIMO_SERVER).hostname

const PASSPORT_HOST = new URL(XIAOMI_ACCOUNT).hostname

const SERVICE_TOKEN_TTL_MS = 10 * 60 * 1000

const MAX_HOPS = 6

const MINT_TIMEOUT_MS = 15_000

const ALLOWED_REDIRECT_PROTOCOLS = new Set(['http:', 'https:'])

export class MiMoSession {
  #jar
  #fetchImpl
  #mintedAtMs
  #minting
  constructor(options = {}) {
    this.#jar = options.jar ?? new CookieJar()
    this.#fetchImpl = options.fetch ?? globalThis.fetch
    this.#mintedAtMs = undefined
    this.#minting = undefined
  }
  get jar() {
    return this.#jar
  }
  #cookieForServer(name) {
    let best
    let bestLen = -1
    for (const domain of this.#jar.domains()) {
      if (!domainMatches(domain, SERVER_HOST)) continue
      const value = this.#jar.get(domain, name)
      if (value === undefined) continue
      if (domain.length > bestLen) {
        best = value
        bestLen = domain.length
      }
    }
    return best
  }
  serviceToken() {
    return this.#cookieForServer('serviceToken')
  }
  hasPassport() {
    for (const domain of this.#jar.domains()) {
      if (!domainMatches(domain, PASSPORT_HOST)) continue
      const value = this.#jar.get(domain, 'passToken')
      if (typeof value === 'string' && value.length > 0) return true
    }
    return false
  }
  needsRenewal() {
    const token = this.serviceToken()
    if (token === undefined) return true
    if (this.#mintedAtMs === undefined) return true
    return Date.now() - this.#mintedAtMs > SERVICE_TOKEN_TTL_MS
  }
  async request(url, init = {}) {
    const headers = { 'User-Agent': MIMO_USER_AGENT, ...(init.headers ?? {}) }
    const cookie = this.#jar.headerFor(url)
    if (cookie.length > 0) headers.Cookie = cookie
    const response = await this.#fetchImpl(url, { ...init, headers, redirect: 'manual' })
    this.#jar.absorb(response.headers, new URL(url).hostname)
    return response
  }
  async ensureSession() {
    const existing = this.serviceToken()
    if (existing !== undefined && !this.needsRenewal()) return existing
    if (this.#minting !== undefined) return this.#minting
    this.#minting = this.#mint().finally(() => {
      this.#minting = undefined
    })
    return this.#minting
  }
  #clearServiceToken() {
    for (const domain of this.#jar.domains()) {
      if (domainMatches(domain, SERVER_HOST)) this.#jar.set(domain, 'serviceToken', '')
    }
    this.#mintedAtMs = undefined
  }
  async #mint() {
    this.#clearServiceToken()
    const deadline = Date.now() + MINT_TIMEOUT_MS
    let url = `${MIMO_SERVER}/api/user/xiaomi/me`
    let lastStatus = 0
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      const controller = new AbortController()
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error('MiMo session mint timed out'))
          reject(new Error('MiMo session mint timed out'))
        }, remaining)
      })
      let response
      try {
        response = await Promise.race([
          this.request(url, {
            headers: { Accept: 'text/html,application/json,*/*;q=0.8' },
            signal: controller.signal,
          }),
          timeout,
        ])
      } catch (error) {
        if (Date.now() >= deadline) break
        throw error
      } finally {
        clearTimeout(timer)
      }
      lastStatus = response.status
      const token = this.serviceToken()
      if (token !== undefined && token.length > 0) {
        this.#mintedAtMs = Date.now()
        return token
      }
      const location = response.headers.get('location')
      if (location === null || location.length === 0) {
        try {
          await response.arrayBuffer()
        } catch {}
        break
      }
      const next = new URL(location, url)
      if (!ALLOWED_REDIRECT_PROTOCOLS.has(next.protocol)) break
      url = next.toString()
    }
    throw new Error(
      'MiMo 会话建立失败：未取得 serviceToken。' +
        `最后一次响应 HTTP ${lastStatus}。` +
        '若持续失败，请重新登录（login）或在桌面端重新登录。',
    )
  }
  async chatStream(body, signal) {
    const send = async () => {
      await this.ensureSession()
      return this.request(`${MIMO_SERVER}/api/route/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        body,
        signal,
      })
    }
    let response = await send()
    if (response.status === 401 || response.status === 403) {
      this.#clearServiceToken()
      try {
        await response.arrayBuffer()
      } catch {}
      response = await send()
    }
    return response
  }
  describe() {
    const token = this.serviceToken()
    return {
      hasServiceToken: token !== undefined && token.length > 0,
      tokenAgeMs: this.#mintedAtMs === undefined ? undefined : Date.now() - this.#mintedAtMs,
      cookies: this.#jar.describe(),
    }
  }
}