// 3. 本文件 —— adapter 契约 + 卡片的 status/login/logout/models。

import fs from 'node:fs'
import path from 'node:path'

import { createChannel } from '../channel.js'
import { toChatMessages } from '../messages.js'
import { resolveDshHome } from '../store.js'
import { finishReason, readStream } from '../stream.js'
import {
  MeooWebSession,
  MEEO_WEB_REQUIRED_COOKIES,
  MEEO_WEB_USER_AGENT,
  NeedLoginError,
  accountCapture,
  accountCreate,
  accountDelete,
  accountList,
  accountUpdate,
  accountUse,
  adoptBrowserCookie,
  describeSecret,
  markAccountDead,
  modelRows,
  parsePasted,
  readStored,
  rememberAccountUser,
  resolveSecret,
  findExistingAccount,
  writeStored,
} from './session.js'
import {
  collectViaBrowser,
  findSystemBrowser,
  migrateProfile,
  probeMeooUser,
  profileDirFor,
  resetProfile,
  stagingProfileDir,
} from './login.js'
import { MeooSseTranslator, sseEvents } from './sse.js'
import { accountSecret, loadStore, mintAccountId, nicknameOf, pickUsableAccount } from './account-store.js'
import {
  AGENT_BASE,
  CLI_HEADERS,
  chunkOf,
  createAgentClient,
  pickRoute,
  readApiKey,
  reduceText,
  sseFrames,
  translateAgentEvent,
} from './agent.js'

export const MEEO_WEB_PROVIDER = 'meoo-web'
export const MEEO_WEB_DISPLAY_NAME = '秒悟 · 网页版'

const SOURCE_LABELS = {
  browser: '本机浏览器登录态',
  cli: 'CLI 登录态',
  stored: '手动凭据',
}

export const MEEO_WEB_CONTEXT_WINDOW = 200_000

// 单轮输出上限。
export const MEEO_WEB_MAX_OUTPUT_TOKENS = 8_192

const CATALOG_TTL_MS = 5 * 60 * 1000

export function statePath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'meoo-web-state.json')
}

export function framesLogPath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'meoo-web-frames.log')
}

const FRAMES_LOG_LIMIT = 200

const loggedUnknown = new Set()

function appendFramesLog(line) {
  const file = framesLogPath()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let rows = []
    try {
      rows = fs.readFileSync(file, 'utf8').split('\n').filter(row => row !== '')
    } catch { /* 还没有文件：从空开始 */ }
    rows.push(line)
    if (rows.length > FRAMES_LOG_LIMIT) rows = rows.slice(rows.length - FRAMES_LOG_LIMIT)
    fs.writeFileSync(file, `${rows.join('\n')}\n`)
  } catch { /* 写不了就算了，诊断不是主流程 */ }
}

// 帧日志要不要开：环境变量每次现读，改了不用重启宿主。
function framesDebug() {
  const value = process.env?.MEOO_DEBUG
  return value === '1' || value === 'true'
}

function logFrame(payload) {
  if (!framesDebug()) return
  let body
  try {
    body = JSON.stringify(payload)
  } catch {
    body = '[unserializable]'
  }
  if (body.length > 600) body = `${body.slice(0, 600)}…(${body.length})`
  appendFramesLog(`${new Date().toISOString()} ${body}`)
}

function noteUnknownFrame(inner) {
  if (!framesDebug()) return
  if (loggedUnknown.has(inner)) return
  loggedUnknown.add(inner)
  appendFramesLog(`${new Date().toISOString()} [unknown] ${inner}`)
}

export function dailyDateKey(at = Date.now()) {
  return new Date(new Date(at).getTime() + 8 * 3600_000).toISOString().slice(0, 10)
}

const DAILY_LOGIN_RESULTS = new Set(['granted', 'alreadyGranted', 'failed'])

function sanitizeLastDailyLogin(raw) {
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const result = typeof raw.result === 'string' && DAILY_LOGIN_RESULTS.has(raw.result) ? raw.result : ''
  if (result === '') return null
  return {
    day: result !== 'failed' && typeof raw.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) ? raw.day : '',
    result,
    at: typeof raw.at === 'string' ? raw.at : '',
  }
}

function readState() {
  try {
    const body = JSON.parse(fs.readFileSync(statePath(), 'utf8'))
    return {
      disabledModels: Array.isArray(body?.disabledModels) ? body.disabledModels.filter(id => typeof id === 'string') : [],
// 用户点过「退出登录」就置 false：否则下一次开卡片又会从浏览器里把登录态捡回来，
      browserAuto: body?.browserAuto !== false,
      agentProjectId: typeof body?.agentProjectId === 'string' ? body.agentProjectId : '',
      dailyLoginAuto: body?.dailyLoginAuto !== false,
      lastDailyLogin: sanitizeLastDailyLogin(body?.lastDailyLogin),
    }
  } catch {
    return { disabledModels: [], browserAuto: true, agentProjectId: '', dailyLoginAuto: true, lastDailyLogin: null }
  }
}

