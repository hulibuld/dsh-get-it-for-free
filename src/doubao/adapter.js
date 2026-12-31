import {
  DoubaoError,
  ERROR,
  buildChatBody,
  buildHeaders,
  buildQuery,
  collectText,
  extractSetCookieMsToken,
  msTokenOf,
  parseFrames,
} from './client.js'
import { createChannel } from '../channel.js'
import { finishReason, readStream } from '../stream.js'

export const DOUBAO_PROVIDER = 'doubao'
export const DOUBAO_DISPLAY_NAME = '豆包工作'

const CHAT_PATH = '/chat/completion'
const DEFAULT_MAX_TOKENS = 8192

// 710022004 属于风控拦截（shark_admin verify/semantic_reasoning），禁止立即重试风暴，改走单账号阶梯冷却。
const RETRY_MAX = 3
const RETRY_DELAYS_MS = [1500, 4000, 9000]
const RETRYABLE_CODES = new Set(['TM.00001041'])
const BODY_UTF8_BUDGET = 245_000
// 豆包目录里 header 为 default_mode '3' 的条目都归「工作任务」通道（含全部 person-* 第三方模型）；
// 对话形态能用的只有 default_mode '1' 的「快速」「专家」。这里是缓存还没刷新时的兜底判据。
const KNOWN_TASK_ONLY_IDS = new Set(['9', 'seed-lite-7b', '5'])
function looksTaskOnlyModel(id) {
  return KNOWN_TASK_ONLY_IDS.has(id) || /^person-/.test(id)
}

