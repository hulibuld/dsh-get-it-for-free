// DevEco Code（华为 CodeGenie）通道：适配器 + 状态/登录/登出/模型开关。
//
// 拆开的模块各管一段：login 管授权，session 管 token，models 管目录，
// normalize 管请求整形，queue 管并发。这里只做编排和对外接口。

import {
  BROWSER_UA,
  CLIENT_TAG,
  DEVECO_DISPLAY_NAME,
  DEVECO_PROVIDER,
  ENDPOINTS,
  MAX_CONCURRENCY,
  MAX_QUEUE,
  OVER_LIMIT_HINT,
  REGION_ACCOUNT_MESSAGE,
  REGION_MESSAGE,
  currentTimezone,
  looksOverLimit,
  regionBlocked,
} from './config.js'
import { createLoginService } from './login.js'
import { fallbackCatalog, fetchRemoteModels, rememberCatalog, textOnlyOf } from './models.js'
import { normalizeChatBody } from './normalize.js'
import { createGate } from './queue.js'
import { createSession } from './session.js'
import {
  clearCredential,
  disabledModelSet,
  conversationKey,
  readConversationMap,
  readCredential,
  rememberConversation,
  writeCredential,
} from './store.js'
import { toChatMessages, toToolDefs } from '../messages.js'
import { CODE, UpstreamError, classifyFailure, readSse } from '../http.js'
import { createChannel } from '../channel.js'
import { finishReason, readStream } from '../stream.js'

export { DEVECO_PROVIDER, DEVECO_DISPLAY_NAME }

const CATALOG_TTL_MS = 60 * 60 * 1000
const DEFAULT_MAX_TOKENS = 32_000
const STREAM_IDLE_TIMEOUT_MS = 120_000
const EXIT_QUEUE_GRACE_MS = 3_000
const QUEUE_WAIT_RETRY_MS = 5_000
const QUEUE_WAIT_MAX_ATTEMPTS = 12

const EFFORT_MENU = ['low', 'high', 'max']

// 宿主只认对象数组：normalizeModelInfo 逐条校验 effort.id / effort.name，
// 传字符串数组会在 resolveModel 时被判成「invalid or duplicate reasoning effort metadata」。
function effortMenuOf(levels) {
  const picked = Array.isArray(levels) && levels.length > 0 ? levels : EFFORT_MENU
  return picked.map(id => ({ id, name: id }))
}