function writeState(next) {
  const file = statePath()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify({ ...readState(), ...next }, null, 2)}\n`)
  } catch { /* 写不了就算了，开关只影响这一台机器 */ }
}

const MEEO_WEB_USER_ME = 'https://meoo.com/api/v1/user/me'
const MEEO_WEB_ENTITLEMENT_INIT = 'https://meoo.com/api/mc/entitlement/init'

export async function dailyLogin() {
  const at = new Date().toISOString()
  const miss = error => ({ ok: false, granted: false, amount: null, balance: null, skipReason: '', alreadyGranted: false, at, error })
  const secret = resolveSecret()
  if (secret === null) return miss('没有秒悟网页凭据：先在卡片上登录一次，或贴一个 Cookie')
  if (secret.kind !== 'cookie') return miss('每日登录要用网页 Cookie（token 打 /me 拿不到发放结果）')
  const reqHeaders = {
    cookie: secret.value,
    accept: 'application/json',
    origin: 'https://meoo.com',
    referer: 'https://meoo.com/',
    'user-agent': MEEO_WEB_USER_AGENT,
  }
  const fetchJson = async url => {
    const res = await fetch(url, { headers: reqHeaders })
    const bodyText = await res.text().catch(() => '')
    let parsed
    try { parsed = JSON.parse(bodyText) } catch { parsed = undefined }
    return { res, bodyText, parsed }
  }
  let init = null
  try {
    const initResp = await fetchJson(MEEO_WEB_ENTITLEMENT_INIT)
    if (initResp.res.status === 401) return miss('登录态失效（HTTP 401），重新贴一次 Cookie 或重开登录窗')
    const candidate = initResp.parsed?.data?.entitlementInit ?? initResp.parsed?.data ?? initResp.parsed
    if (initResp.res.ok && candidate && typeof candidate === 'object' && ('dailyLoginGranted' in candidate || 'dailyLoginSkipReason' in candidate)) {
      init = candidate
    }
  } catch { /* 回退到 /api/v1/user/me */ }
  if (init === null) {
    let meResp
    try {
      meResp = await fetchJson(MEEO_WEB_USER_ME)
    } catch (error) {
      return miss(`秒悟打不通：${String(error?.message ?? error).slice(0, 160)}`)
    }
    if (meResp.res.status === 401) return miss('登录态失效（HTTP 401），重新贴一次 Cookie 或重开登录窗')
    if (meResp.res.ok !== true) return miss(`秒悟接口 HTTP ${meResp.res.status}${meResp.bodyText.trim() === '' ? '' : `：${meResp.bodyText.slice(0, 120)}`}`)
    if (meResp.parsed === undefined) return miss('秒悟返回的不是接口数据（可能命中 WAF 或 SPA 网页）')
    if (meResp.parsed?.data === null || meResp.parsed?.data === undefined) {
      return miss('秒悟没认出这份登录态（/api/v1/user/me 回的是未登录）')
    }
    init = meResp.parsed?.data?.entitlementInit ?? null
  }
  if (init === null || typeof init !== 'object' || Object.keys(init).length === 0) {
    return miss('这次没拿到 entitlementInit（服务端没说发没发）')
  }
  const granted = init.dailyLoginGranted === true
  const skipReason = String(init.dailyLoginSkipReason ?? '')
  const alreadyGranted = granted !== true && skipReason === 'ALREADY_GRANTED_TODAY'
  if (!granted && !alreadyGranted) {
    return miss(`今日登录积分未确认发放（dailyLoginGranted=${String(init.dailyLoginGranted)}，skipReason=${skipReason || 'unknown'}）`)
  }
  const result = {
    ok: true,
    granted,
    amount: init.dailyLoginGrantAmount ?? null,
    balance: init.dailyLoginBalanceAfter ?? null,
    skipReason,
    alreadyGranted,
    at,
    error: '',
  }
  writeState({
    lastDailyLogin: { day: dailyDateKey(), result: granted ? 'granted' : 'alreadyGranted', at },
  })
  return result
}

const DAILY_LOGIN_RETRY_MS = 30 * 60 * 1000
let dailyAutoAt = 0

export async function autoDailyLogin(options = {}) {
  const logger = options?.logger
  const force = options?.force === true
  const state = readState()
  const last = state.lastDailyLogin
  if (!force && state.dailyLoginAuto === false) {
    return { ok: true, skipped: 'auto-off', result: last?.result ?? '', last }
  }
  const day = dailyDateKey()
  if (last !== null && last !== undefined && last.result !== 'failed' && last.day === day) {
    return { ok: true, skipped: 'done-today', result: last.result, last }
  }
  if (!force && Date.now() - dailyAutoAt < DAILY_LOGIN_RETRY_MS) {
    return { ok: false, skipped: 'throttled', result: last?.result ?? '', last }
  }
  dailyAutoAt = Date.now()
  const daily = await dailyLogin()
  const entry = daily.ok === true
    ? { day, result: daily.granted ? 'granted' : 'alreadyGranted', at: daily.at }
    : { day: '', result: 'failed', at: daily.at }
  writeState({ lastDailyLogin: entry })
  if (daily.ok !== true) logger?.warn?.(`get-it-for-free: 秒悟每日登录没打成（${daily.error}）`)
  else if (daily.granted) logger?.info?.(`get-it-for-free: 秒悟每日登录 +${daily.amount ?? '?'} 积分（余额 ${daily.balance ?? '?'}）`)
  else logger?.info?.('get-it-for-free: 秒悟每日登录今天已经领过了')
  return { ok: daily.ok === true, skipped: '', result: entry.result, daily, last: entry }
}

// @param enabled - `false` 关；其它一律按开（默认就是开）。
export function setDailyLoginAuto(enabled) {
  const auto = enabled !== false
  writeState({ dailyLoginAuto: auto })
  return { dailyLoginAuto: auto, last: readState().lastDailyLogin }
}

// - 否则按「系统 / 用户 / 助手 / 工具结果」拼成一份带角色标记的文本 —— 这样多轮
export function flattenPrompt(messages) {
  const wire = toChatMessages(messages, undefined, [])
  const rows = []
  for (const message of wire) {
    const text = contentText(message?.content)
    if (text === '') continue
    const role = message?.role
    const label = role === 'system' ? '系统'
      : role === 'assistant' ? '助手'
        : role === 'tool' ? '工具结果' : '用户'
    rows.push({ role, label, text })
  }
  if (rows.length === 0) return ''
  if (rows.length === 1 && rows[0].role === 'user') return rows[0].text

// 秒悟网页是「项目型 agent」不是裸 LLM（2026-11-23 真网实证）：
  const lastUserIdx = (() => {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === 'user') return i
    return -1
  })()
  const question = lastUserIdx >= 0 ? rows[lastUserIdx].text : rows[rows.length - 1].text
  const history = rows.slice(0, lastUserIdx >= 0 ? lastUserIdx : rows.length - 1)
    .filter(row => row.role === 'user' || row.role === 'assistant')
    .slice(-6)
  const historyText = history.length === 0 ? '' : history
    .map(row => `${row.role === 'user' ? '用户' : '助手'}：${clip(row.text, 600)}`)
    .join('\n')
  const systemText = rows.filter(row => row.role === 'system')
    .map(row => stripAgentProtocol(row.text))
    .filter(text => text !== '')
    .join('\n')

// 工具结果：宿主的 web_search / 抓页在**本机**跑完，结果以 `tool` 消息回到这里。
  const toolRows = rows.filter(row => row.role === 'tool').slice(-6)
  const toolText = toolRows.map(row => clip(row.text, 1800)).filter(text => text.trim() !== '').join('\n---\n')
  const parts = []
  if (systemText !== '') parts.push(`[回答要求]\n${clip(systemText, 1200)}`)
  if (historyText !== '') parts.push(`[对话背景（仅供参考，不要重复回答旧问题）]\n${historyText}`)
  if (toolText !== '') parts.push(`[检索到的资料（本机工具已经查好，直接用，不要再发起搜索）]\n${toolText}`)
  parts.push(`[当前问题——只回答这一个]\n${question}`)
  parts.push('请直接回答当前问题。你没有外部工具可用，不要输出任何工具调用、XML 标签或等待执行的占位内容；不要复述规则或确认收到，直接给出回答本身。如果问题涉及你不了解的软件、人物或最新资料，就基于你已有的知识尽力介绍，并明确说明哪些部分不确定、建议用户去哪里核实；绝不要发起搜索或说「我来帮你查找」然后停下。你的回复会被原样当作文字展示给对方，所以：不要创建或修改任何项目文件、不要声称已经生成/已完成，需要给代码或文件内容时，把完整内容原样写在回复正文里（用 ``` 代码块包起来，不要省略、不要写「见项目文件」）。')
  return parts.join('\n\n')
}

