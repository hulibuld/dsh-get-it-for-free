import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { browserCookieSnapshot, serializeJar } from '../doubao/chromecookie.js'
import { resolveDshHome } from '../store.js'
import {
  accountSecret,
  loadStore,
  mintAccountId,
  nicknameOf,
  pickActiveId,
  pickUsableAccount,
  publicAccount,
  sessionIdOf,
  writeStore,
} from './account-store.js'
import { userIdOf } from './login.js'

export const MEEO_WEB_ORIGIN = 'https://meoo.com'

export const MEEO_WEB_DOMAIN_HINT = 'meoo.com'

// 续期票据，两个 `.sig` 是它们的签名（跟着 jar 一起发出去）。实测：把这对删掉之后
export const MEEO_WEB_REQUIRED_COOKIES = ['login_oneday_ticket', 'oneday_sid']

export const MEEO_WEB_APIS = {
  models: '/api/v1/agent/models',
// 形状一模一样，ensure 在应用不存在时回 403，两者都不能当探针。
  userMe: '/api/v1/user/me',
  start: '/api/agent/start',
  stop: '/api/agent/stop',
  query: '/api/agent/query',
  projectList: '/api/v1/project/list',
  projectCreate: '/api/v1/project',
// 余额在 data.userPointInfo.account.availableBalance（实测 65728 积分），
  entitlement: '/api/mc/entitlement/get',
}

export const MEEO_WEB_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 请求超时（毫秒）。模型目录与项目接口都是秒回的东西。
const REQUEST_TIMEOUT_MS = 30_000

export class NeedLoginError extends Error {
  constructor(message = '秒悟网页的登录态失效了（NEED_LOGIN），请重新贴一次 Cookie') {
    super(message)
    this.name = 'NeedLoginError'
    this.code = 'NEED_LOGIN'
  }
}

export function statePath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'meoo-web.json')
}

export function readStored() {
  const account = pickUsableAccount(loadStore())
  if (account === null) return { token: '', cookie: '', savedAt: 0, source: 'user' }
  return {
    token: typeof account.token === 'string' ? account.token : '',
    cookie: typeof account.cookie === 'string' ? account.cookie : '',
    savedAt: Number(account.lastUsedAt) || Number(account.addedAt) || 0,
    source: account.source === 'browser' ? 'browser' : account.source === 'cli' ? 'cli' : 'user',
  }
}

export function writeStored(next) {
  const token = typeof next?.token === 'string' ? next.token.trim() : ''
  const cookie = typeof next?.cookie === 'string' ? next.cookie.trim() : ''
  if (token === '' && cookie === '') {
    clearStored()
    return
  }
  const store = loadStore()
  const active = pickUsableAccount(store)
  const source = next?.source === 'browser' ? 'browser' : next?.source === 'cli' ? 'cli' : 'user'
  if (active === null) {
    const fresh = {
      id: mintAccountId(),
      nickname: '秒悟',
      cookie,
      token,
      source,
      user: null,
      enabled: true,
      addedAt: Date.now(),
      lastUsedAt: Date.now(),
    }
    writeStore({ ...store, accounts: [...store.accounts, fresh], activeAccountId: fresh.id })
    return
  }
  const accounts = store.accounts.map(row => (row.id === active.id
    ? { ...row, cookie, token, source, lastUsedAt: Date.now() }
    : row))
  writeStore({ ...store, accounts, activeAccountId: active.id })
}

export function clearStored() {
  const store = loadStore()
  const active = pickUsableAccount(store)
  if (active === null) return
  const accounts = store.accounts.filter(row => row.id !== active.id)
  writeStore({ ...store, accounts, activeAccountId: pickActiveId(accounts, '') })
}

export function accountList() {
  const store = loadStore()
  const active = pickUsableAccount(store)
  return {
    accounts: store.accounts.map(row => publicAccount(row, active?.id ?? '')),
    activeAccountId: active?.id ?? '',
  }
}