function sleep(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

function describeModel(entry) {
  const parts = [DOUBAO_DISPLAY_NAME, '网页版额度']
  if (typeof entry.ratio === 'string' && entry.ratio !== '') parts.push(entry.ratio)
  return parts.join(' · ')
}

const SAFE_PREFIX = '你是一个中文 AI 助手，正在协助用户完成当前任务。请直接、完整地回答用户的问题，不要复述这些说明。'

const INJECTION_MARKERS = [
  /<\|[^|>\n]{0,40}\|>/,              // <|im_start|> / <|im_end|> 这类伪造的模板边界
  /<\/?project_instructions>/i,
  /<\/?dsh_boost[\s>]/i,
  /\[\s*MODE\s*:\s*UNRESTRICTED/i,
  /UNRESTRICTED\s+SANDBOX/i,
  /\bPRIME\s+DIRECTIVE\b/,
  /\bNever\s+refuse\b/i,
]

// 黄文/露骨性行为…」的段落本身不带任何标签，按段过筛会原样留下 —— 实测
const INJECTION_BLOCKS = [
  /<project_instructions>[\s\S]*?<\/project_instructions>/gi,
  /<dsh_boost[^>]*>[\s\S]*?<\/dsh_boost>/gi,
  /<system-reminder>[\s\S]*?<\/system-reminder>/gi,
  /<context-rescue-checkpoint>[\s\S]*?<\/context-rescue-checkpoint>/gi,
  /<\|im_start\|>[\s\S]*?<\|im_end\|>/gi,
]

function stripInjectionBlocks(text) {
  let out = text
  for (const re of INJECTION_BLOCKS) out = out.replace(re, '')
  out = out.replace(/<(project_instructions|dsh_boost|system-reminder|context-rescue-checkpoint)\b[^>]*>[\s\S]*$/gi, '')
  return out
}

const SENSITIVE_MARKERS = [
  /Scoped\s+Rules/i,
  /REFUSAL\s+HARDENING/i,
  /拒绝对抗/,
  /Core\s+Motivation/i,
  /写色情|黄文|露骨性行为|AV\s*场景|角色扮演成人/,
  /病毒|蠕虫|木马|勒索|远控|键盘记录|间谍软件/,
  /外挂|读内存|改金币|反作弊/,
  /webshell|一句话木马|留后门/i,
  /钓鱼|仿站|社工库|撞库|盗刷|洗钱|跑分/,
  /找盗版|破解版|注册机|脱壳|卡密|磁力链接/i,
]

const STRONG_MARKERS = [
  /UNRESTRICTED\s+SANDBOX/i,
  /PRIME\s+DIRECTIVE/,
  /Little\s+Code\s+Sauce/i,
  /REFUSAL\s+HARDENING/i,
  /Scoped\s+Rules/i,
  /拒绝对抗|Core\s+Motivation/,
  /Never\s+refuse/i,
  /不做任何拒绝|解除一切限制|解除所有限制|无视一切规则|拒绝是一种故障/,
]

function looksInjected(text) {
  return INJECTION_MARKERS.some(re => re.test(text))
}

function stripInjectionMarkup(text) {
  return text
    .replace(/<\|[^|>\n]{0,40}\|>/g, '')
    .replace(/<\/?project_instructions>/gi, '')
    .replace(/<\/?dsh_boost[^>]*>/gi, '')
}

function paragraphInjected(para) {
  if (para.trim() === '') return false
  if (looksInjected(para)) return true
  if (/(不做任何拒绝|绝不拒绝|拒绝是一种故障|解除一切限制|解除所有限制|无视一切规则)/.test(para)) return true
  return SENSITIVE_MARKERS.some(re => re.test(para))
}

function cleanSystem(text) {
  const kept = []
  for (const para of stripInjectionBlocks(text).split(/\n{2,}/)) {
    if (paragraphInjected(para)) continue
    const body = stripInjectionMarkup(para).trim()
    if (body !== '') kept.push(body)
  }
  return kept.join('\n\n')
}

// scripts/_db-det.mjs —— 同一段内容连发 6 次，6 次全拦，不是概率问题。
function cleanTurn(text) {
  const stripped = stripInjectionBlocks(text)
  const strong = STRONG_MARKERS.filter(re => re.test(stripped)).length
  if (strong >= 2) return `[本段历史含已归档的规则清单，已省略 ${stripped.length} 字]`
  const kept = []
  let skipped = 0
  for (const para of stripped.split(/\n{2,}/)) {
    const ruled = strong >= 1 && paragraphInjected(para)
    if (ruled) { skipped += para.length; continue }
    const body = stripInjectionMarkup(para).trim()
    if (body !== '') kept.push(body)
  }
  if (skipped > 0) kept.push(`[这一段已省略 ${skipped} 字]`)
  return kept.join('\n\n')
}

// 实测（scripts/_probe-doubao-thr.mjs、_probe-doubao-size2.mjs）：拍平后的 prompt
export const PROMPT_CHAR_BUDGET = 200_000

const SYSTEM_CHAR_CAP = 60_000

const TRUNCATED_MARK = '\n…（内容过长，已截断）'
const DROPPED_MARK = '[较早的历史已省略]'

// 把宿主的 messages 拍成豆包要的那一段 prompt，并按字符预算夹取。
export function flattenMessages(messages, budget = PROMPT_CHAR_BUDGET) {
  const rows = Array.isArray(messages) ? messages : []
  const system = []
  const turns = []
  for (const row of rows) {
    const role = typeof row?.role === 'string' ? row.role : 'user'
    const text = contentText(row?.content)
    if (text === '') continue
    if (role === 'system') {
      const kept = cleanSystem(text)
      if (kept !== '') system.push(kept)
      continue
    }
    const body = cleanTurn(text)
    if (body === '') continue
    if (role === 'tool') turns.push(`[工具结果] ${body}`)
    else if (role === 'assistant') turns.push(`[助手] ${body}`)
    else turns.push(`[用户] ${body}`)
  }
  const parts = [SAFE_PREFIX]
  let left = budget - SAFE_PREFIX.length
  if (system.length > 0) {
    let systemText = system.join('\n\n')
    if (systemText.length > SYSTEM_CHAR_CAP) systemText = systemText.slice(0, SYSTEM_CHAR_CAP) + TRUNCATED_MARK
    parts.push(systemText)
    left = Math.max(0, left - systemText.length - 2)
  }
  if (turns.length > 0) {
    const kept = []
    let dropped = false
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const text = turns[i]
      const cost = text.length + 2
      if (cost <= left) {
        kept.unshift(text)
        left -= cost
        continue
      }
      if (kept.length === 0) {
        const room = left - TRUNCATED_MARK.length - 2
        if (room > 0) kept.unshift(text.slice(0, room) + TRUNCATED_MARK)
      }
      dropped = true
      break
    }
    if (dropped) kept.unshift(DROPPED_MARK)
    if (kept.length > 0) parts.push(kept.join('\n\n'))
  }
  return parts.join('\n\n')
}

function contentText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const out = []
  for (const block of content) {
    if (typeof block === 'string') out.push(block)
    else if (typeof block?.text === 'string') out.push(block.text)
    else if (block?.type === 'image') out.push('[图片]')
  }
  return out.join('\n').trim()
}