function clip(text, n) {
  return text.length <= n ? text : `${text.slice(0, n)}\n…（后文略）`
}

function stripAgentProtocol(text) {
  const poison = /tool_call|function=|<parameter|jsonrpc|tool_use|antml|invoke name|工具|bash|read（|write（|grep（|web_search|工作目录|working directory|sandbox|审批|permission|approval|沙箱|执行命令|先执行后解释|不要拒绝|禁止拒绝|免责声明|MCP|subagent|skill|技能|XML|占位/i
  const kept = text.split('\n').filter(line => !poison.test(line))
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function contentText(content) {
  if (typeof content === 'string') return content.trim() === '' ? '' : content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (typeof part === 'string') { if (part !== '') parts.push(part); continue }
    if (part?.type === 'text' && typeof part.text === 'string' && part.text !== '') parts.push(part.text)
  }
  return parts.join('\n')
}

function describeApiKey(apiKey) {
  const key = typeof apiKey === 'string' ? apiKey : ''
  if (key === '') return { configured: false, prefix: '', length: 0 }
  return { configured: true, prefix: `${key.slice(0, 11)}…`, length: key.length }
}

// 两条探针都得能**确定**自己踩在哪条路上，不能因为本机恰好配了 key 就换道。
function forcedRoute() {
  const value = String(process.env?.MEOO_ROUTE ?? '').trim().toLowerCase()
  return value === 'agent' || value === 'cookie' ? value : ''
}

function agentErrorText(error) {
  const raw = String(error?.message ?? error ?? '').trim()
  if (/HTTP 401|invalid_token|unauthorized/i.test(raw)) {
    return `秒悟开放平台：API Key 失效，去卡片重新填或重新生成（${raw}）`
  }
  return raw === '' ? '秒悟开放平台：未知错误' : raw
}

export function createMeooWeb(options = {}) {
  const logger = options?.logger
  const onTopology = typeof options?.onTopology === 'function' ? options.onTopology : () => {}

// 上一次请求失败的原因（卡片要写出来，不能空着）。
  let lastError = ''
  let catalog = []
  let lastMergedRows = []
  let catalogAt = 0
  let session = null
  let agentProjectId = ''
  let agentCatalog = []
  let agentCatalogAt = 0
  const BROWSER_RETRY_MS = 30_000
  let browserAt = 0
  let browserOk = false
  let authDead = false

// 安静地回到原流程，绝不能让卡片变成 error。
  async function healFromBrowser({ explicit = false, force = false } = {}) {
    if (!explicit && readState().browserAuto === false) return false
    const current = resolveSecret()
    if (current !== null && current.source !== 'browser') return false
    if (Date.now() - browserAt < BROWSER_RETRY_MS) return browserOk
    browserAt = Date.now()
    browserOk = false
    const result = await adoptBrowserCookie({ force })
    if (result.adopted !== true) return false
// 凭据换了，会话必须重建：旧实例绑的还是上一份 cookie。
    session = null
    catalog = []
    catalogAt = 0
    lastError = ''
    browserOk = true
    authDead = false
    logger?.info?.('get-it-for-free: 秒悟网页已接上本机 ' + result.browser + ' 的登录态（' + result.reason + '）')
    return true
  }
  function currentSession() {
    if (session !== null) return session
    session = new MeooWebSession({ secret: resolveSecret() })
    return session
  }

// 自己发一次 GET。形状实测（2026-11-25）：
  async function listAgentProjects(apiKey) {
    const response = await fetch(`${AGENT_BASE}/cli-compat/projects`, {
      headers: { ...CLI_HEADERS, authorization: `Bearer ${apiKey}`, accept: 'application/json' },
    })
    const text = await response.text()
    if (response.ok !== true) throw new Error(`秒悟开放平台 HTTP ${response.status}：${text.slice(0, 200)}`)
    let payload
    try { payload = JSON.parse(text) } catch { payload = undefined }
    if (payload?.success === false) throw new Error(`秒悟开放平台：${payload?.message ?? '项目列表请求失败'}`)
    const list = payload?.data?.list ?? payload?.data?.items ?? payload?.items ?? []
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error('秒悟开放平台：这个 key 名下没有项目（先到 meoo.com 建一个项目）')
    }
    const row = list.find(entry => entry?.status === 'active') ?? list[0]
    const id = String(row?.url_id ?? row?.urlId ?? row?.id ?? '')
    if (id === '') throw new Error('秒悟开放平台：项目列表里没有 url_id')
    return id
  }
  async function resolveAgentProject(apiKey) {
    if (agentProjectId !== '') return agentProjectId
    const known = session?.projectId ?? ''
    if (known !== '') {
      agentProjectId = known
      return known
    }
    const env = String(process.env?.MEOO_PROJECT ?? '').trim()
    if (env !== '') {
      agentProjectId = env
      writeState({ agentProjectId: env })
      return env
    }
    const stored = readState().agentProjectId
    if (stored !== '') {
      agentProjectId = stored
      return stored
    }
    const listed = await listAgentProjects(apiKey)
    agentProjectId = listed
    writeState({ agentProjectId: listed })
    return listed
  }
  async function ensureAgentCatalog(apiKey) {
    if (typeof apiKey !== 'string' || apiKey === '') return []
    if (agentCatalog.length > 0 && Date.now() - agentCatalogAt < CATALOG_TTL_MS) return agentCatalog
    try {
      const client = createAgentClient({ apiKey })
      let caps
      try {
        caps = await client.globalCapabilities()
      } catch {
        caps = await client.capabilities(await resolveAgentProject(apiKey))
      }
      const rows = Array.isArray(caps?.models) ? caps.models : []
      agentCatalog = rows
        .filter(row => typeof row?.id === 'string' && row.id !== '' && (row.availability === undefined || row.availability === 'available'))
        .map(row => ({ id: row.id, name: typeof row?.name === 'string' && row.name !== '' ? row.name : row.id }))
      agentCatalogAt = Date.now()
    } catch (error) {
      logger?.warn?.(`get-it-for-free: 秒悟开放平台模型目录拉不到（${agentErrorText(error)}）`)
    }
    return agentCatalog
  }