// 判据分两层：cookie 认 `oneday_sid`（`.sig` 会随请求滚动，整串比永远不相等）；
function findDuplicateAccount(store, next) {
  const list = Array.isArray(store?.accounts) ? store.accounts : []
  const sid = sessionIdOf(next?.cookie ?? '')
  const token = typeof next?.token === 'string' ? next.token.trim() : ''
  const userId = typeof next?.userId === 'string' ? next.userId.trim() : ''
  for (const row of list) {
    if (sid !== '' && sessionIdOf(row.cookie ?? '') === sid) return row
    if (token !== '' && typeof row.token === 'string' && row.token.trim() === token) return row
    if (userId !== '' && typeof row.userId === 'string' && row.userId === userId) return row
  }
  return null
}

export function findExistingAccount(store, next) {
  return findDuplicateAccount(store, next)
}

export function accountCapture(input = {}) {
  const cookie = typeof input?.cookie === 'string' ? input.cookie.trim() : ''
  const token = typeof input?.token === 'string' ? input.token.trim() : ''
  if (cookie === '' && token === '') {
    return { ok: false, created: false, error: '登录窗里没读到 meoo.com 的登录态', ...accountList() }
  }
  const store = loadStore()
  const user = input?.user !== null && typeof input?.user === 'object' ? input.user : null
  const userId = typeof input?.userId === 'string' && input.userId.trim() !== ''
    ? input.userId.trim()
    : userIdOf(user)
// 「重登此账号」也靠它指到具体那一行 —— 重新登录会换掉 oneday_sid，靠 sid
  const wantedId = typeof input?.id === 'string' ? input.id.trim() : ''
  const same = (wantedId === '' ? null : store.accounts.find(row => row.id === wantedId) ?? null)
    ?? findDuplicateAccount(store, { cookie, token, userId })
  if (same !== null) {
    const accounts = store.accounts.map(row => (row.id === same.id
      ? {
        ...row,
        cookie: cookie === '' ? row.cookie : cookie,
        token: token === '' ? row.token : token,
        user: user ?? row.user,
        userId: userId === '' ? row.userId : userId,
        source: input?.source === 'browser' ? 'browser' : row.source,
// 重新登录过：之前那条「失效」的红标要摘掉。
        dead: false,
        deadReason: '',
        lastUsedAt: Date.now(),
      }
      : row))
    const written = writeStore({ ...store, accounts, activeAccountId: store.activeAccountId })
    const saved = written.store.accounts.find(row => row.id === same.id) ?? same
    return { ok: written.ok, created: false, account: publicAccount(saved, store.activeAccountId), ...accountList() }
  }
  const fresh = {
// 登录窗已经按这个 id 建好 profile 目录了，这里必须沿用，否则目录与账号对不上。
    id: wantedId === '' ? mintAccountId() : wantedId,
    nickname: typeof input?.nickname === 'string' && input.nickname.trim() !== ''
      ? input.nickname.trim().slice(0, 64)
      : nicknameOf({ user }, '秒悟'),
    cookie,
    token,
    source: input?.source === 'browser' ? 'browser' : 'user',
    user,
    userId,
    enabled: true,
    dead: false,
    deadReason: '',
    addedAt: Date.now(),
    lastUsedAt: 0,
  }
  const written = writeStore({
    ...store,
    accounts: [...store.accounts, fresh],
    activeAccountId: store.accounts.length === 0 ? fresh.id : store.activeAccountId,
  })
  const saved = written.store.accounts.find(row => row.id === fresh.id) ?? fresh
  return { ok: written.ok, created: true, account: publicAccount(saved, written.store.activeAccountId), ...accountList() }
}

export function markAccountDead(accountId, state = {}) {
  const id = typeof accountId === 'string' ? accountId.trim() : ''
  if (id === '') return { ok: false, error: '没有这条账号', ...accountList() }
  const store = loadStore()
  if (!store.accounts.some(row => row.id === id)) return { ok: false, error: '没有这条账号', ...accountList() }
  const dead = state?.dead === true
  const reason = dead ? String(state?.reason ?? '').trim().slice(0, 160) : ''
  const accounts = store.accounts.map(row => (row.id === id ? { ...row, dead, deadReason: reason } : row))
  const written = writeStore({ ...store, accounts, activeAccountId: store.activeAccountId })
  return { ok: written.ok, ...accountList() }
}