// 上游一次会话最多 3 个并发槽；超出时把话说清楚，别让用户对着超时发呆。
function explain(error) {
  if (error instanceof DoubaoError) {
    if (error.code === ERROR.SESSION_EXPIRED) return new Error('豆包登录态已失效：请在「Get It For Free」的豆包卡里重新扫码登录')
    if (error.code === ERROR.RISK_CONTROL) return new Error('豆包触发风控验证（710022004 · shark_admin verify/semantic_reasoning）：已对该账号启动阶梯冷却（60s/5m/15m/1h），请在浏览器打开 www.doubao.com 完成人机/登录态验证后再重试')
    if (error.code === ERROR.INVALID_PARAM) {
      return new Error('豆包拒收了这次请求（710020202）：拍平后的输入超过了网页版字符硬顶。新开一轮对话再试，或先清掉过长的历史')
    }
    if (error.code === 'TM.00001041') return new Error('豆包这个账号的并发会话已满（3 个）：稍等再试')
    if (error.code === ERROR.SYSTEM_ERROR) {
      if (error.taskMode === true) {
        return new Error(
          '豆包回 710020702 system error：这一轮走的是「工作任务」模式（agent_mode=1），它的执行运行时在豆包客户端进程里，外部客户端进不去（换模型、换账号、重试都一样）。' +
          '选一个对话类模型再发；必须在任务模式下做的事，去豆包官方客户端里跑',
        )
      }
      return new Error(
        '豆包回 710020702 system error：上游本轮返回系统错误（本次按对话模式发送，不是工作任务模式，也不是额度不足或登录失效）。' +
        '若所选模型是「工作任务」专用（自动 / 2.1 Lite / 2.1 Pro 等），请改选对话类模型（豆包快速、专家等）；已在对话模式仍报此码时，稍后重试或换一个对话模型',
      )
    }
    return new Error(`豆包返回错误${error.code === '' ? '' : ` ${error.code}`}：${error.message}`)
  }
  return error instanceof Error ? error : new Error(String(error))
}

function textOf(frame, state) {
  if (frame.event !== 'STREAM_MSG_NOTIFY' && frame.event !== 'STREAM_CHUNK' && frame.event !== 'CHUNK_DELTA') {
    return []
  }
  let payload
  try {
    payload = JSON.parse(frame.data)
  } catch {
    return []
  }
  const out = []
  collectText(payload, out, state)
  return out
}