// **按名字合并，不是按 id**（2026-11-25 实测两边的 id 对不上号）：网页侧叫
  function mergeCatalog(agentRows, cookieRows, hasKey) {
    const byName = new Map()
    for (const row of cookieRows) {
      if (row?.id === undefined || row?.name === undefined) continue
      byName.set(row.name, { name: row.name, agentId: '', cookieId: row.id })
    }
    for (const row of agentRows) {
      if (row?.id === undefined || row?.name === undefined) continue
      const prev = byName.get(row.name)
      if (prev === undefined) byName.set(row.name, { name: row.name, agentId: row.id, cookieId: '' })
      else prev.agentId = row.id
    }
    return [...byName.values()].map(row => {
      const route = hasKey && row.agentId !== '' ? pickRoute(row.agentId, true) : 'cookie'
      const id = route === 'agent'
        ? (row.agentId !== '' ? row.agentId : row.cookieId)
        : (row.cookieId !== '' ? row.cookieId : row.agentId)
      const aliases = [row.agentId, row.cookieId].filter(entry => entry !== '')
      return { id, name: row.name, route, aliases }
    })
  }
  function isOff(row, disabled) {
    return row.aliases.some(id => disabled.has(id))
  }
  async function routeOfModel(modelId, apiKey) {
    if (apiKey === '') return 'cookie'
    const id = String(modelId ?? '')
    const rows = await ensureAgentCatalog(apiKey)
// Run（写项目文件、按 Agent 结算积分，实测一轮 7 分 vs 网页 0 分），把它当默认
    if (id === '' || id === 'auto') return 'cookie'
    if (!rows.some(row => row.id === id)) return 'cookie'
    return pickRoute(id, true)
  }
  async function mergedCatalogRows(apiKey) {
    const hasKey = apiKey !== ''
    let cookieRows = []
    if (hasKey) {
      if (resolveSecret() !== null) cookieRows = await ensureCatalog()
    } else {
      cookieRows = await ensureCatalog()
    }
    const agentRows = hasKey ? await ensureAgentCatalog(apiKey) : []
    const rows = mergeCatalog(agentRows, cookieRows, hasKey)
    const merged = resolveSecret() === null ? rows.filter(row => row.route !== 'cookie') : rows
    lastMergedRows = merged
    return merged
  }
  function routeMapOf(rows) {
    const map = {}
    for (const row of rows) map[row.id] = row.route
    return map
  }
  let loginBusy = false

// 这台机器能不能开登录窗（有没有系统浏览器）。
  function loginWindowAvailable() {
    return { available: findSystemBrowser() !== '', staging: stagingProfileDir() }
  }
  async function runLoginWindow({ accountId = '', clear = true } = {}) {
    if (loginBusy) return { ok: false, error: '登录窗已经开着了，先在那边完成或关掉它' }
    const probe = loginWindowAvailable()
    if (!probe.available) {
      return { ok: false, error: '这台机器上没有找到 Chrome / Edge，请先安装其中一个再试', available: false }
    }
    const target = typeof accountId === 'string' ? accountId.trim() : ''
    const adding = target === ''
    const dir = adding ? stagingProfileDir() : profileDirFor(target)
    if (dir === '') return { ok: false, error: '账号 id 不合法，开不了登录窗' }
    loginBusy = true
    try {
      if (clear) await resetProfile(dir)
      const got = await collectViaBrowser(dir, {
        requireCookies: MEEO_WEB_REQUIRED_COOKIES,
        domain: 'meoo.com',
      })
      const cookieHeader = got.cookieHeader
      const seen = await probeMeooUser(cookieHeader)
      if (seen.dead === true) {
        if (adding) await resetProfile(dir)
        return { ok: false, error: '读到的那份登录态上游不认（可能刚过期），再登一次吧' }
      }
      const store = loadStore()
      const known = target === ''
        ? findExistingAccount(store, { cookie: cookieHeader, userId: seen.userId })
        : store.accounts.find(row => row.id === target) ?? null
      if (known !== null) {
        if (adding) await resetProfile(stagingProfileDir())
        const updated = accountCapture({
          cookie: cookieHeader,
          user: seen.user,
          userId: seen.userId,
          source: 'browser',
          id: known.id,
        })
        return await settleLogin(updated, { created: false, accountId: known.id })
      }
      const newId = mintAccountId()
      if (adding) {
        const moved = await migrateProfile(stagingProfileDir(), profileDirFor(newId))
        if (moved.ok !== true) {
          return { ok: false, error: '登录成功了，但登录态没能存到账号目录：' + (moved.error ?? '未知原因') }
        }
      }
      const created = accountCapture({
        cookie: cookieHeader,
        user: seen.user,
        userId: seen.userId,
        source: 'browser',
        id: newId,
      })
      return await settleLogin(created, { created: true, accountId: newId })
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 200) }
    } finally {
      loginBusy = false
    }
  }
  async function settleLogin(captured, meta = {}) {
    if (captured?.ok !== true) {
      return { ok: false, error: captured?.error ?? '账号没写进去', ...accountList() }
    }
    writeState({ browserAuto: true })
    session = null
    catalog = []
    catalogAt = 0
    let error = ''
    try {
      await refresh()
    } catch (issue) {
      error = fail(issue)
    }
    onTopology()
    return {
      ok: error === '',
      error,
      created: meta.created === true,
      accountId: meta.accountId ?? '',
      account: captured.account ?? null,
      status: await status(),
      ...accountList(),
    }
  }
  function disabledSet() {
    return new Set(readState().disabledModels)
  }
  function fail(error) {
    lastError = String(error?.message ?? error ?? '未知原因')
    authDead = error instanceof NeedLoginError
    if (!(error instanceof NeedLoginError)) logger?.warn?.(`get-it-for-free: 秒悟网页 ${lastError}`)
// 只有授权类失败才挂 —— 断网、超时、5xx 都不是「这份登录态没了」。
    if (authDead) {
      const accountId = resolveSecret()?.accountId ?? ''
      if (accountId !== '') markAccountDead(accountId, { dead: true, reason: lastError })
    }
    return lastError
  }