export function accountCreate(input = {}) {
  const parsed = parsePasted(input?.text)
  if (parsed.token === '' && parsed.cookie === '') {
    return { ok: false, error: '没读到内容：贴 meoo.com 的 Cookie（形如 `k=v; k2=v2`）或一个 access token。', ...accountList() }
  }
  const store = loadStore()
  const same = findDuplicateAccount(store, { cookie: parsed.cookie, token: parsed.token })
  if (same !== null) {
    return { ok: false, duplicate: same.id, error: '这份登录态已经是账号「' + nicknameOf(same) + '」了', ...accountList() }
  }
  const fresh = {
    id: mintAccountId(),
    nickname: typeof input?.nickname === 'string' && input.nickname.trim() !== '' ? input.nickname.trim() : '秒悟',
    cookie: parsed.cookie,
    token: parsed.token,
    source: input?.source === 'cli' ? 'cli' : 'user',
    user: input?.user ?? null,
    enabled: true,
    addedAt: Date.now(),
    lastUsedAt: 0,
  }
  const written = writeStore({ ...store, accounts: [...store.accounts, fresh], activeAccountId: fresh.id })
  const saved = written.store.accounts.find(row => row.id === fresh.id) ?? fresh
  return { ok: written.ok, account: publicAccount(saved, fresh.id), ...accountList() }
}

export function accountUse(accountId) {
  const id = typeof accountId === 'string' ? accountId.trim() : ''
  const store = loadStore()
  const row = store.accounts.find(entry => entry.id === id)
  if (row === undefined) return { ok: false, error: '没有这条账号', ...accountList() }
  if (row.enabled === false) return { ok: false, error: '这条账号已停用，先启用再切换', ...accountList() }
  const accounts = store.accounts.map(entry => (entry.id === id ? { ...entry, lastUsedAt: Date.now() } : entry))
  writeStore({ ...store, accounts, activeAccountId: id })
  return { ok: true, ...accountList() }
}

export function accountUpdate(input = {}) {
  const id = typeof input?.accountId === 'string' ? input.accountId.trim() : ''
  const store = loadStore()
  const row = store.accounts.find(entry => entry.id === id)
  if (row === undefined) return { ok: false, error: '没有这条账号', ...accountList() }
  const patch = input?.patch !== null && typeof input?.patch === 'object' ? input.patch : {}
  const next = { ...row }
  if (typeof patch.nickname === 'string' && patch.nickname.trim() !== '') next.nickname = patch.nickname.trim().slice(0, 64)
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  const accounts = store.accounts.map(entry => (entry.id === id ? next : entry))
  writeStore({ ...store, accounts, activeAccountId: pickActiveId(accounts, store.activeAccountId) })
  return { ok: true, ...accountList() }
}

export function accountDelete(accountId) {
  const id = typeof accountId === 'string' ? accountId.trim() : ''
  const store = loadStore()
  if (!store.accounts.some(entry => entry.id === id)) return { ok: false, error: '没有这条账号', ...accountList() }
  const accounts = store.accounts.filter(entry => entry.id !== id)
  writeStore({ ...store, accounts, activeAccountId: pickActiveId(accounts, store.activeAccountId === id ? '' : store.activeAccountId) })
  return { ok: true, ...accountList() }
}

export function rememberAccountUser(accountId, user) {
  const id = typeof accountId === 'string' ? accountId.trim() : ''
  if (id === '' || user === null || typeof user !== 'object') return
  const store = loadStore()
  const row = store.accounts.find(entry => entry.id === id)
  if (row === undefined) return
  const nickname = typeof user.username === 'string' && user.username.trim() !== ''
    ? user.username.trim().slice(0, 64)
    : row.nickname
  const accounts = store.accounts.map(entry => (entry.id === id ? { ...entry, user, nickname } : entry))
  writeStore({ ...store, accounts, activeAccountId: store.activeAccountId })
}

export function readCliAccessToken() {
  try {
    const file = path.join(os.homedir(), '.meoo', 'credentials.json')
    const body = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const value of [body?.accessToken, body?.tokens?.accessToken, body?.credentials?.accessToken]) {
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    return ''
  } catch {
    return ''
  }
}

export function parsePasted(text) {
  const raw = String(text ?? '').replace(/[\r\n]+/g, ' ').trim().replace(/^cookie:\s*/i, '')
  if (raw === '') return { token: '', cookie: '' }
  if (/^bearer\s+/i.test(raw)) return { token: raw.replace(/^bearer\s+/i, '').trim(), cookie: '' }
  if (raw.includes('=')) {
    const parts = raw.split(';').map(part => part.trim()).filter(part => part !== '' && part.includes('='))
    return { token: '', cookie: parts.join('; ') }
  }
  return { token: raw, cookie: '' }
}