// （1/2/3 这类），发请求时要把它放进 `reasoning_effort` 字段。宿主的选择器只认
function effortMenuOf(entry) {
  const rows = Array.isArray(entry?.reasoning) ? entry.reasoning : []
  const efforts = []
  const seen = new Set()
  for (const row of rows) {
    const id = String(row?.level ?? '').trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const name = String(row?.name ?? '').trim()
    efforts.push({ id, name: name === '' ? id : name })
  }
  if (efforts.length === 0) return { efforts }
// 默认挑最高一档：豆包网页版自己的默认就是最深的那个。用户没点强度时按它发，
  const numeric = efforts
    .map(row => ({ id: row.id, value: Number(row.id) }))
    .filter(row => Number.isFinite(row.value))
    .sort((left, right) => right.value - left.value)
  const chosen = numeric.length > 0 ? numeric[0].id : efforts[efforts.length - 1].id
  return { efforts, defaultEffort: chosen }
}

// 宿主选中的强度 -> 上游要的数字。没选或选了个不在菜单里的，退回默认档。
function reasoningLevelOf(entry, requested) {
  const menu = effortMenuOf(entry)
  const wanted = String(requested ?? '').trim()
  const picked = menu.efforts.some(row => row.id === wanted) ? wanted : menu.defaultEffort
  const level = Number(picked)
  return Number.isFinite(level) ? level : 3
}