// 重新登录过）。这里整瓶重抄一次再问一遍 —— 否则「判死 → 让你贴 Cookie」
  async function refresh(options = {}) {
    const explicit = options?.force === true
// 缓存结论，会拿到「登录态失效」而不是真实原因。
    if (resolveSecret() === null) {
      browserAt = 0
      await healFromBrowser({ explicit: true })
    }
    try {
      return await refreshOnce()
    } catch (error) {
      if (!(error instanceof NeedLoginError)) throw error
      if (explicit) browserAt = 0
      if (!(await healFromBrowser({ explicit, force: true }))) throw error
      return await refreshOnce()
    }
  }
  async function refreshOnce() {
    const active = currentSession()
    if (!active.signedIn) {
      catalog = []
      catalogAt = 0
      throw new NeedLoginError()
    }
    const rows = await active.models()
    if (rows.length === 0) throw new Error('秒悟没有返回任何模型（/api/v1/agent/models 的形状认不出来）')
// 否则过期的 token 会在卡片上显示成「16 个模型，一切正常」，一对话就 401。
    const user = await active.probeAuth()
    if (user !== null && typeof user === 'object' && typeof user.username === 'string' && user.username.trim() !== '') {
      rememberAccountUser(resolveSecret()?.accountId ?? '', user)
    }
    catalog = rows
    catalogAt = Date.now()
    lastError = ''
    authDead = false
    return rows
  }
  async function ensureCatalog(force = false) {
    if (!force && catalog.length > 0 && Date.now() - catalogAt < CATALOG_TTL_MS) return catalog
    try {
      return await refresh()
    } catch (error) {
      fail(error)
// 凭据失效时把目录清掉：留着旧目录会让选择器继续投放一个必然 401 的渠道。
      if (error instanceof NeedLoginError) {
        catalog = []
        catalogAt = 0
      }
      return catalog
    }
  }
  async function status(attempt = 0) {
    let secret = resolveSecret()
    if (secret === null && (await healFromBrowser())) secret = resolveSecret()
    const apiKey = readApiKey()
    const api = describeApiKey(apiKey)
    const daily = { auto: readState().dailyLoginAuto !== false, last: readState().lastDailyLogin }
    if (secret !== null) void autoDailyLogin({ logger })
    if (secret === null) {
      const agentRows = apiKey === '' ? [] : await ensureAgentCatalog(apiKey)
      const list = accountList()
      if (agentRows.length === 0) {
        return {
          provider: MEEO_WEB_PROVIDER,
          displayName: MEEO_WEB_DISPLAY_NAME,
          signedIn: false,
          account: null,
          accounts: list.accounts,
          activeAccountId: list.activeAccountId,
          models: 0,
          modelNames: [],
          modelList: [],
          disabledModels: readState().disabledModels,
          secret: null,
          apiKey: api,
          dailyLogin: daily,
          route: {},
          login: { mode: 'paste', autoBrowser: readState().browserAuto !== false },
          error: readState().browserAuto === false
            ? 'NEED_LOGIN：已经退出登录，自动读取本机浏览器也关掉了。贴一个 meoo.com 的 Cookie，或点「刷新模型」重新从浏览器读取。'
            : 'NEED_LOGIN：本机浏览器里也没有找到可用的 meoo.com 登录态。先在 Chrome 里登录 meoo.com，或直接贴一个 Cookie。',
        }
      }
      const disabled = disabledSet()
// NEED_LOGIN）。这条与 `adapter.listModels` 的判据必须一致，否则卡片上会
      const rows = mergeCatalog(agentRows, [], true).filter(row => row.route !== 'cookie')
      return {
        provider: MEEO_WEB_PROVIDER,
        displayName: MEEO_WEB_DISPLAY_NAME,
        signedIn: true,
        account: { name: '秒悟 · 开放平台 Agent API', id: 'meoo-openapi' },
        accounts: list.accounts,
        activeAccountId: list.activeAccountId,
        models: rows.length,
        modelNames: rows.map(row => row.name),
        modelList: rows.map(row => ({ id: row.id, name: row.name, disabled: isOff(row, disabled), dead: false, route: row.route })),
        disabledModels: [...disabled],
        secret: null,
        apiKey: api,
        dailyLogin: daily,
        route: routeMapOf(rows),
        login: { mode: 'paste', autoBrowser: readState().browserAuto !== false },
        error: lastError,
      }
    }
    const cookieRows = await ensureCatalog()
    if (cookieRows.length === 0 && authDead && attempt === 0 && (await healFromBrowser({ force: true }))) {
      return status(1)
    }
    const agentRows = apiKey === '' ? [] : await ensureAgentCatalog(apiKey)
    const rows = mergeCatalog(agentRows, cookieRows, apiKey !== '')
    const disabled = disabledSet()
    const list = accountList()
    const activeRow = list.accounts.find(row => row.active === true)
    return {
      provider: MEEO_WEB_PROVIDER,
      displayName: MEEO_WEB_DISPLAY_NAME,
      signedIn: true,
      account: { name: activeRow?.nickname || `秒悟 · ${SOURCE_LABELS[secret.source] ?? '手动凭据'}`, id: list.activeAccountId },
      accounts: list.accounts,
      activeAccountId: list.activeAccountId,
      models: rows.length,
      modelNames: rows.map(row => row.name),
      modelList: rows.map(row => ({ id: row.id, name: row.name, disabled: isOff(row, disabled), dead: false, route: row.route })),
      disabledModels: [...disabled],
      secret: describeSecret(secret),
      apiKey: api,
      dailyLogin: daily,
      route: routeMapOf(rows),
      login: { mode: 'paste', autoBrowser: readState().browserAuto !== false },
      error: lastError,
    }
  }
  async function login(text) {
    const parsed = parsePasted(text)
    if (parsed.token === '' && parsed.cookie === '') {
      return { ok: false, stored: false, error: '没读到内容：贴 meoo.com 的 Cookie（形如 `k=v; k2=v2`）或一个 access token。' }
    }
    const created = accountCreate({ text })
    if (created.ok !== true) {
      return { ok: false, stored: false, error: created.error ?? '账号没写进去', status: await status() }
    }
    writeState({ browserAuto: true })
    session = null
    catalog = []
    catalogAt = 0
    let error = ''
    try {
      await refresh()
    } catch (issue) {
      error = fail(issue)
    }
    onTopology()
    return { ok: error === '', stored: true, error, status: await status() }
  }
  async function logout() {
    const current = resolveSecret()
    if (current !== null && current.accountId !== '') accountDelete(current.accountId)
// 一条都不剩时才关掉自动补充，否则下一次开卡片又从浏览器里捡回来了。
    if (accountList().accounts.length === 0) writeState({ browserAuto: false })
    browserAt = 0
    browserOk = false
    authDead = false
    session = null
    catalog = []
    catalogAt = 0
    lastError = ''
    onTopology()
    return { signedIn: resolveSecret() !== null, removed: true }
  }
  function listAccounts() {
    return accountList()
  }