export function resolveSecret() {
  const account = pickUsableAccount(loadStore())
  const secret = accountSecret(account)
  if (secret !== null) {
    return {
      kind: secret.kind,
      value: secret.value,
      source: secret.source === 'browser' ? 'browser' : secret.source === 'cli' ? 'cli' : 'stored',
      accountId: secret.accountId,
    }
  }
  const cli = readCliAccessToken()
  if (cli !== '') return { kind: 'token', value: cli, source: 'cli', accountId: '' }
  return null
}

const MEEO_WEB_TOKEN_COOKIES = [
  'oneday_sid',
  'oneday_sid.sig',
  'login_oneday_ticket',
  'login_oneday_ticket.sig',
]

function cookiePairs(header) {
  const jar = new Map()
  for (const part of String(header ?? '').split(';')) {
    const row = part.trim()
    if (row === '') continue
    const index = row.indexOf('=')
    if (index <= 0) continue
    jar.set(row.slice(0, index), row.slice(index + 1))
  }
  return jar
}

export function mergeBrowserCookie(stored, snapshot) {
  const text = String(stored ?? '').trim()
  if (snapshot === null || snapshot === undefined || snapshot.jar === undefined) {
    return { cookieHeader: text, changed: false, reason: 'no-browser' }
  }
  if (text === '') return { cookieHeader: serializeJar(snapshot.jar), changed: true, reason: 'no-stored' }
  const current = cookiePairs(text)
  const stale = MEEO_WEB_TOKEN_COOKIES.some(name => snapshot.jar.has(name) && current.get(name) !== snapshot.jar.get(name))
  if (!stale) return { cookieHeader: text, changed: false, reason: 'stored-is-fresh' }
  const next = new Map(current)
  for (const name of MEEO_WEB_TOKEN_COOKIES) {
    if (snapshot.jar.has(name)) next.set(name, snapshot.jar.get(name))
  }
  return { cookieHeader: serializeJar(next), changed: true, reason: 'browser-newer' }
}

// 都只是「没捞到」，不能因此让渠道卡片变成 error。
export async function adoptBrowserCookie({ force = false } = {}) {
  const stored = readStored()
  const preferSessionId = sessionIdOf(stored.cookie)
  let snapshot = null
  try {
    snapshot = await browserCookieSnapshot({
      domainHint: MEEO_WEB_DOMAIN_HINT,
      requireCookies: MEEO_WEB_REQUIRED_COOKIES,
      sessionCookie: 'oneday_sid',
      preferSessionId,
    })
  } catch {
    return { adopted: false, reason: 'browser-read-failed' }
  }
  if (snapshot === null) return { adopted: false, reason: 'no-browser-cookie' }
// 或走登录窗重登，也不能悄悄把账号换成浏览器里那个。
  const candidates = Array.isArray(snapshot.candidates) ? snapshot.candidates : []
  if (preferSessionId !== '' && snapshot.jar.get('oneday_sid') !== preferSessionId) {
    const onlyOne = stored.source === 'browser' && candidates.length === 1
    if (!onlyOne) return { adopted: false, reason: 'no-matching-profile' }
  }
  const merged = mergeBrowserCookie(stored.cookie, snapshot)
// force：文件里那份被上游判死了。此时「浏览器和文件里看起来一样」不能当作
  if (!merged.changed && force !== true) return { adopted: false, reason: merged.reason }
  const cookieHeader = force === true ? serializeJar(snapshot.jar) : merged.cookieHeader
  const reason = force === true ? 'forced-resync' : merged.reason
  try {
    writeStored({ token: stored.token, cookie: cookieHeader, source: 'browser' })
  } catch {
    return { adopted: false, reason: 'write-failed' }
  }
  return { adopted: true, reason, browser: snapshot.browser, profile: snapshot.profile }
}

export function describeSecret(secret) {
  if (secret === null || secret === undefined) return null
  return {
    kind: secret.kind,
    source: secret.source,
    length: secret.value.length,
    head: secret.value.slice(0, 4),
  }
}