function sleep(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

function randomId(length = 32) {
  const bytes = new Uint8Array(Math.ceil(length / 2))
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out.slice(0, length)
}

// 上游把「新会话创建」按 (Session-Id, Chat-Id) 计数；每轮都发随机 Chat-Id 会被当成
// 每轮新开会话，几轮之后就会收到 UserSessionLimitExceeded / New session request rate
// exceeded。按 DSH 会话固定同一组 id，并落盘跨热重载复用。
function pinnedIds(options, env) {
  const key = conversationKey(options?.sessionId ?? options?.conversationId, options?.messages)
  const map = readConversationMap(env)
  const known = map.get(key)
  const sid = (affinityOf(key) || (typeof known?.sessionId === 'string' ? known.sessionId : '') || randomId(32)).slice(0, 32)
  if (known !== undefined && typeof known.chatId === 'string' && known.chatId !== '') {
    return { sessionId: sid, chatId: known.chatId.slice(0, 32), taskId: randomId(32), key }
  }
  const chatId = randomId(32)
  map.set(key, { chatId, sessionId: sid, at: Date.now() })
  rememberConversation(map, key, map.get(key), env)
  return { sessionId: sid, chatId, taskId: randomId(32), key }
}

function classifyDevecoError(rawText, status = 200) {
  const text = String(rawText ?? '')
  if (/OverLimitRequestBody/i.test(text)) {
    return new UpstreamError(`DevEco Code 请求超长（context_length_exceeded）：${OVER_LIMIT_HINT}`, CODE.client, { status: 400, type: 'context_length_exceeded' })
  }
  if (/InvalidModel/i.test(text)) {
    return new UpstreamError(`DevEco Code 模型不存在或已下线（model_not_found）：${text.slice(0, 200)}`, CODE.client, { status: 400, type: 'model_not_found' })
  }
  if (/QueueCapacityExceeded/i.test(text)) {
    return new UpstreamError(`DevEco Code 队列已满（rate_limit_exceeded）：${text.slice(0, 200)}`, CODE.quota, { status: 429, type: 'rate_limit_exceeded', queueRetryable: true })
  }
  if (/CreditExhausted|insufficient_credit/i.test(text)) {
    return new UpstreamError(`DevEco Code 额度已用尽（insufficient_credit）：${text.slice(0, 200)}`, CODE.exhausted, { status: 402, type: 'insufficient_credit' })
  }
  return null
}

// 把已经归类的上游失败翻成宿主认的 finish 事件；直接抛 Error 会被宿主显示成
// code UNKNOWN 的原文，既看不出是限流，也不会触发任何退避或换路。
function failureOf(error) {
  if (error instanceof UpstreamError && typeof error.code === 'string' && error.code !== '') {
    let message = error.message
    if (error.type === 'UserSessionLimitExceeded' || /new session request rate exceeded/i.test(message)) {
      message = `DevEco Code 新会话配额暂时用满（UserSessionLimitExceeded，上游 403）：上游按会话限流，请稍等几分钟再发。` +
        `本插件已为当前会话固定 Chat-Id，继续在同一会话里发即可，不用新开会话或换模型。原文：${error.message}`
    }
    return { message, code: error.code }
  }
  return { message: `DevEco Code 上游报错：${String(error?.message ?? error)}`, code: CODE.transport }
}

// 上游把 Session-Id 当标识符：只收 32 位以内的十六进制，超长要压成定长摘要。
function affinityOf(value) {
  const text = String(value ?? '').trim()
  if (text === '') return ''
  const cleaned = text.toLowerCase().replace(/-/g, '')
  if (/^[0-9a-z]+$/.test(cleaned) && cleaned.length <= 32) return cleaned
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0').repeat(4).slice(0, 32)
}

export function createDeveco({ logger = console, onTopology = () => {}, env = process.env } = {}) {
  const gate = createGate({ limit: MAX_CONCURRENCY, maxQueue: MAX_QUEUE })
  let disposed = false
  let catalog = fallbackCatalog()
  let lastRefreshError = ''
  let lastRefreshAt = 0
  let refreshing = null

  const loginService = createLoginService()
  const session = createSession({
    credential: () => readCredential(env),
    login: loginService,
    logger,
  })

  // -------------------------------------------------------------------------
  // 模型目录
  // -------------------------------------------------------------------------

  async function refreshCatalog({ force = false } = {}) {
    if (!force && catalog.source === 'remote' && Date.now() - lastRefreshAt < CATALOG_TTL_MS) {
      return { ok: true, cached: true }
    }
    if (refreshing !== null) return refreshing
    if (session.adopt() === null) return { ok: false, error: '还没登录' }
    refreshing = (async () => {
      try {
        const token = await session.token()
        const mapped = await fetchRemoteModels(token)
        if (disposed) return { ok: false, error: '通道已卸载' }
        catalog = { models: mapped.models, source: 'remote', fetchedAt: Date.now() }
        lastRefreshAt = Date.now()
        lastRefreshError = ''
        rememberCatalog(mapped.models)
        onTopology()
        return { ok: true, count: mapped.models.length }
      } catch (error) {
        lastRefreshError = String(error?.message ?? error).slice(0, 200)
        logger.warn?.(`get-it-for-free: DevEco 模型目录刷新失败：${lastRefreshError}`)
        return { ok: false, error: lastRefreshError }
      } finally {
        refreshing = null
      }
    })()
    return refreshing
  }

  function entryOf(modelId) {
    return catalog.models.find(row => row.id === modelId) ?? null
  }

  function assertUsable(account) {
    if (regionBlocked()) throw new Error(REGION_MESSAGE)
    if (account.countryCode !== '' && account.countryCode !== 'CN') throw new Error(REGION_ACCOUNT_MESSAGE)
    // realName 不拦：实测未实名账号（realName:false）照样能出话。别拿它当门。
  }

  async function errorDetail(response) {
    const text = await response.text().catch(() => '')
    if (looksOverLimit(response.status, text)) return `${text.slice(0, 300)}\n${OVER_LIMIT_HINT}`
    return text.slice(0, 300)
  }

  function headersFor(token, ids) {
    return {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      lang: 'en',
      'chat-id': ids.chatId,
      'session-id': ids.sessionId,
      'x-deveco-session': ids.sessionId,
      'x-deveco-task': ids.taskId,
      'x-deveco-client': CLIENT_TAG,
      'user-agent': BROWSER_UA,
      'accept-language': 'zh-CN',
      'x-deveco-improvement-enabled': 'false',
    }
  }

  // 上游按 (Session-Id, Chat-Id) 记账，一轮结束要主动退掉排队位；
  // 不退的话连着几十轮之后每条请求都排不上。退不掉不阻断结果。
  async function exitQueue(token, ids, modelId) {
    const url = new URL(ENDPOINTS.exitQueue)
    url.searchParams.set('modelId', modelId)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'session-id': ids.sessionId,
          'chat-id': ids.chatId,
          'x-deveco-session': ids.sessionId,
          'x-deveco-task': ids.taskId,
          authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(5_000),
      })
      return response.ok
    } catch {
      return false
    }
  }

  async function* stream(options, modelId) {
    const account = session.current()
    if (account === null) throw new Error('DevEco Code 还没登录：点卡片上的「登录」完成一次华为授权')
    assertUsable(account)

    const ids = pinnedIds(options, env)
    const entry = entryOf(modelId)
    const declared = {
      textOnly: entry === null ? false : textOnlyOf(entry),
      outputLimit: entry !== null && entry.maxTokens > 0 ? entry.maxTokens : undefined,
      efforts: entry?.efforts ?? [],
      defaultEffort: entry?.defaultEffort ?? '',
    }

    const body = {
      model: modelId,
      messages: toChatMessages(options?.messages, undefined, []),
      stream: true,
      max_tokens: Number.isSafeInteger(options?.maxTokens) && options.maxTokens > 0 ? options.maxTokens : DEFAULT_MAX_TOKENS,
    }
    if (typeof options?.reasoningEffort === 'string' && options.reasoningEffort !== '') {
      body.reasoning_effort = options.reasoningEffort
    }
    const tools = toToolDefs(options?.tools, 'chat')
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools
      body.tool_choice = 'auto'
    }
    const normalized = normalizeChatBody(body, declared)
    const routedModel = normalized.body.model

    const signal = options?.signal
    if (signal?.aborted === true) return

    const slot = await gate.acquire(signal)
    if (slot.cancelled === true) return
    if (slot.rejected === 'queue-full') {
      throw new Error('DevEco Code 一次只放一个请求出去，排队位也满了：等几秒再发')
    }

    let released = false
    const release = () => {
      if (released || typeof slot.release !== 'function') return
      released = true
      slot.release()
    }

    let token = ''
    let controller = null
    let idleTimer = null
    let onAbort = null

    const teardown = async () => {
      if (onAbort !== null) signal?.removeEventListener?.('abort', onAbort)
      if (idleTimer !== null) clearTimeout(idleTimer)
      try { controller?.abort() } catch { /* 已经断了 */ }
    }

    const channel = createChannel()
    let finished = null
    // 后台那路与读流那路都会走到这里，共用同一个收尾动作：只还一次排队位、只放一次槽位。
    const finish = () => {
      if (finished !== null) return finished
      finished = (async () => {
        await teardown()
        if (token !== '') await Promise.race([exitQueue(token, ids, routedModel), sleep(EXIT_QUEUE_GRACE_MS)])
        release()
      })()
      return finished
    }

    void (async () => {
      try {
        token = await session.token()
        const send = async bearer => {
          // 401 重试会再走一遍这里：上一轮的计时器和监听要先收掉，否则旧计时器
          // 会一直挂着，而且 120 秒后拿旧 controller 去 abort 是空转。
          if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null }
          if (onAbort !== null) signal?.removeEventListener?.('abort', onAbort)
          controller = new AbortController()
          onAbort = () => { try { controller.abort() } catch { /* 已经断了 */ } }
          signal?.addEventListener?.('abort', onAbort, { once: true })
          idleTimer = setTimeout(() => { try { controller.abort() } catch { /* 已经断了 */ } }, STREAM_IDLE_TIMEOUT_MS)
          idleTimer.unref?.()
          return fetch(ENDPOINTS.chat, {
            method: 'POST',
            headers: headersFor(bearer, ids),
            body: JSON.stringify(normalized.body),
            signal: controller.signal,
          })
        }
        for (let queueAttempt = 0; queueAttempt <= QUEUE_WAIT_MAX_ATTEMPTS; queueAttempt += 1) {
          if (signal?.aborted === true) { channel.push(undefined); return }
          let response = await send(token)
          if (response.status === 401) {
            const fresh = await session.refresh()
            if (fresh !== null) {
              token = fresh
              response = await send(fresh)
            }
          }
          if (!response.ok) {
            const detail = await errorDetail(response)
            const specific = classifyDevecoError(detail, response.status)
            if (specific?.queueRetryable === true && queueAttempt < QUEUE_WAIT_MAX_ATTEMPTS) {
              // 保持同一组 Session-Id / Chat-Id / x-deveco-task，不调 exitQueue，5 秒后透明重试
              await sleep(QUEUE_WAIT_RETRY_MS)
              continue
            }
            const failure = specific ?? classifyFailure(response.status, { error: { message: detail, code: String(response.status), type: '' } })
            if (!specific && !(failure.type === 'UserSessionLimitExceeded' || /new session request rate exceeded/i.test(detail))) {
              failure.message = `DevEco Code 返回 HTTP ${response.status}：${detail}`
            }
            channel.push(failure)
            return
          }
          if (response.body === null) {
            channel.push(new Error('DevEco Code 返回了空响应体'))
            return
          }
          let seen = 0
          let sseError = null
          await readSse(response.body, payload => {
            if (seen === 0) {
              const classified = classifyDevecoError(payload, 200)
              if (classified !== null) {
                sseError = classified
                return
              }
            }
            seen += 1
            channel.push(payload)
          }, controller.signal)
          if (sseError !== null) {
            if (sseError.queueRetryable === true && seen === 0 && queueAttempt < QUEUE_WAIT_MAX_ATTEMPTS) {
              await sleep(QUEUE_WAIT_RETRY_MS)
              continue
            }
            channel.push(sseError)
            return
          }
          if (seen === 0) {
            // 上游回了 200 却一个事件都没有：多半是前置网关（WAF/限流页）把正文吃掉了。
            // 静默收尾会让宿主显示「模型什么都没说」，看不出是通道出了问题。
            channel.push(new Error('DevEco Code 返回 200 但流里没有任何事件：多半是前面的网关截了响应，稍后重试'))
            return
          }
          channel.push(undefined)
          return
        }
      } catch (error) {
        if (signal?.aborted === true) channel.push(undefined)
        else if (error?.name === 'AbortError') channel.push(new Error('DevEco Code 上游超过 120 秒没有新数据，已断开'))
        else channel.push(error)
      } finally {
        void finish()
      }
    })()

    try {
      const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
      if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
      yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
    } catch (error) {
      // 宿主只认 finish.reason.kind='error' + failure{message,code}；把 Error 直接抛出
      // 会被显示成 code UNKNOWN 的原文，限流/配额也就不会触发退避或换路。
      yield { type: 'finish', reason: { kind: 'error', failure: failureOf(error) } }
    } finally {
      await finish()
    }
  }

  // -------------------------------------------------------------------------
  // 状态 / 登录 / 登出
  // -------------------------------------------------------------------------

  let loginState = { pending: false, url: '', error: '', startedAt: 0, ok: null }

  function view() {
    const account = session.current()
    const disabled = disabledModelSet(env)
    return {
      provider: DEVECO_PROVIDER,
      signedIn: account !== null,
      accounts: account === null ? [] : [{
        id: account.id,
        nickname: account.name,
        enabled: account.dead !== true,
        dead: account.dead === true,
        refreshable: true,
        realName: account.realName === true,
        savedAt: account.savedAt,
      }],
      activeAccountId: account?.id ?? '',
      account: account === null ? null : {
        id: account.id, name: account.name, userId: account.userId, realName: account.realName === true,
      },
      disabledModels: [...disabled],
      models: catalog.models.map(entry => ({
        id: entry.id,
        name: entry.name,
        contextWindow: entry.contextWindow,
        maxTokens: entry.maxTokens,
        vision: entry.vision === true,
        reasoning: entry.reasoning === true,
        efforts: entry.efforts ?? [],
        disabled: disabled.has(entry.id),
        dead: false,
      })),
      catalogSource: catalog.source,
      catalogFetchedAt: catalog.fetchedAt,
      lastRefreshError,
      lastRefreshAt,
      timezone: currentTimezone() ?? '',
      regionBlocked: regionBlocked(),
      login: { ...loginState },
    }
  }

  // begin() 立刻给 url，不等回调 —— 等十分钟在界面上就是「点了没反应」。
  // 结局在后台落盘，界面轮询 status().login 看它什么时候从 pending 变 false。
  let starting = null
  function login() {
    // 同一次授权不重复发起：并发的第二条会去抢同一个回环口。
    if (starting !== null) return starting
    if (loginState.pending) return Promise.resolve({ url: loginState.url, pending: true })
    starting = loginService.begin().then(handle => {
      loginState = { pending: true, url: handle.url, error: '', startedAt: Date.now(), ok: null }
      void handle.result.then(outcome => {
        // settleLogin 把 { ok, account } 落盘后换成 { accountId, name, saved }；
        // 这里要先看原结句有没有拿到账号，不能拿落盘后的形状判断成败。
        const hasAccount = outcome?.ok === true && outcome?.account !== undefined && outcome?.account !== null
        const settled = settleLogin(outcome)
        loginState = {
          pending: false,
          url: '',
          error: hasAccount ? '' : String(settled?.error ?? '授权没完成'),
          startedAt: loginState.startedAt,
          ok: hasAccount,
        }
      }).catch(error => {
        loginState = {
          pending: false,
          url: '',
          error: String(error?.message ?? error).slice(0, 200),
          startedAt: loginState.startedAt,
          ok: false,
        }
      })
      return { url: handle.url, pending: true }
    }).catch(error => {
      loginState = { pending: false, url: '', error: String(error?.message ?? error).slice(0, 200), startedAt: 0, ok: false }
      return { url: '', pending: false, error: loginState.error }
    }).finally(() => { starting = null })
    return starting
  }

  function cancelLogin() {
    loginService.cancel()
    return { pending: loginState.pending, cancelled: true }
  }

  function settleLogin(outcome) {
    if (outcome?.ok !== true || !outcome?.account) return outcome ?? { ok: false, error: '授权没有结果' }
    const account = outcome.account
    const store = readCredential(env)
    const id = `deveco-${(account.userId !== '' ? account.userId : String(Date.now())).slice(0, 24)}`
    const row = {
      id,
      jwtToken: account.jwtToken,
      name: account.name,
      userId: account.userId,
      countryCode: account.countryCode,
      realName: account.realName === true,
      realNameKnown: true,
      savedAt: Date.now(),
      enabled: true,
      dead: false,
      deadReason: '',
    }
    const accounts = [...store.accounts.filter(item => item.id !== id), row]
    // 一次新登录把这张卡上「已关掉的模型」清空：之前没登录时卡片可能已经把整批
    // 模型自动关过一轮，留着它们用户会以为登上了却没模型。
    const written = writeCredential({ accounts, activeId: id, jwtToken: account.jwtToken, disabledModels: [] }, env)
    onTopology()
    void refreshCatalog({ force: true })
    return { accountId: id, name: account.name, saved: written }
  }

  function logout() {
    clearCredential(env)
    catalog = fallbackCatalog()
    lastRefreshAt = 0
    lastRefreshError = ''
    onTopology()
    return { signedIn: false }
  }

  function setModelsDisabled({ ids, disabled }) {
    const store = readCredential(env)
    const current = new Set(store.disabledModels)
    for (const id of ids) {
      if (disabled === true) current.add(id)
      else current.delete(id)
    }
    writeCredential({ disabledModels: [...current] }, env)
    onTopology()
    return { disabledModels: [...current] }
  }

  // -------------------------------------------------------------------------
  // 适配器
  // -------------------------------------------------------------------------

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: DEVECO_DISPLAY_NAME }
    },
    providerRetryPolicy() {
      return Object.freeze({
        mode: 'normal',
        maxRetries: 2,
        retryableCodes: Object.freeze(['EMPTY_RESPONSE', 'SERVER', 'TIMEOUT', 'TRANSPORT']),
        initialDelayMs: 700,
        maxDelayMs: 8000,
        jitterRatio: 0.2,
      })
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(provider, model, image) {
      return { width: image.width, height: image.height }
    },
    async listModels(provider) {
      if (session.current() === null) return []
      if (catalog.source !== 'remote') void refreshCatalog()
      const disabled = disabledModelSet(env)
      return catalog.models
        .filter(entry => !disabled.has(entry.id))
        .map(entry => ({
          provider,
          id: entry.id,
          name: entry.name,
          description: entry.vision === true ? 'DevEco Code · 华为额度 · 支持图片' : 'DevEco Code · 华为额度',
          inputModalities: entry.vision === true ? ['text', 'image'] : ['text'],
          context: { contextWindow: entry.contextWindow },
        }))
    },
    async resolveModel(provider, model) {
      const id = String(model ?? '')
      const entry = entryOf(id)
      if (entry === null) {
        return {
          provider,
          id,
          name: id,
          context: { contextWindow: 170_000 },
          defaultMaxTokens: DEFAULT_MAX_TOKENS,
        }
      }
      const efforts = effortMenuOf(entry.efforts)
      return {
        provider,
        id: entry.id,
        name: entry.name,
        inputModalities: entry.vision === true ? ['text', 'image'] : ['text'],
        context: { contextWindow: entry.contextWindow },
        defaultMaxTokens: Math.min(entry.maxTokens || DEFAULT_MAX_TOKENS, DEFAULT_MAX_TOKENS),
        reasoning: { efforts, defaultEffort: entry.defaultEffort || efforts[0].id },
      }
    },
    async prepareCall(provider, model) {
      const id = String(model ?? '')
      return {
        model: await adapter.resolveModel(provider, id),
        stream: options => stream(options, id),
      }
    },
    stream(options) {
      return stream(options, String(options?.model ?? ''))
    },
  }

  return {
    adapter,
    status: view,
    login,
    cancelLogin,
    settleLogin,
    logout,
    refreshCatalog,
    setModelsDisabled,
    dispose() { disposed = true },
  }
}