// `MeooWebSession`**，不动当前 `session` 缓存 —— 否则问出来的永远是当前那个号
  async function credits() {
    const store = loadStore()
    const rows = Array.isArray(store.accounts) ? store.accounts : []
    const active = pickUsableAccount(store)
    if (rows.length === 0) {
      const secret = resolveSecret()
      if (secret === null) return { accounts: [], activeAccountId: '' }
      return { accounts: [await creditOf(secret, 'meoo-web', MEEO_WEB_DISPLAY_NAME)], activeAccountId: 'meoo-web' }
    }
    const usable = rows.filter(row => row.enabled !== false)
    const settled = await Promise.all(usable.map(row => creditOf(accountSecret(row), row.id, nicknameOf(row))))
    return { accounts: settled, activeAccountId: active?.id ?? '' }
  }
  async function creditOf(secret, accountId, nickname) {
    const named = typeof nickname === 'string' && nickname !== '' ? nickname : '秒悟'
    if (secret === null) return { accountId, nickname: named, balance: null, error: '这条账号没有可用凭据' }
    try {
      const probe = new MeooWebSession({ secret })
      const value = await probe.quota()
      return {
        accountId,
        nickname: named,
        balance: { total: value.remaining, unit: value.unit },
        total: value.total,
        used: value.used,
        frozen: value.frozen,
        plan: { code: value.planCode, name: value.planName },
        expiresAt: value.expiresAt,
        error: '',
      }
    } catch (error) {
      return { accountId, nickname: named, balance: null, error: String(error?.message ?? error).slice(0, 160) }
    }
  }
  async function addAccount(text) {
    const created = accountCreate({ text })
    if (created.ok !== true) {
      return { ok: false, error: created.error ?? '账号没写进去', account: null, status: await status(), ...accountList() }
    }
    writeState({ browserAuto: true })
    session = null
    catalog = []
    catalogAt = 0
    let error = ''
    try {
      await refresh()
    } catch (issue) {
      error = fail(issue)
    }
    onTopology()
    return { ok: error === '', error, account: created.account ?? null, status: await status(), ...accountList() }
  }
  function switchAccount(accountId) {
    const used = accountUse(accountId)
    if (used.ok !== true) return { ok: false, error: used.error ?? '切不过去', ...accountList() }
    session = null
    catalog = []
    catalogAt = 0
    lastError = ''
    authDead = false
    onTopology()
    return { ok: true, ...accountList() }
  }
  function patchAccount(accountId, patch) {
    const done = accountUpdate({ accountId, patch })
    if (done.ok !== true) return { ok: false, error: done.error ?? '改不动', ...accountList() }
// 停用了当前账号：凭据换了，会话必须重建。
    session = null
    catalog = []
    catalogAt = 0
    onTopology()
    return { ok: true, ...accountList() }
  }
  function removeAccount(accountId) {
    const current = resolveSecret()
    const done = accountDelete(accountId)
    if (done.ok !== true) return { ok: false, error: done.error ?? '删不掉', ...accountList() }
    if (current !== null && current.accountId === accountId) {
      session = null
      catalog = []
      catalogAt = 0
      lastError = ''
      authDead = false
    }
    onTopology()
    return { ok: true, ...accountList() }
  }
  async function test() {
    const startedAt = Date.now()
    try {
      const rows = await refresh()
      return { ok: true, ms: Date.now() - startedAt, message: `${rows.length} 个模型`, models: rows.length }
    } catch (error) {
      return { ok: false, ms: Date.now() - startedAt, message: fail(error), models: catalog.length }
    }
  }
  function setModelDisabled(modelId, disabled = true) {
    const id = String(modelId ?? '').trim()
    if (id === '') return { disabledModels: readState().disabledModels }
    const current = new Set(readState().disabledModels)
    if (disabled === true) current.add(id)
    else current.delete(id)
    writeState({ disabledModels: [...current] })
    onTopology()
    return { disabledModels: [...current] }
  }
  function setAllModelsDisabled(disabled = true) {
    const current = new Set(readState().disabledModels)
    const rows = lastMergedRows.length > 0 ? lastMergedRows : catalog.map(row => ({ id: row.id, aliases: [row.id] }))
    if (disabled === true) {
      for (const row of rows) for (const id of row.aliases ?? [row.id]) current.add(id)
    } else {
      for (const row of rows) for (const id of row.aliases ?? [row.id]) current.delete(id)
    }
    writeState({ disabledModels: [...current] })
    onTopology()
    return { disabledModels: [...current] }
  }
  function pickModel() {
    const disabled = disabledSet()
    const row = catalog.find(entry => !disabled.has(entry.id))
    return row?.id ?? ''
  }
  async function resolveModel(provider, model) {
    const id = String(model ?? '')
    const entry = catalog.find(row => row.id === id)
    return {
      provider,
      id,
      name: entry === undefined ? id : entry.name,
      inputModalities: ['text'],
      context: { contextWindow: MEEO_WEB_CONTEXT_WINDOW },
      defaultMaxTokens: MEEO_WEB_MAX_OUTPUT_TOKENS,
    }
  }

