/**
 * 秒悟 · 网页版（meoo.com）通道。
 *
 * 与同仓库另一条秒悟卡（`src/meoo`，只读 CLI 的积分/部署额度）不同：这条是**模型
 * 通道**，把网页版自己的 agent 会话包装成一个结构性 LLM 适配器，于是秒悟的额度
 * 能直接出现在模型选择器里，跟别的渠道一样用。
 *
 * 三段式：
 *   1. `session.js` —— 凭据（CLI 的 accessToken 或用户贴的 Cookie）+ HTTP，401 直接
 *      报 NEED_LOGIN，不静默重试、不自己刷令牌；
 *   2. `sse.js` —— 上游 `ui_event` 流翻成 OpenAI chunk（`readStream('chat')` 只认这个）；
 *   3. 本文件 —— adapter 契约 + 卡片的 status/login/logout/models。
 *
 * 上游没有工具调用通道，所以这里只出纯文本；关掉的模型不进目录也不进选择器。
 *
 * @module dsh-get-it-for-free/meoo-web/provider
 */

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

/** 卡片上「这份凭据从哪来」的说法。 */
const SOURCE_LABELS = {
  browser: '本机浏览器登录态',
  cli: 'CLI 登录态',
  stored: '手动凭据',
}

/** 秒悟网页的上下文窗口：它的项目级会话能塞很长，按 200K 报，保守一点。 */
export const MEEO_WEB_CONTEXT_WINDOW = 200_000

/** 单轮输出上限。 */
export const MEEO_WEB_MAX_OUTPUT_TOKENS = 8_192

/** 模型目录的缓存时长：网页很少上新，但也不该每个回合都问一次。 */
const CATALOG_TTL_MS = 5 * 60 * 1000

/** 模型开关与凭据分开落盘：凭据文件只管凭据，读它的人不该顺带读到偏好。 */
export function statePath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'meoo-web-state.json')
}

/**
 * 上游帧的落盘位置（诊断用）。
 *
 * `MEOO_DEBUG=1` 时把每一帧原样记下来：秒悟改事件名的时候，「整轮没输出」只能靠
 * 这些原始帧看出到底发了什么。和状态文件同目录，卸载时一起清。
 */
export function framesLogPath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'meoo-web-frames.log')
}

/** 帧日志只留最后这么多行：诊断要的是「刚才发了什么」，不是历史。 */
const FRAMES_LOG_LIMIT = 200

/** 这一进程里已经记过的子类型：同一轮里重复的只写一次。 */
const loggedUnknown = new Set()

/**
 * 追加一段帧日志，并裁到 `FRAMES_LOG_LIMIT` 行。
 *
 * 环形裁剪按行做：读回来切尾巴再整份写。文件本来就不大（每行一帧），这点开销
 * 比维护另一个索引文件省事。写不了就算了 —— 诊断不该把主流程带崩。
 *
 * @param line - 一行文本（已经带好时间戳）。
 */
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

/** 帧日志要不要开：环境变量每次现读，改了不用重启宿主。 */
function framesDebug() {
  const value = process.env?.MEOO_DEBUG
  return value === '1' || value === 'true'
}

/**
 * 记一帧上游原始事件。
 *
 * 只在 debug 开时动手；正文会截断，避免把整段回答写进日志。
 *
 * @param payload - SSE 帧里的 JSON。
 */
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

/**
 * 记一条「认不出来的上游事件」。
 *
 * 只在 debug 开时落盘，但同一进程里同类只记一次：真正的线索是「出现了哪个新类型」，
 * 不是它重复了多少遍。
 *
 * @param inner - 上游子类型名。
 */
function noteUnknownFrame(inner) {
  if (!framesDebug()) return
  if (loggedUnknown.has(inner)) return
  loggedUnknown.add(inner)
  appendFramesLog(`${new Date().toISOString()} [unknown] ${inner}`)
}

/** 「今天」的日期键（UTC+8）：秒悟按中国时间结算每日赠分，跟本机时区无关。 */
export function dailyDateKey(at = Date.now()) {
  return new Date(new Date(at).getTime() + 8 * 3600_000).toISOString().slice(0, 10)
}

/** 每日登录只允许这三种结果。 */
const DAILY_LOGIN_RESULTS = new Set(['granted', 'alreadyGranted', 'failed'])

/**
 * 收拾状态文件里的 `lastDailyLogin`：不认的形状一律当「没打过」。
 *
 * 只允许 `{day, result, at}` 三样：cookie、原始响应、上游错误正文都不落盘。
 *
 * @param raw - 文件里的值。
 * @returns `{day, result, at}` 或 null。
 */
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

/** 读偏好（目前只有一份模型黑名单 + 上次用过的 A 路项目）。 */
function readState() {
  try {
    const body = JSON.parse(fs.readFileSync(statePath(), 'utf8'))
    return {
      disabledModels: Array.isArray(body?.disabledModels) ? body.disabledModels.filter(id => typeof id === 'string') : [],
      // 用户点过「退出登录」就置 false：否则下一次开卡片又会从浏览器里把登录态捡回来，
      // 看起来像退出登录没生效。只有他自己再贴一次凭据、或者点「刷新模型」才恢复。
      browserAuto: body?.browserAuto !== false,
      // A 路上次成功用过的项目：免得每轮都去问一次项目列表。
      agentProjectId: typeof body?.agentProjectId === 'string' ? body.agentProjectId : '',
      // 每日登录（= 秒悟自己给的那 2000 积分）自动打：只有显式 false 才算关掉。
      dailyLoginAuto: body?.dailyLoginAuto !== false,
      // 最近一次自动/手动的结果。只存这三样：哪天、结果、时刻。
      // 失败时 day 留空 —— 「失败了不写日期」的规矩就靠它，下次还会再试。
      lastDailyLogin: sanitizeLastDailyLogin(body?.lastDailyLogin),
    }
  } catch {
    return { disabledModels: [], browserAuto: true, agentProjectId: '', dailyLoginAuto: true, lastDailyLogin: null }
  }
}