export function modelRows(body) {
  const found = findModelArray(body, 0)
  if (found === null) return []
  const rows = []
  const seen = new Set()
  for (const row of found) {
    if (row === null || typeof row !== 'object') continue
    const id = pickString(row, ['id', 'model', 'modelId', 'model_id', 'key', 'name'])
    if (id === '') continue
    if (seen.has(id)) continue
    seen.add(id)
    const name = pickString(row, ['name', 'displayName', 'display_name', 'label', 'title'])
    rows.push({ id, name: name === '' ? id : name })
  }
  return rows
}

function findModelArray(value, depth) {
  if (depth > 4 || value === null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    const looksLikeRows = value.length === 0 || value.some(row => row !== null && typeof row === 'object'
      && pickString(row, ['id', 'model', 'modelId', 'model_id', 'key', 'name']) !== '')
    return looksLikeRows ? value : null
  }
  for (const key of ['models', 'data', 'result', 'list', 'items', 'rows']) {
    const inner = value[key]
    if (inner === undefined) continue
    const found = findModelArray(inner, depth + 1)
    if (found !== null) return found
  }
  return null
}

function pickString(row, keys) {
  for (const key of keys) {
    const value = row?.[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

export function projectIdOf(body) {
  const queue = [{ value: body, depth: 0 }]
  while (queue.length > 0) {
    const { value, depth } = queue.shift()
    if (depth > 4 || value === null || typeof value !== 'object') continue
    if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, depth: depth + 1 })
      continue
    }
// 全都要这个短串。数字 id（"541309"）传过去一律回 403 应用不存在，实测。
    for (const key of ['url_id', 'urlId', 'urlID']) {
      const id = value[key]
      if (typeof id === 'string' && id.trim() !== '') return id.trim()
    }
    for (const key of ['data', 'result', 'project', 'projects', 'list']) {
      if (value[key] !== undefined) queue.push({ value: value[key], depth: depth + 1 })
    }
  }
  return ''
}

export function quotaOf(body) {
  const data = body?.data
  if (data === null || data === undefined || typeof data !== 'object') {
    throw new Error('秒悟没有返回额度数据（/api/mc/entitlement/get 的形状变了）')
  }
  const point = data.userPointInfo?.account ?? null
  const benefits = Array.isArray(data.benefits) ? data.benefits : []
  const credit = benefits.find(row => row?.typeCode === 'model_credits') ?? null
  const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  let remaining = num(point?.availableBalance)
  if (remaining === null) {
    const quota = num(credit?.quota)
    if (quota === null) throw new Error('秒悟的额度响应里没有可用数字（userPointInfo / benefits 都认不出来）')
    remaining = quota - (num(credit?.used) ?? 0)
  }
  const ended = Date.parse(String(data.activatedEndTime ?? ''))
  const expiresAt = Number.isFinite(ended) && new Date(ended).getFullYear() < 9000 ? ended : 0
  return {
    remaining,
    total: num(point?.totalGranted) ?? num(credit?.quota) ?? remaining,
    used: num(point?.totalConsumed) ?? num(credit?.used) ?? 0,
    frozen: num(point?.frozenBalance) ?? 0,
    unit: '积分',
    planCode: typeof data.planCode === 'string' ? data.planCode : '',
    planName: typeof data.planName === 'string' ? data.planName : '',
    expiresAt,
    at: Date.now(),
  }
}

function findTaskId(body, depth = 0) {
  if (body === null || typeof body !== 'object' || depth > 2) return ''
  for (const key of ['taskId', 'task_id']) {
    const value = body[key]
    if (typeof value === 'string' && value !== '') return value
  }
  for (const key of ['data', 'result', 'task']) {
    const found = findTaskId(body[key], depth + 1)
    if (found !== '') return found
  }
  return ''
}