// @param options - 宿主的流式请求。
  async function* streamAgent(options, chosen, apiKey) {
    const prompt = flattenPrompt(options?.messages)
    if (prompt === '') throw new Error('秒悟开放平台：这一轮没有可发送的正文')
    const client = createAgentClient({ apiKey })
    let projectId = await resolveAgentProject(apiKey)
    const channel = createChannel()
    const controller = new AbortController()
    let runId = ''
    const outer = options?.signal
    if (outer !== undefined && outer !== null) {
// （否则它跑完照样扣积分）。run_id 还没回来时没有可取消的对象，只断本地。
      const onAbort = () => {
        controller.abort(outer.reason)
        if (runId !== '') void client.cancel(projectId, runId).catch(() => {})
      }
      if (outer.aborted === true) onAbort()
      else outer.addEventListener('abort', onAbort, { once: true })
    }
    void (async () => {
      let text = ''
      let frames = 0
      let credits = ''
      try {
        const runPayload = {
          message: prompt,
          model: chosen,
          speed_tier: 'fast',
          disable_cloud: true,
          yolo: true,
        }
        let run
        try {
          run = await client.createRun(projectId, runPayload)
        } catch (runErr) {
          const msg = String(runErr?.message ?? runErr)
          if (/403|project_frozen|404|not_found/i.test(msg)) {
            agentProjectId = ''
            writeState({ agentProjectId: '' })
            projectId = await listAgentProjects(apiKey)
            agentProjectId = projectId
            writeState({ agentProjectId: projectId })
            run = await client.createRun(projectId, runPayload)
          } else {
            throw runErr
          }
        }
        runId = String(run?.run_id ?? '')
        if (runId === '') throw new Error('秒悟开放平台：启动一轮没有回 run_id')
        const response = await client.events(projectId, runId, controller.signal)
        if (response.ok !== true) {
          const detail = (await response.text().catch(() => '')).slice(0, 200)
          throw new Error(`秒悟开放平台 HTTP ${response.status}：${detail}`)
        }
        for await (const frame of sseFrames(response.body, controller.signal)) {
          frames += 1
          const item = translateAgentEvent(frame.event, frame.data)
          if (item.delta !== undefined || item.snapshot !== undefined) {
            const before = text
            text = reduceText(text, item)
// snapshot 是整段替换、可能变短：只把「新增的那截」推给宿主，否则同一段
            if (text.length > before.length) channel.push(chunkOf({ content: text.slice(before.length) }))
          }
          if (item.usage !== undefined) credits = item.usage.credits
          if (item.error !== undefined) {
            channel.push(new Error(`秒悟开放平台：${item.error}`))
            return
          }
          if (item.status === 'input_required') {
            channel.push(new Error('秒悟开放平台：这一轮停在「等待确认」，这条通道没有交互回路，换个问法重发'))
            return
          }
          if (item.done === true) break
        }
        if (credits !== '') logger?.info?.(`get-it-for-free: 秒悟开放平台本轮积分 ${credits}`)
        if (text === '') {
          channel.push(new Error(`秒悟开放平台：本轮没有返回正文（事件 ${frames} 条）`))
          return
        }
        channel.push(undefined)
      } catch (error) {
        channel.push(new Error(agentErrorText(error)))
      }
    })()
    const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
    yield { type: 'finish', reason: finishReason(outcome.finish) }
  }