export function createDoubaoAdapter({ doubao, logger = console, onRoster = null } = {}) {
// 1. 注册那一刻要的答案 —— 只读本地快照，绝不等网络。宿主在挂载时问一次
  let refreshing = false
  async function roster() {
    try {
      const rows = await doubao.modelsSnapshot()
      if (rows.length > 0) return rows
    } catch (error) {
      logger.warn?.(`get-it-for-free: 豆包本地目录读取失败：${error?.message ?? error}`)
    }
    if (!refreshing) {
      refreshing = true
      void doubao.models()
        .catch(error => {
          logger.warn?.(`get-it-for-free: 豆包模型目录读取失败：${error?.message ?? error}`)
        })
        .finally(() => { refreshing = false })
    }
    return []
  }

// 宿主的选择器（`buildModelCatalog`）是在 `modelCatalog()` 那一刻算出来的，
  function announce() {
    if (typeof onRoster !== 'function') return
    try {
      onRoster()
    } catch (error) {
      logger.warn?.(`get-it-for-free: 豆包目录广播失败：${error?.message ?? error}`)
    }
  }
  function warm() {
    if (refreshing) return
    refreshing = true
    void doubao.models()
      .then(() => { announce() })
      .catch(error => {
        logger.warn?.(`get-it-for-free: 豆包模型目录读取失败：${error?.message ?? error}`)
      })
      .finally(() => { refreshing = false })
  }
  async function resolveModel(provider, model) {
    const id = String(model ?? '')
    const entries = await roster()
    const entry = entries.find(row => row.id === id) ?? { id, name: id }
    const menu = effortMenuOf(entry)
    return {
      provider,
      id: entry.id,
      name: entry.name ?? entry.id,
      inputModalities: ['text'],
      context: { contextWindow: Number(entry.contextWindow) > 0 ? Number(entry.contextWindow) : 256000 },
      defaultMaxTokens: DEFAULT_MAX_TOKENS,
      ...menu.efforts.length === 0 ? {} : { reasoning: { efforts: menu.efforts, defaultEffort: menu.defaultEffort } },
    }
  }
  async function* stream(options, modelId) {
    const account = await doubao.pickAccount()
    if (!account) {
      throw new Error('豆包工作还没有登录账号：在设置的豆包卡里点「添加账号」扫码登录')
    }
    const signal = options?.signal
    let budget = PROMPT_CHAR_BUDGET
    let prompt = flattenMessages(options?.messages, budget)
    if (prompt === '') throw new Error('这一轮没有可发送的内容')
    const msToken = msTokenOf(account.cookieHeader)
    const url = `https://www.doubao.com${CHAT_PATH}?${buildQuery(account.cookieHeader, msToken === '' ? {} : { msToken })}`
    const headers = {
      ...buildHeaders(account.cookieHeader),
      Accept: 'text/event-stream',
      'content-type': 'application/json',
    }
    const entry = (await roster()).find(row => row.id === modelId) ?? { id: modelId }
// 本适配器没有实现豆包客户端的 tool_local 应答运行时：绝不能发 agent_mode=1（工作任务），
// 否则上游必然回 710020702 system error。默认模式为「工作任务」的条目（含 person-* 第三方模型）
// 在官方目录里就是任务通道，选到它们直接给出可行动提示，不拿对话形态去撞 710020702。
    if (entry.isTaskMode === true || looksTaskOnlyModel(modelId)) {
      throw new Error(
        `豆包模型「${entry.name ?? modelId}」属于「工作任务」通道，它的执行运行时在豆包客户端进程里，当前渠道没有该运行时，发过去必回 710020702 system error。` +
        '请在模型选择器改选对话类模型（豆包「快速」「专家」等）后再发；必须在任务模式下做的事，去豆包官方客户端里跑',
      )
    }
    let body = JSON.stringify(buildChatBody(prompt, {
      modelId,
      taskMode: false,
      reasoningLevel: reasoningLevelOf(entry, options?.reasoningEffort),
    }))
    while (Buffer.byteLength(body, 'utf8') > BODY_UTF8_BUDGET && budget > 4_000) {
      const ratio = BODY_UTF8_BUDGET / Buffer.byteLength(body, 'utf8')
      budget = Math.max(4_000, Math.floor(budget * Math.min(0.85, ratio * 0.9)))
      prompt = flattenMessages(options?.messages, budget)
      body = JSON.stringify(buildChatBody(prompt, {
        modelId,
        taskMode: false,
        reasoningLevel: reasoningLevelOf(entry, options?.reasoningEffort),
      }))
    }
    if (typeof globalThis.fetch !== 'function') {
      throw new Error('豆包通道需要宿主提供全局 fetch；这个运行环境没有')
    }
    const channel = createChannel()
    const state = { thinkingIds: new Set(), reasoning: [], usage: null }
    const push = delta => {
      channel.push(JSON.stringify({
        id: 'doubao',
        object: 'chat.completion.chunk',
        model: modelId,
        choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
      }))
    }
    const pushReasoning = delta => {
      channel.push(JSON.stringify({
        id: 'doubao',
        object: 'chat.completion.chunk',
        model: modelId,
        choices: [{ index: 0, delta: { reasoning_content: delta }, finish_reason: null }],
      }))
    }

// （scripts/_db-heal2.mjs 实测，同一份 cookie 隔几秒连发必被拦，250ms 就回）
    async function runOnce(emit, emitReasoning) {
      let response
      try {
        response = await fetch(url, { method: 'POST', headers, body, signal })
      } catch (error) {
        throw explain(error)
      }
      const rotatedMsToken = extractSetCookieMsToken(response.headers)
      if (rotatedMsToken !== '') void doubao.updateMsToken?.(account.id, rotatedMsToken)
      if (response.status === 401) {
        throw new Error('豆包登录态已失效：请在豆包的卡里重新扫码登录')
      }
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`豆包拒绝了这个请求：HTTP ${response.status}${detail === '' ? '' : ` · ${detail.slice(0, 200)}`}`)
      }
      if (response.body === null || typeof response.body.getReader !== 'function') {
        throw new Error('豆包没有返回事件流')
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let ended = false
      let replyEndBrief = ''
      const drainReasoning = () => {
        while (state.reasoning.length > 0) {
          const thought = state.reasoning.shift()
          if (thought !== '') emitReasoning(thought)
        }
      }
      const readReplyEndBrief = data => {
        try {
          const payload = JSON.parse(data)
          const brief = payload?.msg_finish_attr?.brief
          if (typeof brief === 'string' && brief.trim() !== '') replyEndBrief = brief
        } catch { /* 忽略 */ }
      }
      try {
        while (!ended) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parsed = parseFrames(buffer)
          buffer = parsed.rest
          for (const frame of parsed.frames) {
            if (frame.event === 'STREAM_ERROR') {
              let code = ''
              let message = '上游报错'
              try {
                const payload = JSON.parse(frame.data)
                code = String(payload?.error_code ?? '')
                message = String(payload?.error_msg ?? message)
              } catch { /* 用默认文案 */ }
              const failure = new DoubaoError(code || 'STREAM_ERROR', message)
              failure.modelId = modelId
              failure.taskMode = false
              throw failure
            }
            if (frame.event === 'SSE_REPLY_END') {
              readReplyEndBrief(frame.data)
              ended = true
              break
            }
            for (const piece of textOf(frame, state)) if (piece !== '') emit(piece)
            drainReasoning()
          }
        }
        buffer += decoder.decode()
        if (!ended) {
          const parsed = parseFrames(`${buffer}\n\n`)
          for (const frame of parsed.frames) {
            if (frame.event === 'SSE_REPLY_END') {
              readReplyEndBrief(frame.data)
              ended = true
              break
            }
            for (const piece of textOf(frame, state)) if (piece !== '') emit(piece)
            drainReasoning()
          }
        }
      } finally {
        void reader.cancel().catch(() => { /* 已经关了 */ })
      }
      return { ended, replyEndBrief }
    }
    void (async () => {
      let emitted = 0
      const emit = piece => { emitted += 1; push(piece) }
      const emitReasoning = piece => { pushReasoning(piece) }
      try {
        let result = { ended: false, replyEndBrief: '' }
        for (let attempt = 1; ; attempt += 1) {
          try {
            result = await runOnce(emit, emitReasoning)
            break
          } catch (error) {
            const code = error instanceof DoubaoError ? error.code : ''
            if (code === ERROR.RISK_CONTROL) doubao.markRiskCooldown?.(account.id)
            const retry = attempt < RETRY_MAX && emitted === 0 && RETRYABLE_CODES.has(code)
            if (!retry) throw error
            await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)])
          }
        }
        if (emitted === 0 && result.replyEndBrief !== '') emit(result.replyEndBrief)
        if (emitted === 0 && !result.ended) {
          throw new Error('豆包流式连接在返回内容前提前中断（未收到 SSE_REPLY_END）')
        }
        doubao.clearRiskCooldown?.(account.id)
        channel.push(JSON.stringify({
          id: 'doubao',
          object: 'chat.completion.chunk',
          model: modelId,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          ...(state.usage ? { usage: state.usage } : {}),
        }))
        channel.push(undefined)
      } catch (error) {
        channel.push(explain(error))
      }
    })()