export class MeooWebSession {
  #secret
  #origin
  #fetchImpl
  #projectId
  #knownTaskIds = new Set()
  #roundTaskId = ''
  constructor(options = {}) {
    this.#secret = options.secret ?? null
    this.#origin = typeof options.origin === 'string' && options.origin !== '' ? options.origin.replace(/\/+$/, '') : MEEO_WEB_ORIGIN
    this.#fetchImpl = options.fetch ?? globalThis.fetch
    this.#projectId = ''
  }
  get signedIn() {
    return this.#secret !== null
  }
  get secret() {
    return this.#secret
  }
  get projectId() {
    return this.#projectId
  }
  get knownTaskIds() {
    return [...this.#knownTaskIds]
  }

// provider 必须用它**精确锚定**本轮帧。不能用「不在 knownTaskIds 里的第一个」：
  get roundTaskId() {
    return this.#roundTaskId
  }
  #headers(extra, hasBody) {
    const headers = {
      'user-agent': MEEO_WEB_USER_AGENT,
      accept: 'application/json',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      origin: this.#origin,
      referer: `${this.#origin}/`,
      ...extra,
    }
    if (hasBody) headers['content-type'] = 'application/json'
    if (this.#secret?.kind === 'cookie') headers.cookie = this.#secret.value
    else if (this.#secret?.kind === 'token') headers.authorization = `Bearer ${this.#secret.value}`
    return headers
  }
  async request(pathOrUrl, options = {}) {
    if (this.#secret === null) throw new NeedLoginError()
    const url = /^https?:/i.test(pathOrUrl) ? pathOrUrl : `${this.#origin}${pathOrUrl}`
    const method = String(options.method ?? 'GET').toUpperCase()
    const hasBody = options.body !== undefined
    const body = hasBody ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)) : undefined
    const controller = new AbortController()
// 一个请求一个 deadline：卡住的连接不能让整轮对话永远停在「思考中」。
    const timer = setTimeout(() => controller.abort(new Error('秒悟网页请求超时')), options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    const outer = options.signal
    const relay = () => controller.abort(outer?.reason)
    if (outer !== undefined) {
      if (outer.aborted === true) controller.abort(outer.reason)
      else outer.addEventListener('abort', relay, { once: true })
    }
    try {
      return await this.#fetchImpl(url, {
        method,
        headers: this.#headers(options.headers ?? {}, hasBody),
        body,
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
      if (outer !== undefined && typeof outer.removeEventListener === 'function') outer.removeEventListener('abort', relay)
    }
  }
  async json(pathOrUrl, options = {}) {
    const response = await this.request(pathOrUrl, options)
    const text = await response.text()
    const contentType = String(response.headers?.get?.('content-type') ?? '')
    const trimmed = text.trim()
    if (response.status === 401 || /NEED_LOGIN|LOGIN_INVALID/.test(trimmed)) {
      throw new NeedLoginError(`秒悟网页拒绝了这份凭据（HTTP ${response.status} NEED_LOGIN），请重新贴一次 Cookie`)
    }
    if (contentType.includes('text/html') || trimmed.startsWith('<')) {
      const trace = response.headers?.get?.('x-meoo-trace-id') ?? response.headers?.get?.('eagleeye-traceid') ?? ''
      const looksWaf = /waf|punish|rgv587|x5sec|captcha|access\s+denied|forbidden|blocked|eagleeye|aliyun/i.test(trimmed)
      const looksLogin = /login|signin|passport|oauth|login_oneday/i.test(trimmed)
      if (looksWaf || !looksLogin) {
        throw new Error(`秒悟返回了 WAF/拦截网页而非 JSON（HTTP ${response.status}，content-type=${contentType || 'html'}${trace ? `，trace=${trace}` : ''}），不会误判为账号失效`)
      }
      throw new NeedLoginError('秒悟返回的是登录跳转页而不是接口数据（登录态已失效），请重新贴一次 Cookie')
    }
    if (response.ok !== true) {
      throw new Error(`秒悟接口 HTTP ${response.status}${trimmed === '' ? '' : `：${trimmed.slice(0, 160)}`}`)
    }
    if (trimmed === '') return undefined
    try {
      return JSON.parse(trimmed)
    } catch {
      throw new Error(`秒悟返回了不是 JSON 的东西（HTTP ${response.status}）：${trimmed.slice(0, 160)}`)
    }
  }
  async models(options = {}) {
    const body = await this.json(MEEO_WEB_APIS.models, { signal: options.signal })
    return modelRows(body)
  }
  async quota(options = {}) {
    const body = await this.json(MEEO_WEB_APIS.entitlement, { signal: options.signal, timeoutMs: 15_000 })
    return quotaOf(body)
  }

// 列得出 16 个模型。项目列表同样是软的（实测匿名也回 200，形状一模一样），也
  async probeAuth(options = {}) {
    let body
    try {
      body = await this.json(MEEO_WEB_APIS.userMe, { signal: options.signal, timeoutMs: 15_000 })
    } catch (error) {
      if (error instanceof NeedLoginError) throw error
// 不是鉴权问题（边缘 404、限流、超时……）：这次探不明白，别拿它判死刑。
      return null
    }
// —— 状态码看不出来，只能看形状。这才是真正的「凭据还能不能用」。
    const user = body?.data
    if (user === null || user === undefined || typeof user !== 'object') {
      throw new NeedLoginError('秒悟网页的登录态失效了（/api/v1/user/me 回的是未登录），请重新贴一次 Cookie')
    }
    return user
  }
  async ensureProject(options = {}) {
    if (this.#projectId !== '') return this.#projectId
    let listed
    try {
      listed = await this.json(MEEO_WEB_APIS.projectList, { signal: options.signal })
    } catch (error) {
      if (error instanceof NeedLoginError) throw error
      listed = undefined
    }
    const existing = projectIdOf(listed)
    if (existing !== '') {
      this.#projectId = existing
      return existing
    }
    const created = await this.json(MEEO_WEB_APIS.projectCreate, {
      method: 'POST',
      body: { name: 'DSH' },
      signal: options.signal,
    })
    const id = projectIdOf(created)
    if (id === '') throw new Error('秒悟：拿不到 projectId（/api/v1/project 没回 url_id），这条通道暂时发不出消息')
    this.#projectId = id
    return id
  }

// 顺序：先把 `query` 的流挂上，再 POST `start`。两种顺序实测都可用（2026-11-20
  async openChat(options = {}) {
    const projectId = await this.ensureProject({ signal: options.signal })
    const queryUrl = `${MEEO_WEB_APIS.query}?projectId=${encodeURIComponent(projectId)}`

// 新一轮：上一轮的 taskId 必须先清掉，否则 start 没给 id 时 provider 会拿旧值锚定。
    this.#roundTaskId = ''
    const controller = new AbortController()
    const relay = () => controller.abort(options.signal?.reason)
    if (options.signal !== undefined) {
      if (options.signal.aborted === true) controller.abort(options.signal.reason)
      else options.signal.addEventListener('abort', relay, { once: true })
    }
    const queryPromise = this.request(queryUrl, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    })
    try {
      const started = await this.json(MEEO_WEB_APIS.start, {
        method: 'POST',
        body: {
          projectId,
          model: options.model,
          message: options.message,
          mode: 'chat',
// 网页把模型同时塞进 extraParams.llmMode：只给 model 时上游会回默认模型。
          extraParams: { llmMode: options.model },
        },
        signal: controller.signal,
      })
      const startedTask = findTaskId(started)
      if (startedTask !== '') {
        this.#roundTaskId = startedTask
        this.#knownTaskIds.add(startedTask)
      }
    } catch (error) {
      controller.abort(error)
      try { await queryPromise } catch { /* 已经在收尾了 */ }
      throw error
    }
    const response = await queryPromise
    if (response.ok !== true) {
      const text = await response.text().catch(() => '')
      if (response.status === 401 || /NEED_LOGIN|LOGIN_INVALID/.test(text)) {
        throw new NeedLoginError(`秒悟的事件流拒绝了这份凭据（HTTP ${response.status} NEED_LOGIN）`)
      }
      throw new Error(`秒悟的事件流没有建立（HTTP ${response.status}）：${text.slice(0, 160)}`)
    }
    const contentType = String(response.headers?.get?.('content-type') ?? '')
    if (!contentType.includes('text/event-stream')) {
      const text = await response.text().catch(() => '')
      throw new Error(`秒悟没有给事件流（content-type=${contentType || '空'}）：${text.slice(0, 160)}`)
    }
    return response
  }
  async stop(signal) {
    if (this.#projectId === '') return
    try {
      const response = await this.request(MEEO_WEB_APIS.stop, {
        method: 'POST',
        body: { projectId: this.#projectId },
        signal,
        timeoutMs: 8_000,
      })
      await response.arrayBuffer().catch(() => {})
    } catch { /* 用户已经不要这一轮了，停不掉也无所谓 */ }
  }
  describe() {
    return { signedIn: this.signedIn, origin: this.#origin, projectId: this.#projectId, secret: describeSecret(this.#secret) }
  }
}