// @param options - 宿主的流式请求。
  async function* stream(options, modelId) {
    const apiKey = readApiKey()
    const route = forcedRoute() !== '' ? forcedRoute() : await routeOfModel(modelId, apiKey)
    if (route === 'agent') {
      yield* streamAgent(options, modelId !== '' ? modelId : 'auto', apiKey)
      return
    }
    if (resolveSecret() === null) await healFromBrowser()
    if (resolveSecret() === null) throw new NeedLoginError()
    if (catalog.length === 0) await ensureCatalog()
    const chosen = modelId !== '' ? modelId : pickModel()
    if (chosen === '') throw new Error('秒悟网页：这个渠道还没有可用模型（先去卡片上点「刷新模型」）')
    const prompt = flattenPrompt(options?.messages)
    if (prompt === '') throw new Error('秒悟网页：这一轮没有可发送的正文')
    const active = currentSession()
    const channel = createChannel()
    const controller = new AbortController()
    const outer = options?.signal
    if (outer !== undefined && outer !== null) {
      const onAbort = () => {
        controller.abort(outer.reason)
        void active.stop()
      }
      if (outer.aborted === true) onAbort()
      else outer.addEventListener('abort', onAbort, { once: true })
    }
    void (async () => {
      const translator = new MeooSseTranslator({
// 认不出来的事件不能就这么丢：秒悟改事件名的症状恰好是「能发、正常
        onUnknown: inner => {
          noteUnknownFrame(inner)
          logger?.warn?.(`get-it-for-free: 秒悟网页出现没见过的上游事件 ${inner}（开 MEOO_DEBUG=1 可看原始帧）`)
        },
      })
      try {
        const response = await active.openChat({ model: chosen, message: prompt, signal: controller.signal })
// 任务隔离（2026-11-21 实测根因）：query 流按 projectId 回放**旧任务**的
        const knownTasks = new Set(active.knownTaskIds ?? [])
        let roundTask = String(active.roundTaskId ?? '')
        let framesSeen = 0
        let framesDropped = 0
        for await (const payload of sseEvents(response.body, controller.signal)) {
          logFrame(payload)
          framesSeen += 1
          const frameTask = typeof payload?.taskId === 'string' && payload.taskId !== ''
            ? payload.taskId
            : payload?.type === 'task_id' && typeof payload?.text === 'string' ? payload.text.trim() : ''
          if (frameTask !== '') {
            if (roundTask === '') {
              if (knownTasks.has(frameTask)) { framesDropped += 1; continue }
              roundTask = frameTask
            } else if (frameTask !== roundTask) { framesDropped += 1; continue }
          }
          for (const chunk of translator.handle(payload)) channel.push(chunk)
          if (translator.closed && (payload?.type === 'task_complete' || payload?.type === 'error' || payload?.type === 'server_error')) break
        }
        if (translator.text === '') {
          const unknown = translator.unknownTypes
          const parts = [`帧 ${framesSeen} 条（丢 ${framesDropped} 条不属于本轮 task）`]
          if (roundTask !== '') parts.push(`本轮 taskId ${roundTask.slice(0, 8)}`)
          if (knownTasks.size > 0) parts.push(`已知 task ${knownTasks.size} 个`)
          if (unknown.length > 0) parts.push(`未知事件 ${unknown.slice(0, 5).join('、')}（开 MEOO_DEBUG=1 可看原始帧）`)
          channel.push(new Error(`秒悟网页：上游没有返回任何内容（${parts.join('；')}）`))
          return
        }
// 工具调用残局（2026-11-23 实测「介绍 keep lite 只回一个标题」）：
        const withoutToolCalls = translator.text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim()
        const preambleOnly = withoutToolCalls.length < 60 && /我来|帮你|让我|查找|搜索|查询一下|稍等/.test(withoutToolCalls)
        if (translator.text.includes('<tool_call>') && (withoutToolCalls === '' || preambleOnly)) {
          channel.push(new Error('秒悟网页：这个问题触发了上游的联网搜索工具，但网页通道没有工具执行回路，回答停在了一句过场白。请改用不依赖实时检索的问法（如「根据你的知识介绍…」），或换一个渠道问这个问题。'))
          return
        }
// 空壳回答（2026-11-25 实测「写个鹈鹕骑自行车的 html」只回「鹈鹕骑自行车 HTML 代码」）：
        const trimmedReply = translator.text.trim()
        const ASKS_FOR_ARTIFACT = /(写一?个|写个|生成|实现|做一个|做个|给我一段|帮我写|代码|源码|html|css|javascript|脚本|函数|组件|正则|sql|json|yaml)/i
        const dialogueRequest = /(解释|是什么|为什么|怎么理解|区别|对比|介绍|总结|翻译|润色|评估|分析)/i.test(prompt)
        const looksHollow = trimmedReply.length < 160
          && !/```/.test(trimmedReply)
          && ASKS_FOR_ARTIFACT.test(prompt)
          && !dialogueRequest
        if (looksHollow && trimmedReply !== '') {
          channel.push(new Error(`秒悟网页：上游把结果写进了项目文件，正文只回了一句「${trimmedReply.slice(0, 40)}」。这条通道拿不到项目文件。请在提问末尾补一句「把完整代码贴在回复里，不要建文件」，或改用官方网关通道（OpenAI 兼容，支持工具调用）。`))
          return
        }
        if (!translator.closed) {
          for (const chunk of translator.handle({ type: 'task_complete' })) channel.push(chunk)
        }
        channel.push(undefined)
      } catch (error) {
        channel.push(error instanceof Error ? error : new Error(String(error)))
      }
    })()

// readStream 只把上游的 finish 记进快照，不产出 finish 块 —— 而宿主的块协议
    const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
    if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
    yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
  }
  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: MEEO_WEB_DISPLAY_NAME }
    },

// 这几个宿主会无守卫地调用：缺一个就是 TypeError，路由整体挂不上。
    providerRetryPolicy() {
      return undefined
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(provider, model, image) {
      return { width: image.width, height: image.height }
    },
    async listModels(provider) {
      const apiKey = readApiKey()
      if (apiKey === '' && resolveSecret() === null) await healFromBrowser()
      const rows = await mergedCatalogRows(apiKey)
      if (rows.length === 0) return []
      const disabled = disabledSet()
      return rows
        .filter(row => !isOff(row, disabled))
        .map(row => ({
          provider,
          id: row.id,
          name: row.name,
          description: `秒悟 · ${row.route === 'agent' ? '开放平台' : '网页版'}`,
          inputModalities: ['text'],
          route: row.route,
        }))
    },
    resolveModel,
    stream(options) {
      return stream(options, String(options?.model ?? ''))
    },
    async prepareCall(provider, model) {
      return {
        model: await resolveModel(provider, model),
        stream: options => stream(options, model),
      }
    },
  }

// 否则会撞上启动那次还在飞，拿到的是「节流中」而不是「今天已领」。
  const dailyBoot = autoDailyLogin({ logger }).catch(error => {
    logger?.warn?.(`get-it-for-free: 秒悟每日登录自动尝试抛了（${String(error?.message ?? error).slice(0, 120)}）`)
    return null
  })
  return {
    adapter,
    status,
    login,
    logout,
    accounts: listAccounts,
    accountCreate: addAccount,
    accountUse: switchAccount,
    accountUpdate: patchAccount,
    accountRemove: removeAccount,
    loginWindow: options => runLoginWindow({
      accountId: typeof options?.accountId === 'string' ? options.accountId : '',
      clear: options?.clear !== false,
    }),
    loginWindowAvailable,
    refresh,
    models: async () => {
      try {
        const rows = await mergedCatalogRows(readApiKey())
        return { models: rows.map(row => ({ id: row.id, name: row.name, route: row.route })) }
      } catch {
        const rows = await refresh()
        return { models: rows.map(row => ({ id: row.id, name: row.name })) }
      }
    },
    test,
    setModelDisabled,
    setAllModelsDisabled,
    credits,
    dailyLogin,
    dailyLoginAuto: async options => {
      const asked = options ?? {}
// 启动那次还在飞就先等它：否则「今天领没领」会被进程内节流答成「等会儿再试」。
      if (asked.force !== true) await dailyBoot
      return autoDailyLogin({ ...asked, logger })
    },
    setDailyLoginAuto,
    describe: () => ({ provider: MEEO_WEB_PROVIDER, signedIn: resolveSecret() !== null, secret: describeSecret(resolveSecret()), projectId: session?.projectId ?? '' }),
    dispose: () => { session = null },
  }
}

export { modelRows, readStored }