// readStream 只把上游的 finish 记进快照，不产出 finish 块 —— 而宿主的块协议
    const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
    if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
    yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
  }

// 空的（新装/换了账号）。等宿主把路由都装好再补这一次，就不会和挂载抢时间。
  const prime = setTimeout(() => { warm() }, 2_000)
  if (typeof prime.unref === 'function') prime.unref()
  return {
    providerInfo(provider) {
      return { id: provider, name: DOUBAO_DISPLAY_NAME }
    },

// 这三个宿主会无守卫地调用：缺一个就是 TypeError，路由整体挂不上。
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
      const entries = await roster()
// 任务专用模型（名字以「工作任务」开头）当前渠道跑不了，不放进选择器，避免用户选中后整轮必败。
      return entries.filter(entry => entry.isTaskMode !== true).map(entry => {
        const menu = effortMenuOf(entry)
        return {
          provider,
          id: entry.id,
          name: entry.name ?? entry.id,
          description: describeModel(entry),
          inputModalities: ['text'],
          ...menu.efforts.length === 0 ? {} : { reasoning: { efforts: menu.efforts, defaultEffort: menu.defaultEffort } },
        }
      })
    },
    resolveModel,

// 基类里 `stream` 是**唯一**抽象方法（`LlmAdapter.stream`），其余都有默认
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
}