/** 写偏好。 */
function writeState(next) {
  const file = statePath()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify({ ...readState(), ...next }, null, 2)}\n`)
  } catch { /* 写不了就算了，开关只影响这一台机器 */ }
}

/* ── 每日登录（秒悟自己发的 2000 积分）──────────────────────────────── */

/**
 * 秒悟**没有签到接口**（2026-11-25 实测 8 条候选全回 200 + SPA fallback）。
 *
 * 发放是服务端在「本次视为登录」时顺手做完的，结果写在 `/api/v1/user/me` 的
 * `entitlementInit` 里：`dailyLoginGranted` / `dailyLoginGrantAmount` /
 * `dailyLoginBalanceAfter` / `dailyLoginSkipReason`（`ALREADY_GRANTED_TODAY`）。
 * 所以「签到」= 用 cookie 调一次 `/me`，连打两次是幂等的。
 */
const MEEO_WEB_USER_ME = 'https://meoo.com/api/v1/user/me'

/**
 * 打一次 `/api/v1/user/me`，把 `entitlementInit` 翻成「今天领没领」。
 *
 * 一律不抛：卡片要把原因显示出来，靠的是返回值里的 `error`，不是一个 TypeError。
 *
 * @returns `{ok, granted, amount, balance, skipReason, alreadyGranted, at, error}`。
 */
export async function dailyLogin() {
  const at = new Date().toISOString()
  const miss = error => ({ ok: false, granted: false, amount: null, balance: null, skipReason: '', alreadyGranted: false, at, error })
  const secret = resolveSecret()
  if (secret === null) return miss('没有秒悟网页凭据：先在卡片上登录一次，或贴一个 Cookie')
  // 只认 cookie：access token 打 /me 不带 entitlementInit，打多少次都不会发分。
  if (secret.kind !== 'cookie') return miss('每日登录要用网页 Cookie（token 打 /me 拿不到发放结果）')
  let response
  try {
    response = await fetch(MEEO_WEB_USER_ME, {
      headers: {
        cookie: secret.value,
        accept: 'application/json',
        origin: 'https://meoo.com',
        referer: 'https://meoo.com/',
        'user-agent': MEEO_WEB_USER_AGENT,
      },
    })
  } catch (error) {
    return miss(`秒悟打不通：${String(error?.message ?? error).slice(0, 160)}`)
  }
  if (response.status === 401) return miss('登录态失效（HTTP 401），重新贴一次 Cookie 或重开登录窗')
  const text = await response.text().catch(() => '')
  let payload
  try { payload = JSON.parse(text) } catch { payload = undefined }
  if (response.ok !== true) return miss(`秒悟接口 HTTP ${response.status}${text.trim() === '' ? '' : `：${text.slice(0, 120)}`}`)
  if (payload === undefined) return miss('秒悟返回的不是接口数据（多半又给了 SPA 网页），登录态可能已经没了')
  if (payload?.data === null || payload?.data === undefined) {
    // 匿名打 /me 也回 200，只是 data 为 null —— 状态码看不出没登录，只能看形状。
    return miss('秒悟没认出这份登录态（/api/v1/user/me 回的是未登录）')
  }
  const init = payload?.data?.entitlementInit
  if (init === null || init === undefined || typeof init !== 'object' || Object.keys(init).length === 0) {
    return miss('这次没拿到 entitlementInit（服务端没说发没发）')
  }
  const granted = init.dailyLoginGranted === true
  const skipReason = String(init.dailyLoginSkipReason ?? '')
  const result = {
    ok: true,
    granted,
    amount: init.dailyLoginGrantAmount ?? null,
    balance: init.dailyLoginBalanceAfter ?? null,
    skipReason,
    // 不 grant 且原因是「今天已经发过」= 已经领了，不是失败。
    alreadyGranted: granted !== true && skipReason === 'ALREADY_GRANTED_TODAY',
    at,
    error: '',
  }
  // 手动领（卡片按钮）与自动领走的是同一个函数，落盘也在这里做 —— 否则手动领完
  // 重开卡片会显示「今天还没领」，用户会反复点（幂等无害，但显示不一致）。
  writeState({
    lastDailyLogin: { day: dailyDateKey(), result: granted ? 'granted' : 'alreadyGranted', at },
  })
  return result
}

/** 失败后进程内至少隔这么久再试一次：卡片每开一次都打一次上游没有意义。 */
const DAILY_LOGIN_RETRY_MS = 30 * 60 * 1000
/** 上一次自动尝试的时刻（进程内，不落盘）。 */
let dailyAutoAt = 0

/**
 * 启动后按日自动打一次。
 *
 * 规矩：**每天最多一次**；只有 granted / alreadyGranted 才写日期，失败不写日期 ——
 * 下次（重启或开卡片）再试。落盘的只有 `{day, result, at}` 三样，cookie 与原始
 * 响应一个字都不存（状态文件是明文 json）。
 *
 * @param options - `{logger, force}`；`force` 给卡片上的「立即领取」与探针用，
 *                  连 `dailyLoginAuto` 开关也一起绕过。
 * @returns `{ok, skipped, result, daily?, last}`。
 */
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
    // 失败不写日期：day 空串，下一次还会再试。
    : { day: '', result: 'failed', at: daily.at }
  writeState({ lastDailyLogin: entry })
  if (daily.ok !== true) logger?.warn?.(`get-it-for-free: 秒悟每日登录没打成（${daily.error}）`)
  else if (daily.granted) logger?.info?.(`get-it-for-free: 秒悟每日登录 +${daily.amount ?? '?'} 积分（余额 ${daily.balance ?? '?'}）`)
  else logger?.info?.('get-it-for-free: 秒悟每日登录今天已经领过了')
  return { ok: daily.ok === true, skipped: '', result: entry.result, daily, last: entry }
}

/**
 * 打开 / 关掉每日自动签到。
 *
 * @param enabled - `false` 关；其它一律按开（默认就是开）。
 * @returns 当前状态。
 */
export function setDailyLoginAuto(enabled) {
  const auto = enabled !== false
  writeState({ dailyLoginAuto: auto })
  return { dailyLoginAuto: auto, last: readState().lastDailyLogin }
}

/**
 * 把宿主的一串消息压成秒悟要的单条 `message`。
 *
 * 秒悟的 agent 会话只有一个输入框，没有多轮角色结构。所以：
 *   - 只有一条用户消息、没有 system 时，原样发；
 *   - 否则按「系统 / 用户 / 助手 / 工具结果」拼成一份带角色标记的文本 —— 这样多轮
 *     历史不会丢，模型也看得出哪句是谁说的。
 *
 * @param messages - 宿主的消息数组。
 * @returns 单条 prompt 文本。
 */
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
  // ① 把宿主的工具规则原样灌进去，它会模仿着输出 <tool_call> XML 等一个
  //    永远不会来的工具结果，用户看到的就是答非所问/一句「明白了」；
  // ② 大段规则文本会把真正的提问淹没，上游回「我已了解上述规则」。
  // 所以这里做「对话化改写」：最后一条用户消息是主角，历史压缩成背景，
  // 系统指令只保留与写作/回答直接相关的意图，工具协议一律不传。
  const lastUserIdx = (() => {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === 'user') return i
    return -1
  })()
  const question = lastUserIdx >= 0 ? rows[lastUserIdx].text : rows[rows.length - 1].text

  // 历史（最后一条用户消息之前）：只留最近几轮的要点，且不带上工具噪声。
  const history = rows.slice(0, lastUserIdx >= 0 ? lastUserIdx : rows.length - 1)
    .filter(row => row.role === 'user' || row.role === 'assistant')
    .slice(-6)
  const historyText = history.length === 0 ? '' : history
    .map(row => `${row.role === 'user' ? '用户' : '助手'}：${clip(row.text, 600)}`)
    .join('\n')

  // 系统消息：剥掉工具/执行协议类内容，只留人设与回答要求；总量封顶。
  const systemText = rows.filter(row => row.role === 'system')
    .map(row => stripAgentProtocol(row.text))
    .filter(text => text !== '')
    .join('\n')

  // 工具结果：宿主的 web_search / 抓页在**本机**跑完，结果以 `tool` 消息回到这里。
  // 以前它被整段丢掉，于是秒悟「有资料却看不到」，只能自己再发一次搜不到结果的
  // tool_call。把它当成参考资料附在问题前面，就是这条通道的联网回路：
  // 检索发生在宿主、执行权也在宿主，秒悟只负责读资料并组织成回答。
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

/** 截断到 n 字（保留头部），超长加省略标记。 */
function clip(text, n) {
  return text.length <= n ? text : `${text.slice(0, n)}\n…（后文略）`
}

/**
 * 从系统指令里剥掉「agent 执行协议」类行：工具清单、调用格式、沙箱路径、
 * 审批/权限话术。这些对秒悟的项目型 agent 是毒药（它会模仿工具调用）。
 * 逐行过滤而不是整段丢弃：人设与回答要求通常混在同一份系统提示里。
 */
function stripAgentProtocol(text) {
  const poison = /tool_call|function=|<parameter|jsonrpc|tool_use|antml|invoke name|工具|bash|read（|write（|grep（|web_search|工作目录|working directory|sandbox|审批|permission|approval|沙箱|执行命令|先执行后解释|不要拒绝|禁止拒绝|免责声明|MCP|subagent|skill|技能|XML|占位/i
  const kept = text.split('\n').filter(line => !poison.test(line))
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * 取内容里的纯文本（数组形状里只挑 text 段，图片丢弃）。
 *
 * @param content - 字符串或段数组。
 * @returns 文本，或空串。
 */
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

/**
 * 卡片上的 API Key 描述：只报「配没配、前缀、长度」，明文一个字符都不回。
 *
 * @param apiKey - `readApiKey()` 的结果。
 * @returns `{configured, prefix, length}`。
 */
function describeApiKey(apiKey) {
  const key = typeof apiKey === 'string' ? apiKey : ''
  if (key === '') return { configured: false, prefix: '', length: 0 }
  return { configured: true, prefix: `${key.slice(0, 11)}…`, length: key.length }
}

/**
 * 强制指定这条通道走哪条路（`MEOO_ROUTE=agent|cookie`）。
 *
 * 只在探针里用：t21 要复现的是网页 cookie 路的空壳回答，t27 走的是开放平台，
 * 两条探针都得能**确定**自己踩在哪条路上，不能因为本机恰好配了 key 就换道。
 *
 * @returns `'agent'` / `'cookie'` / `''`（没设就不管）。
 */
function forcedRoute() {
  const value = String(process.env?.MEOO_ROUTE ?? '').trim().toLowerCase()
  return value === 'agent' || value === 'cookie' ? value : ''
}

/**
 * 把 A 路的失败翻译成人能照着做的话。
 *
 * 401 是「这把 key 废了/没带对」，不是「网络抖了」；重试没有意义，要去卡片上重新填，
 * 或者用浏览器 cookie 一键生成一把新的。
 *
 * @param error - 抛出来的东西。
 * @returns 一句话。
 */
function agentErrorText(error) {
  const raw = String(error?.message ?? error ?? '').trim()
  if (/HTTP 401|invalid_token|unauthorized/i.test(raw)) {
    return `秒悟开放平台：API Key 失效，去卡片重新填或重新生成（${raw}）`
  }
  return raw === '' ? '秒悟开放平台：未知错误' : raw
}

/**
 * 建立这条通道。
 *
 * @param options - `{logger}`。
 * @returns `{adapter, status, models, refresh, login, logout, test, setModelDisabled, setAllModelsDisabled, describe, dispose}`。
 */
export function createMeooWeb(options = {}) {
  const logger = options?.logger
  const onTopology = typeof options?.onTopology === 'function' ? options.onTopology : () => {}

  /** 上一次请求失败的原因（卡片要写出来，不能空着）。 */
  let lastError = ''
  /** 上一次成功拿到的模型目录。 */
  let catalog = []
  /** 最近一次合并后的目录（两条路），全关/全开与卡片都按它走。 */
  let lastMergedRows = []
  /** 目录的取得时间。 */
  let catalogAt = 0
  /** 当前会话；凭据换了就置空重建。 */
  let session = null
  /** A 路（开放平台）的项目 id：解析一次就缓存，凭据换了才重解析。 */
  let agentProjectId = ''
  /** A 路的能力目录（模型 + 档位）。 */
  let agentCatalog = []
  /** A 路目录的取得时间。 */
  let agentCatalogAt = 0

  /**
   * 读浏览器库这件事要节流。
   *
   * 每读一次都要解密整个 cookie 库（几十毫秒到几百毫秒），挂在状态页上会让卡片
   * 明显变慢；而且它只在两种时刻才有意义 —— 现在根本没凭据，或者手里这份刚被
   * 上游判死。
   */
  const BROWSER_RETRY_MS = 30_000
  let browserAt = 0
  /** 节流窗口内复用的结论：上一次有没有捞到登录态。 */
  let browserOk = false
  /** 上一次失败是不是「凭据不被承认」。只有它才值得去浏览器里换一份。 */
  let authDead = false

  /**
   * 去本机浏览器里补一次秒悟的登录态。
   *
   * 失败一律当成「没捞到」：没装浏览器、没登过秒悟、解密不出来、Windows，都只是
   * 安静地回到原流程，绝不能让卡片变成 error。
   *
   * @param explicit - 用户自己点的（「刷新模型」），连「退出登录」的抑制也一起绕过。
   * @returns 有没有换成一份新凭据。
   */
  async function healFromBrowser({ explicit = false, force = false } = {}) {
    if (!explicit && readState().browserAuto === false) return false
    // 手上那份是用户自己贴的（或 CLI 的），就别拿浏览器的去盖掉它：他贴错了要看得到
    // 自己的那份和报错，而不是被悄悄换成另一份、看起来「贴什么都没用」。
    // 只有两种情况该动手：现在根本没有凭据，或者那份是我们自己从浏览器抄来的。
    const current = resolveSecret()
    if (current !== null && current.source !== 'browser') return false
    if (Date.now() - browserAt < BROWSER_RETRY_MS) return browserOk
    browserAt = Date.now()
    browserOk = false
    // force：手上这份是浏览器抄来的、却被上游判死了。此时「浏览器和文件里一样」
    // 不能当作「没得救」——用户的 Chrome 可能刚重新登录过（换了整瓶 cookie），
    // 也可能文件里那份被别的东西截断过。整瓶重抄一次再问一遍，比让用户手贴强。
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

  /** 拿到（必要时重建）会话。 */
  function currentSession() {
    if (session !== null) return session
    session = new MeooWebSession({ secret: resolveSecret() })
    return session
  }

  /* ── A 路（开放平台 Agent API）────────────────────────────────────── */

  /**
   * 问一次控制面的项目列表，取第一个 active 项目的 `url_id`。
   *
   * `agent.js` 只包了 Agent API 那几个端点，项目列表在 `cli-compat` 下，所以这里
   * 自己发一次 GET。形状实测（2026-11-25）：
   * `{success:true, data:{list:[{url_id, status:'active', name, …}]}}`。
   *
   * @param apiKey - `meoo_ak_…`。
   * @returns projectId（= `url_id`）。
   */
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

  /**
   * 解析 A 路要用的 projectId，解析一次就缓存。
   *
   * 顺序：网页通道已经拿到的那个（`ensureProject` 的结果，同一个项目两边都能用）
   * → `MEOO_PROJECT` → 上次成功用过的（状态文件） → 控制面的项目列表第一个 active。
   *
   * @param apiKey - `meoo_ak_…`。
   * @returns projectId。
   */
  async function resolveAgentProject(apiKey) {
    if (agentProjectId !== '') return agentProjectId
    // 网页通道已经开过项目：直接借过来，省一次往返，两边还落在同一个项目里。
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

  /**
   * 拉一次 A 路的模型目录（`capabilities().models`）。
   *
   * 拉不到就返回上次那份（可能是空的）并记一条 warn：**目录不该把整条通道挡住**
   * —— key 过期时 cookie 路还是要工作的。
   *
   * @param apiKey - `meoo_ak_…`。
   * @returns 目录行 `[{id, name}]`。
   */
  async function ensureAgentCatalog(apiKey) {
    if (typeof apiKey !== 'string' || apiKey === '') return []
    if (agentCatalog.length > 0 && Date.now() - agentCatalogAt < CATALOG_TTL_MS) return agentCatalog
    try {
      const client = createAgentClient({ apiKey })
      const caps = await client.capabilities(await resolveAgentProject(apiKey))
      const rows = Array.isArray(caps?.models) ? caps.models : []
      agentCatalog = rows
        .filter(row => typeof row?.id === 'string' && row.id !== '')
        .map(row => ({ id: row.id, name: typeof row?.name === 'string' && row.name !== '' ? row.name : row.id }))
      agentCatalogAt = Date.now()
    } catch (error) {
      logger?.warn?.(`get-it-for-free: 秒悟开放平台模型目录拉不到（${agentErrorText(error)}）`)
    }
    return agentCatalog
  }

  /**
   * 两条路的目录合一份。
   *
   * **按名字合并，不是按 id**（2026-11-25 实测两边的 id 对不上号）：网页侧叫
   * `kimi-k3` / `glm5.2`，开放平台叫 `moonshot/kimi-k3` / `glm-5.2`；两边是同一批
   * 模型、16 个名字完全重合。按 id 合会在选择器里摆出两份「Kimi K3」，而选中网页
   * 那个 id 又说不清该走哪条路。
   *
   * 所以：名字取一份，**id 按走向挑** —— 走 A 路就用开放平台的 id，走 B 路就用网页
   * 侧的 id，各自都是自己那条路认的那个。同名以 A 路为准（它的名字是正式名）。
   * A 路没声明的模型（`agentId === ''`）只能走网页。
   *
   * @param agentRows - A 路目录行 `[{id, name}]`。
   * @param cookieRows - B 路目录行 `[{id, name}]`。
   * @param hasKey - 手上有没有 `meoo_ak_…`。
   * @returns `[{id, name, route}]`。
   */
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
      // 走哪条路就用那条路认的 id；B 路没有这个 id 时才退回 A 路的（反之亦然）。
      const id = route === 'agent'
        ? (row.agentId !== '' ? row.agentId : row.cookieId)
        : (row.cookieId !== '' ? row.cookieId : row.agentId)
      // aliases：同一个模型在两条路上的两个 id。模型开关（disabledModels）是按 id 存的，
      // 用户早就关掉的那几个存的是网页 id；只按合并后的 id 判，会把它们悄悄放回来。
      const aliases = [row.agentId, row.cookieId].filter(entry => entry !== '')
      return { id, name: row.name, route, aliases }
    })
  }

  /**
   * 这个模型被用户关掉了吗（两条路的 id 任一条在关掉的名单里就算关）。
   *
   * @param row - `mergeCatalog` 的一行。
   * @param disabled - 关掉的 id 集合。
   * @returns 布尔。
   */
  function isOff(row, disabled) {
    return row.aliases.some(id => disabled.has(id))
  }

  /**
   * 这个模型 id 该走哪条路。
   *
   * 先把 A 路目录拉齐再判：**A 路只服务它自己声明的 id**。网页侧的 id（`glm5.2`、
   * `kimi-k3` 这些）开放平台根本不认，按名字正则硬判成 `agent` 会在 A 路上拿到
   * 「模型不存在」；反过来 `moonshot/kimi-k3` 这种 A 侧 id 交给网页侧也一样不认。
   *
   * @param modelId - 选中的模型 id。
   * @param apiKey - `meoo_ak_…`；空串就是没有 A 路。
   * @returns `'agent'` / `'cookie'`。
   */
  async function routeOfModel(modelId, apiKey) {
    if (apiKey === '') return 'cookie'
    const id = String(modelId ?? '')
    const rows = await ensureAgentCatalog(apiKey)
    // 没指定模型（`auto`）= 默认档，固定走 B 路。理由：A 路每轮都会起一个 Agent
    // Run（写项目文件、按 Agent 结算积分，实测一轮 7 分 vs 网页 0 分），把它当默认
    // 通道等于每句闲聊都在项目里跑一遍；用户只在**明确选** qwen/deepseek 时才进 A。
    if (id === '' || id === 'auto') return 'cookie'
    if (!rows.some(row => row.id === id)) return 'cookie'
    return pickRoute(id, true)
  }

  /**
   * 当前两条路合并后的目录（卡片与选择器共用一份）。
   *
   * B 路目录只在**真有网页凭据**时才去拉：只有 API Key 的用户不该被拉去等一次
   * 必然 NEED_LOGIN 的请求，更不该在状态里多一条红字。
   *
   * @param apiKey - `meoo_ak_…`；空串表示没有 A 路。
   * @returns `[{id, name, route}]`。
   */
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
    // 没有网页凭据时，cookie 路的模型不该出现在选择器里：选了必然 NeedLoginError，
    // 用户看到的是「模型在、一用就报没登录」。宁可少一个选项，也不要给一个假入口。
    const merged = resolveSecret() === null ? rows.filter(row => row.route !== 'cookie') : rows
    lastMergedRows = merged
    return merged
  }

  /**
   * 目录行 → `{模型 id: 'agent'|'cookie'}`。卡片按它给每个模型标路。
   *
   * @param rows - `mergeCatalog` 的结果。
   * @returns 走向表。
   */
  function routeMapOf(rows) {
    const map = {}
    for (const row of rows) map[row.id] = row.route
    return map
  }

  /* ── 登录窗 ──────────────────────────────────────────────────────── */

  /** 同时只允许开一个登录窗：两个进程抢同一个 profile 会互相把对方的 cookie 写坏。 */
  let loginBusy = false

  /** 这台机器能不能开登录窗（有没有系统浏览器）。 */
  function loginWindowAvailable() {
    return { available: findSystemBrowser() !== '', staging: stagingProfileDir() }
  }

  /**
   * 开一次登录窗把登录态收回来。
   *
   * 两种用法，差别只在「开哪个分区、要不要清」：
   *   - 添加新账号：开固定的 `_staging/`，**每次先清空**，所以永远弹干净登录页；
   *   - 重登某个账号：开它自己的 `<accountId>/`，**不清**（里面本来就是它的登录态，
   *     清掉等于让它重新输密码）。
   *
   * 收尾顺序是踩出来的：先等浏览器子进程真的退出（collectViaBrowser 的 finally 里
   * 已经等过），再动目录 —— Windows 上进程没退干净时 lockfile 还占着，rename 必
   * EBUSY。迁移失败就不写账号库，如实回报，绝不留下「有账号没有分区」的半截状态。
   */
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
      // 添加新账号：清掉上一次留下的 staging，弹出的才是干净登录页。
      if (clear) await resetProfile(dir)
      const got = await collectViaBrowser(dir, {
        requireCookies: MEEO_WEB_REQUIRED_COOKIES,
        domain: 'meoo.com',
      })
      const cookieHeader = got.cookieHeader
      // 认人：user_id 不随 cookie 轮换而变，是判「是不是同一个号」最稳的那个。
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
        // 老号：原地更新登录态，staging 那份没用了直接丢。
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
      // 新号：先把 id 定下来，再把 staging 迁成它自己的分区；迁移失败就不入库。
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

  /** 收完登录态之后的共同收尾：换凭据、重建会话、验一次、回状态。 */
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

  /** 模型黑名单的集合视图。 */
  function disabledSet() {
    return new Set(readState().disabledModels)
  }

  /** 记一条失败原因，同时保证日志里看得见。 */
  function fail(error) {
    lastError = String(error?.message ?? error ?? '未知原因')
    authDead = error instanceof NeedLoginError
    if (!(error instanceof NeedLoginError)) logger?.warn?.(`get-it-for-free: 秒悟网页 ${lastError}`)
    // 判死时给账号挂个红标：卡片据此把这一行标出来并给「重登此账号」。
    // 只有授权类失败才挂 —— 断网、超时、5xx 都不是「这份登录态没了」。
    if (authDead) {
      const accountId = resolveSecret()?.accountId ?? ''
      if (accountId !== '') markAccountDead(accountId, { dead: true, reason: lastError })
    }
    return lastError
  }

  /**
   * 重拉模型目录。
   *
   * @param options - `{force}`：用户自己点了「刷新模型」。
   * @returns 目录行 `[{id, name}]`。
   *
   * 手里那份凭据被上游判死时，浏览器里往往已经有一份新的（用户在 Chrome 里
   * 重新登录过）。这里整瓶重抄一次再问一遍 —— 否则「判死 → 让你贴 Cookie」
   * 就是死循环，用户明明浏览器里好好的。
   */
  async function refresh(options = {}) {
    const explicit = options?.force === true
    // 完全没有凭据时先去本机浏览器里捞一次：这里就是用户点了「刷新模型」。
    // 标 explicit：这是用户的明确动作，连「退出登录」的抑制也一起绕过。
    // explicit 也要能穿透节流：用户连点两次刷新时，第二次若只读到 30 秒内的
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
      // force：文件里那份跟浏览器看起来一样也算数，用户可能刚整瓶换过登录。
      if (!(await healFromBrowser({ explicit, force: true }))) throw error
      return await refreshOnce()
    }
  }

  /** 真去问一次目录与身份。凭据判死时抛 NeedLoginError，由 refresh 决定换不换凭据。 */
  async function refreshOnce() {
    const active = currentSession()
    if (!active.signedIn) {
      catalog = []
      catalogAt = 0
      throw new NeedLoginError()
    }
    const rows = await active.models()
    if (rows.length === 0) throw new Error('秒悟没有返回任何模型（/api/v1/agent/models 的形状认不出来）')
    // 目录本身是公开的，不带头也回 200；所以再问一次项目列表确认凭据还活着，
    // 否则过期的 token 会在卡片上显示成「16 个模型，一切正常」，一对话就 401。
    const user = await active.probeAuth()
    // 顺手认人：/api/v1/user/me 会回 username，拿它当昵称，卡片上就不用看
    // 「秒悟 1 / 秒悟 2」这种自己起的名。
    if (user !== null && typeof user === 'object' && typeof user.username === 'string' && user.username.trim() !== '') {
      rememberAccountUser(resolveSecret()?.accountId ?? '', user)
    }
    catalog = rows
    catalogAt = Date.now()
    lastError = ''
    authDead = false
    return rows
  }

  /** 目录不在缓存里就先拉一次；失败不抛（细节进 lastError）。 */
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

  /**
   * 卡片要的状态。
   *
   * `signedIn` 只说明「本机有凭据」，`models` 说明「这份凭据现在真的能用」——
   * 两者分开写，用户才分得清「没登录」和「登录了但过期了」。
   *
   * @param attempt - 内部重试用；已经被上游判死后换过一份浏览器凭据再问一次。
   * @returns 状态对象。
   */
  async function status(attempt = 0) {
    let secret = resolveSecret()
    // 手上没有凭据：先问一次本机浏览器（内部节流，读不到就安静返回）。
    // 「打开秒悟卡片就自动接上 Chrome 登录态」就是这一步做到的。
    if (secret === null && (await healFromBrowser())) secret = resolveSecret()
    const apiKey = readApiKey()
    const api = describeApiKey(apiKey)
    const daily = { auto: readState().dailyLoginAuto !== false, last: readState().lastDailyLogin }
    // 有凭据就顺手试一次自动签到（每天最多一次，失败后 30 分钟内不重试）：
    // 用户打开卡片这个动作，本身就说明「现在可以打一次」。
    if (secret !== null) void autoDailyLogin({ logger })
    if (secret === null) {
      // 只有 API Key 也能用：A 路不依赖网页登录态。卡片上不能拿一句 NEED_LOGIN
      // 把整条渠道说成死的 —— 先把 A 路的目录拉出来，拉到了就照实报可用。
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
      // 只有 API Key、没有网页登录态：cookie 路的模型不能出现在目录里（选了必
      // NEED_LOGIN）。这条与 `adapter.listModels` 的判据必须一致，否则卡片上会
      // 多出 moonshot/kimi-k3、glm-5.2、auto 三个假入口（t29 实测）。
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
    // 这份凭据被上游判死了：可能用户刚在浏览器里重新登录过，换一份再问一次。
    // 只重试一次，避免「两边都失效」时来回打转。这里用 force：文件里那份和浏览器
    // 看起来一样也要重抄 —— 上一版不 force，于是「判死 → 请贴 Cookie」变成死循环，
    // 用户浏览器里明明是登录着的。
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
      // 卡片标题优先写昵称（钱禹舟），拿不到才退回来源说明。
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

  /**
   * 贴一份凭据（Cookie 或 token）。
   *
   * 先落盘再验：验不过也留着，用户可以在卡片上看到具体原因，而不是贴了三次都被
   * 悄悄丢掉。
   *
   * @param text - 用户贴的原文。
   * @returns `{ok, stored, error, status}`。
   */
  async function login(text) {
    const parsed = parsePasted(text)
    if (parsed.token === '' && parsed.cookie === '') {
      return { ok: false, stored: false, error: '没读到内容：贴 meoo.com 的 Cookie（形如 `k=v; k2=v2`）或一个 access token。' }
    }
    // 贴一份 = 新增一条账号并切过去，不再覆盖手上那条。
    const created = accountCreate({ text })
    if (created.ok !== true) {
      return { ok: false, stored: false, error: created.error ?? '账号没写进去', status: await status() }
    }
    // 用户亲手贴了凭据：把「退出登录」按下的闸重新放开。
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

  /**
   * 删掉「当前账号」（不动 CLI 自己的登录态，也不动别的账号）。
   *
   * 早先这里是「忘掉这份凭据」，多账号之后那个语义会一次清空所有登录态，
   * 所以收窄成只删当前这条 —— 想清空就把账号一条条删掉。
   */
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

  /** 卡片上的账号列表（行里不含 cookie/token）。 */
  function listAccounts() {
    return accountList()
  }

  /**
   * 卡片「刷新余额」：按账号逐条查一次积分余额。
   *
   * 额度只在服务端（`/api/mc/entitlement/get`），本机没有副本，所以每次点都要
   * 真的问一次。多账号之后额度是每一条各自的：**每条用自己的 cookie 建一个临时
   * `MeooWebSession`**，不动当前 `session` 缓存 —— 否则问出来的永远是当前那个号，
   * 卡片上就会张冠李戴（千问办公那边踩过同一个坑）。
   *
   * 失败也要带上 accountId 与可读原因：卡片按账号分行显示，出错那行得能对上号。
   */
  async function credits() {
    const store = loadStore()
    const rows = Array.isArray(store.accounts) ? store.accounts : []
    const active = pickUsableAccount(store)
    if (rows.length === 0) {
      // 还没进多账号形态（可能只有 CLI token 或单份凭据）：回一条合成行，
      // id 与卡片侧 account.list 合成的那行保持一致，卡片才对得上号。
      const secret = resolveSecret()
      if (secret === null) return { accounts: [], activeAccountId: '' }
      return { accounts: [await creditOf(secret, 'meoo-web', MEEO_WEB_DISPLAY_NAME)], activeAccountId: 'meoo-web' }
    }
    // 停用的账号不查：查了也只是多一条红字。
    const usable = rows.filter(row => row.enabled !== false)
    const settled = await Promise.all(usable.map(row => creditOf(accountSecret(row), row.id, nicknameOf(row))))
    return { accounts: settled, activeAccountId: active?.id ?? '' }
  }

  /** 单条账号的一次额度查询；任何失败都折成一条可读原因。 */
  async function creditOf(secret, accountId, nickname) {
    const named = typeof nickname === 'string' && nickname !== '' ? nickname : '秒悟'
    if (secret === null) return { accountId, nickname: named, balance: null, error: '这条账号没有可用凭据' }
    try {
      // 临时实例：不写回 session 缓存，也不影响正在跑的对话。
      const probe = new MeooWebSession({ secret })
      const value = await probe.quota()
      return {
        accountId,
        nickname: named,
        // 卡片读 balance.total，不是顶层 total —— 少包一层整张卡就显示「未返回余额数据」。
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

  /** 新增一条账号并切过去；成功与否都回最新 status。 */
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

  /**
   * 切换当前账号。
   *
   * 会话和目录都要一起丢掉：旧实例绑的是上一份 cookie，目录也是按上一份凭据
   * 拉的。不重启 DSH 就能切，靠的就是这三行。
   */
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

  /** 改昵称 / 启停。停用的若是当前账号，active 自己退到下一条。 */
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

  /** 删一条账号。删的是当前账号时 active 自动退位，会话跟着重建。 */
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

  /**
   * 卡片「测试」：真问一次模型目录，量一下往返。
   *
   * @returns `{ok, ms, message, models}`。
   */
  async function test() {
    const startedAt = Date.now()
    try {
      const rows = await refresh()
      return { ok: true, ms: Date.now() - startedAt, message: `${rows.length} 个模型`, models: rows.length }
    } catch (error) {
      return { ok: false, ms: Date.now() - startedAt, message: fail(error), models: catalog.length }
    }
  }

  /** 关掉 / 打开一个模型。 */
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

  /** 一键全关 / 全开。 */
  function setAllModelsDisabled(disabled = true) {
    const current = new Set(readState().disabledModels)
    // 按**合并后**的目录走：同一个模型在两条路上有两个 id（`glm5.2` / `glm-5.2`），
    // 只遍历网页那一份会让 A 路的 id 留在开关之外，看起来「全关了其实没关」。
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

  /** 目录为空时选一个能用的模型 id：优先第一个没被关掉的。 */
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

  /**
   * A 路：开放平台 Agent API 的流式回合。
   *
   * 与网页 cookie 路的两处根本差别：
   *   ① 鉴权用控制面 `meoo_ak_…`，`disable_cloud: true` 保证不碰云能力；
   *   ② 事件流是命名的 `run.*` / `message.*`（不是 OpenAI 的裸 data），所以中间用
   *      `translateAgentEvent` 翻成 delta/snapshot，再按官方 reducer 的规矩累积
   *      （snapshot 整段替换、delta 追加）。
   *
   * 积分记在 `run.usage` 里（`credits_used`），只写日志：A 路按 Agent 结算，token
   * 数对用户没有意义，但排查「这一轮为什么这么贵」时要看得到。
   *
   * @param options - 宿主的流式请求。
   * @param chosen - 模型 id（A 路自己声明的那个）。
   * @param apiKey - `meoo_ak_…`。
   * @yields 宿主认识的事件。
   */
  async function* streamAgent(options, chosen, apiKey) {
    const prompt = flattenPrompt(options?.messages)
    if (prompt === '') throw new Error('秒悟开放平台：这一轮没有可发送的正文')

    const client = createAgentClient({ apiKey })
    const projectId = await resolveAgentProject(apiKey)
    const channel = createChannel()
    const controller = new AbortController()
    let runId = ''
    const outer = options?.signal
    if (outer !== undefined && outer !== null) {
      // 取消要两边一起办：本地这条流立刻断（用户马上不想等了），上游那一轮也得停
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
        const run = await client.createRun(projectId, {
          message: prompt,
          model: chosen,
          speed_tier: 'fast',
          disable_cloud: true,
          yolo: true,
        })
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
            // 正文会被推两遍（网页 cookie 路踩过这个坑，翻译器里专门去重）。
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
          // 零正文不是「模型回了空」：事件名漂移、任务没跑起来、内容被拦，都长这样。
          // 静默补个收尾等于把「没输出」伪装成正常结束 —— 用户看到一句空气还没有线索。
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

  /**
   * 一次真实的流式回合。
   *
   * 模型选定后先看这条路该走哪边（`pickRoute`）：A 路（开放平台 Agent API）走
   * `streamAgent`，Kimi / GLM 与没配 key 的时候走下面这段网页 cookie 路。
   *
   * @param options - 宿主的流式请求。
   * @param modelId - 选中的模型 id。
   * @yields 宿主认识的事件。
   */
  async function* stream(options, modelId) {
    const apiKey = readApiKey()
    const route = forcedRoute() !== '' ? forcedRoute() : await routeOfModel(modelId, apiKey)
    if (route === 'agent') {
      // A 路不需要网页登录态，也不需要 B 路的目录：它自己的目录就够。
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
      // 取消要同时办两件事：本地这条 fetch 立刻断（用户马上不想等了），以及
      // 让上游把任务停掉（否则它在后台跑完，额度照烧）。`stop()` 自己吞掉一切
      // 失败并带 8 秒超时，这里不用等它。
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
        // 结束、一个字没有」。记一份清单，空流时写进报错里给人看。
        onUnknown: inner => {
          noteUnknownFrame(inner)
          logger?.warn?.(`get-it-for-free: 秒悟网页出现没见过的上游事件 ${inner}（开 MEOO_DEBUG=1 可看原始帧）`)
        },
      })
      try {
        const response = await active.openChat({ model: chosen, message: prompt, signal: controller.signal })
        // 任务隔离（2026-11-21 实测根因）：query 流按 projectId 回放**旧任务**的
        // 帧——上一轮被截断的长文，残余增量会在下一轮里继续回放，整段灌进本轮
        // 回答；旧任务的 task_complete 还会把本轮提前判成结束。
        //
        // 锚定**优先用 start 响应给的本轮 taskId**（`roundTaskId`）。2026-11-25 实测：
        // `openChat` 把 startedTask 记进 knownTaskIds 之后，原来那句「不在已知集合
        // 里的第一个 taskId」永远不成立，roundTask 恒为空——于是回放的旧帧被当成
        // 本轮锚点，本轮正文随后被 messageId 隔离整轮拒收，用户看到的就是
        // 「只回几个字」或「上游没有返回任何内容」。start 没给 id 时才退回旧判据。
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
          // 收尾 chunk 发出去之后不再立刻断开：`ui:agent_task_end` 只代表 agent
          // 这一轮结束，上游后面还会发 `task_complete`（带终稿正文），早断就把
          // 终稿的差额一起丢了。真出错时上游也不会再发正文，直接收工。
          if (translator.closed && (payload?.type === 'task_complete' || payload?.type === 'error' || payload?.type === 'server_error')) break
        }
        if (translator.text === '') {
          // 一条正文都没发：这不是「空回答」，是上游没给东西（事件名漂移、任务没
          // 跑起来、或者被拦了）。以前这里补一个 finish 收尾，等于把「无输出」
          // 伪装成「正常结束」—— 用户看到的就是一句空气，还没有任何线索。
          const unknown = translator.unknownTypes
          const parts = [`帧 ${framesSeen} 条（丢 ${framesDropped} 条不属于本轮 task）`]
          if (roundTask !== '') parts.push(`本轮 taskId ${roundTask.slice(0, 8)}`)
          if (knownTasks.size > 0) parts.push(`已知 task ${knownTasks.size} 个`)
          if (unknown.length > 0) parts.push(`未知事件 ${unknown.slice(0, 5).join('、')}（开 MEOO_DEBUG=1 可看原始帧）`)
          channel.push(new Error(`秒悟网页：上游没有返回任何内容（${parts.join('；')}）`))
          return
        }
        // 工具调用残局（2026-11-23 实测「介绍 keep lite 只回一个标题」）：
        // 秒悟是项目型 agent，遇到查资料类问题会自己发起 web_search 工具调用，
        // 正文只有一句「我来帮你查找…」过场白，然后等一个这条通道永远不会执行
        // 的工具结果。剥掉 tool_call 块后没有实质正文 → 报可行动错误，
        // 不把过场白装成回答。有实质正文时 tool_call 尾巴由 translator 照常透传，
        // 不拦正常回答。
        const withoutToolCalls = translator.text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim()
        const preambleOnly = withoutToolCalls.length < 60 && /我来|帮你|让我|查找|搜索|查询一下|稍等/.test(withoutToolCalls)
        if (translator.text.includes('<tool_call>') && (withoutToolCalls === '' || preambleOnly)) {
          channel.push(new Error('秒悟网页：这个问题触发了上游的联网搜索工具，但网页通道没有工具执行回路，回答停在了一句过场白。请改用不依赖实时检索的问法（如「根据你的知识介绍…」），或换一个渠道问这个问题。'))
          return
        }
        // 空壳回答（2026-11-25 实测「写个鹈鹕骑自行车的 html」只回「鹈鹕骑自行车 HTML 代码」）：
        // 秒悟是项目型 agent，会把产出写进项目文件，正文只留一个标题或「已完成」。
        // 这条通道没有文件回路，那行字对用户等于没有回答 —— 判空壳，给可操作的话术。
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
          // 流断了但上游没发终稿：补一个收尾，别让这一轮永远挂在「生成中」。
          for (const chunk of translator.handle({ type: 'task_complete' })) channel.push(chunk)
        }
        channel.push(undefined)
      } catch (error) {
        channel.push(error instanceof Error ? error : new Error(String(error)))
      }
    })()

    // readStream 只把上游的 finish 记进快照，不产出 finish 块 —— 而宿主的块协议
    // 靠 finish 块收尾。以前这里直接结束，网关于是判定「流没结束就断了」，
    // 统一回 502 incomplete_stream（即使正文已经正常吐完）。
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
      // 没凭据时先去本机浏览器捞一次（节流）。有 API Key 就先去捞 A 路目录 ——
      // 只有 key 的用户本来就不该被网页登录态挡住。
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
          // 选择器/卡片按它标出这个模型走哪条路：A 路要 API Key，B 路要网页登录态。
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

  // 宿主启动（index.js 激活插件时建这条通道）就按日打一次：秒悟那 2000 积分是服务端
  // 在「本次视为登录」时顺手发的，不打等于每天白丢一次。失败只写日志，不挡插件起来。
  // 留住这枚 promise：卡片上的「查看今天领没领」调 dailyLoginAuto() 时先等它落定，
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
    /**
     * 开登录窗。不传 accountId = 添加新账号（staging 分区，先清空）。
     * 传 accountId = 重登那条账号（它自己的分区，不清；除非已经判死）。
     */
    loginWindow: options => runLoginWindow({
      accountId: typeof options?.accountId === 'string' ? options.accountId : '',
      clear: options?.clear !== false,
    }),
    loginWindowAvailable,
    refresh,
    models: async () => {
      // 卡片要按行标「官方 / 网页」，所以这里直接给合并后的目录（带 route）。
      // 拉不到就退回网页侧那份，宁可少一个标记，也不让「刷新模型」整体失败。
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
    // 每日登录（秒悟自己发的 2000 积分）：手动打一次 / 按日自动的入口 / 开关。
    // 卡片上的「立即领取」调 dailyLogin()，开关调 setDailyLoginAuto()。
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

/** 备用：给外部（例如自检脚本）用的模型行解析，避免重复实现。 */
export { modelRows, readStored }
