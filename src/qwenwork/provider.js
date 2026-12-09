import {
  accountCredential,
  applyRefreshed,
  isAccountExpired,
  loadStore,
  mintAccountId,
  pickUsableAccount,
  publicAccount,
  writeStore,
} from './account-store.js'
import { requestTokenRefresh } from './auth.js'
import { startChatShim } from './chat-shim.js'
import { createCatalogStore } from './catalog.js'
import { getAccountContext, getValidCredential, getValidToken } from './credentials-seam.js'
import { resolveGatewayEndpoint, relaxTlsForVpc } from './endpoint.js'
import { clearLocalCredential, describeHold, getLocalCredential } from './local-credentials.js'
import { decodeJwt, startDeviceLogin } from './login-device-flow.js'
import { FALLBACK_QWENWORK_MODELS, MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS } from './models.js'
import { fetchAccountOverview } from './rest.js'
import { createChannel } from '../channel.js'
import { toChatMessages, toToolDefs } from '../messages.js'
import { finishReason, readStream } from '../stream.js'

export const QWENWORK_PROVIDER = 'qwenwork'
export const QWENWORK_DISPLAY_NAME = '千问办公'

// 降智测试的超时：慢模型画两个字要等很久，150 秒是能忍的上限。
const DEGRADE_TIMEOUT_MS = 150_000
const PROBE_TIMEOUT_MS = 60_000

// 刷新目录失败时的重试节拍（秒）：1 / 3 / 8，各重试一次。
const CATALOG_RETRY_DELAYS_MS = [1000, 3000, 8000]

// 降智测试的 system：把「不许调工具」摆在最前面，否则它会先吐一段调用。
export const DEGRADE_SYSTEM = '你是一个只输出纯文本的助手。你没有、也不允许调用任何工具。'

export const DEGRADE_PROMPT = [
  '不调用任何工具，只用纯文本把下面两个字画出来：测试',
  '',
  '要求：',
  '- 用 ASCII 字符（# | - 空格）拼成这两个汉字，左右并排；',
  '- 每个字至少 5 行高；',
  '- 不用 Unicode 制表符、不用 emoji、不用 markdown 表格；',
  '- 只输出图形本身，前后不要加任何解释。',
].join('\n')

const LEGACY_ACCOUNT_ID = 'qwenwork'

function readState() {
  return loadStore()
}

function patchState(patch) {
  const current = readState()
  const merged = { ...current, ...(patch ?? {}) }
  const written = writeStore(merged)
  return written.ok === true ? written.store : merged
}

function idOf(entry) {
  return String(entry?.key ?? entry?.id ?? entry?.model ?? entry?.modelKey ?? '').trim()
}

function nameOf(entry, id) {
  const raw = entry?.displayName ?? entry?.name ?? entry?.label
  const text = typeof raw === 'string' ? raw.trim() : ''
  return text === '' ? id : text
}

// @param options.logger - 日志（默认 console）。
export function createQwenWork({ logger = console, onTopology = () => {}, readImage } = {}) {
  const catalog = createCatalogStore(FALLBACK_QWENWORK_MODELS)
  let shim = null
  let starting = null
  let disposed = false
  let lastError = ''
  let modelError = ''

// 服务端的 refresh_token 是单代际轮换的：换到新的就必须立刻落盘，否则下一次
  async function refreshAccount(account) {
    const refreshToken = typeof account?.refreshToken === 'string' ? account.refreshToken : ''
    if (refreshToken === '') return account
    try {
      const refreshed = await requestTokenRefresh(refreshToken)
      const next = applyRefreshed(readState(), account.id, refreshed)
      if (next.account !== null) {
        writeStore(next.store)
        return next.account
      }
    } catch (error) {
      lastError = error?.message ?? String(error)
      logger.warn?.(`get-it-for-free: 千问办公账号续期失败（${account.nickname}）：${lastError}`)
    }
    return account
  }
  function findAccount(accountId) {
    const store = readState()
    if (typeof accountId === 'string' && accountId.trim() !== '') {
      return store.accounts.find(row => row.id === accountId.trim()) ?? null
    }
    return pickUsableAccount(store)
  }

// 账号库就是唯一真源**，删空也不再回退，否则删掉的号会自己复活。
  async function resolveCredential(accountId) {
    const store = readState()
    let account = findAccount(accountId)
    if (account !== null && isAccountExpired(account) === true) {
      account = await refreshAccount(account)
    }
    if (account !== null) return accountCredential(account)
    if (store.managed === true) return undefined
    const local = await getLocalCredential()
    if (local !== undefined) return local
    try {
      const fromApp = await getValidCredential()
      if (fromApp !== undefined && fromApp !== null) return fromApp
    } catch (error) {
      const message = error?.message ?? String(error)
      lastError = /APPDATA|DPAPI/.test(message) ? '还没登录千问办公' : message
    }
    return undefined
  }
  let loginRun = null
  function login() {
    if (loginRun !== null) return { url: loginRun.url, pending: true, accountId: loginRun.accountId }
    const state = { url: '', pending: true, error: '', accountId: '' }
    loginRun = state
    void startDeviceLogin({
      onUrl: url => {
        state.url = url
        logger.info?.('get-it-for-free: 千问办公登录地址已生成')
      },
    })
      .then(result => {
        state.url = state.url === '' ? result.url : state.url
        state.pending = false
        lastError = ''
        const added = admitAccount(result.credential, result.claims)
        state.accountId = added?.id ?? ''
        onTopology()
      })
      .catch(error => {
        state.pending = false
        state.error = error?.message ?? String(error)
        lastError = state.error
        logger.warn?.(`get-it-for-free: 千问办公登录失败：${state.error}`)
      })
      .finally(() => {
        if (loginRun === state) loginRun = null
      })
    return { url: state.url, pending: true }
  }
  function admitAccount(credential, claims) {
    if (credential === undefined || credential === null) return null
    const jwt = claims ?? (typeof credential.token === 'string' ? decodeJwt(credential.token) : {})
    const user = credential.user ?? {}
    const uid = String(user.uid ?? user.id ?? jwt.user_id ?? jwt.sub ?? '')
    const store = readState()
    const existing = store.accounts.find(row => {
      const rowUid = String(row?.user?.uid ?? row?.user?.id ?? '')
      if (uid !== '' && rowUid !== '') return rowUid === uid
      return row.token === credential.token
    })
    const seed = {
      id: existing?.id ?? (store.accounts.length === 0 ? LEGACY_ACCOUNT_ID : mintAccountId()),
      nickname: existing?.nickname ?? user.name ?? user.username ?? jwt.username ?? jwt.email ?? '',
      token: credential.token,
      refreshToken: credential.refreshToken,
      expiresAt: credential.expiresAt,
      user: { ...(existing?.user ?? {}), ...user },
      loginDeviceId: credential.loginDeviceId ?? existing?.loginDeviceId ?? '',
      enabled: true,
      addedAt: existing?.addedAt ?? Date.now(),
      lastUsedAt: Date.now(),
    }
    const accounts = existing === undefined
      ? store.accounts.concat([seed])
      : store.accounts.map(row => (row.id === existing.id ? seed : row))
    const next = writeStore({
      ...store,
      accounts,
      activeAccountId: store.activeAccountId === '' ? seed.id : store.activeAccountId,
    })
    return next.store.accounts.find(row => row.id === seed.id) ?? null
  }

// 换账号 = 换 token，所以 shim 里那条签名会话必须跟着重建。
  function recycleShim() {
    const closing = shim?.close
    shim = null
    if (typeof closing === 'function') Promise.resolve(closing()).catch(() => {})
  }
  function accountList() {
    const store = readState()
    return {
      accounts: store.accounts.map(row => publicAccount(row, store.activeAccountId)),
      activeAccountId: store.activeAccountId,
    }
  }
  function accountCreate() {
    return login()
  }
  async function accountUse(body) {
    const wanted = String(body?.accountId ?? '').trim()
    if (wanted === '') return { ok: false, error: '缺少 accountId' }
    const store = readState()
    const account = store.accounts.find(row => row.id === wanted)
    if (account === undefined) return { ok: false, error: '没有这个账号' }
    if (account.enabled === false) return { ok: false, error: '这个账号已被停用' }
    const next = writeStore({ ...store, activeAccountId: wanted })
    recycleShim()
    onTopology()
    return { ok: true, status: await status(), accounts: accountList().accounts, activeAccountId: next.store.activeAccountId }
  }
  async function accountUpdate(body) {
    const wanted = String(body?.accountId ?? '').trim()
    const patch = body?.patch ?? {}
    const store = readState()
    const account = store.accounts.find(row => row.id === wanted)
    if (account === undefined) return { ok: false, error: '没有这个账号' }
    const updated = { ...account }
    const nickname = typeof patch.nickname === 'string' ? patch.nickname.trim() : ''
    if (nickname !== '') updated.nickname = nickname.slice(0, 64)
    if (typeof patch.enabled === 'boolean') updated.enabled = patch.enabled
    const next = writeStore({
      ...store,
      accounts: store.accounts.map(row => (row.id === wanted ? updated : row)),
    })
    recycleShim()
    onTopology()
    return { ok: true, accounts: accountList().accounts, activeAccountId: next.store.activeAccountId }
  }
  async function accountDelete(body) {
    const wanted = String(body?.accountId ?? '').trim()
    if (wanted === '') return { ok: false, error: '缺少 accountId' }
    const store = readState()
    if (store.accounts.some(row => row.id === wanted) !== true) {
      return { ok: false, error: '没有这个账号' }
    }
    const accounts = store.accounts.filter(row => row.id !== wanted)
    const next = writeStore({ ...store, accounts })
    if (accounts.length === 0 && wanted === LEGACY_ACCOUNT_ID) {
      try {
        clearLocalCredential()
      } catch {
      }
    }
    recycleShim()
    onTopology()
    return { ok: true, accounts: accountList().accounts, activeAccountId: next.store.activeAccountId }
  }
  async function ensureShim() {
    if (disposed) return null
    if (shim !== null) return shim
    if (starting !== null) return starting
    starting = (async () => {
      try {
        const started = await startChatShim({
// 否则会和宿主里 t1 那一侧形成两套凭据代际。
          getCredential: () => resolveCredential(),
          logger,
        })
        shim = started
        lastError = ''
        logger.info?.(`get-it-for-free: 千问办公 shim 监听 127.0.0.1:${started.port}`)
        return started
      } catch (error) {
        lastError = error?.message ?? String(error)
        logger.warn?.(`get-it-for-free: 千问办公 shim 启动失败：${lastError}`)
        return null
      } finally {
        starting = null
      }
    })()
    return starting
  }
  async function refresh(force = false) {
    if (disposed || catalog.shouldRefresh(force) !== true) return catalog.models()
    try {
      const credential = await resolveCredential()
      if (credential === undefined || credential === null) return catalog.models()
      const next = await catalog.refresh({ credential })
      if (Array.isArray(next) && next.length > 0) onTopology()
    } catch (error) {
      logger.warn?.(`get-it-for-free: 千问办公模型目录刷新失败：${error?.message ?? error}`)
    }
    return catalog.models()
  }
  function disabledSet() {
    return new Set(readState().disabledModels)
  }

// 附件字节**（宿主给了 `readImage`）。只满足前者会让 DSH 在附件准入阶段放行、
  function modalitiesOf(entry) {
    return typeof readImage === 'function' && entry?.supportsImages === true ? ['text', 'image'] : ['text']
  }
  function contextWindowOf(entry) {
    const value = Number(entry?.contextWindow)
    return Number.isFinite(value) && value > 0 ? value : MAX_INPUT_TOKENS
  }
  async function status() {
    let signedIn = false
    let account = null
    try {
      const credential = await resolveCredential()
      signedIn = credential !== undefined && credential !== null
      if (signedIn) account = describeHold(credential) ?? null
    } catch (error) {
      lastError = error?.message ?? String(error)
    }
    const models = catalog.models()
    const disabled = disabledSet()
    const list = accountList()
    return {
      provider: QWENWORK_PROVIDER,
      displayName: QWENWORK_DISPLAY_NAME,
      signedIn,
      account,
      accounts: list.accounts,
      activeAccountId: list.activeAccountId,
      models: models.length,
      catalogFallback: catalog.isFallback(),
      lastFetchedAt: catalog.lastFetchedAt(),
      modelNames: models.map(entry => nameOf(entry, idOf(entry))).filter(name => name !== ''),
      modelList: models
        .map(entry => {
          const id = idOf(entry)
          if (id === '') return null
          return {
            id,
            name: nameOf(entry, id),
            disabled: disabled.has(id),
            dead: false,
// 上游把这条标了 `enable: false` = 这个账号当前用不了它（实测就是
            ...(entry?.upstreamDisabled === true ? { quotaBlocked: true } : {}),
          }
        })
        .filter(row => row !== null),
      shimPort: shim?.port ?? null,
      login: loginRun === null ? null : { url: loginRun.url, pending: loginRun.pending },
      error: lastError === '' ? undefined : lastError,
      refreshError: modelError === '' ? undefined : modelError,
    }
  }

// `is_reasoning` 一律无视（2026-11-08 实测，见 models.js 的注释）。这条线路
  const EFFORT_CEILING = { low: 4096, medium: 8192, high: MAX_OUTPUT_TOKENS }
// 宿主只认对象数组：normalizeModelInfo 逐条校验 effort.id / effort.name，
  const EFFORT_IDS = Object.keys(EFFORT_CEILING)
  const EFFORT_MENU = EFFORT_IDS.map(id => ({ id, name: id }))
  function outputCeiling(effort, requested) {
    const key = typeof effort === 'string' ? effort.trim().toLowerCase() : ''
    const rung = EFFORT_CEILING[key] ?? MAX_OUTPUT_TOKENS
    const asked = Number(requested)
    const bounded = Number.isFinite(asked) && asked > 0 ? Math.min(rung, asked) : rung
    return Math.max(1024, Math.trunc(bounded))
  }

// 字节只能异步取（宿主的 attachments 服务）。不先读成表就只能传 `undefined`
  async function readImageDataUrls(messages) {
    const urls = new Map()
    if (typeof readImage !== 'function') return urls
    const refs = new Map()
    const walk = content => {
      for (const block of Array.isArray(content) ? content : []) {
        if (block === null || typeof block !== 'object') continue
        if (block.type === 'image' && block.offloaded !== true && typeof block.attachment?.attachmentId === 'string') {
          refs.set(block.attachment.attachmentId, block.attachment)
          continue
        }
        if (block.type === 'tool-result' && Array.isArray(block.content)) walk(block.content)
      }
    }
    for (const message of messages ?? []) walk(message?.content)
    for (const [id, ref] of refs) {
      try {
        const image = await readImage(ref)
        if (image?.data !== undefined && image.data !== null) {
          const mediaType = typeof image.mediaType === 'string' && image.mediaType !== '' ? image.mediaType : 'image/png'
          urls.set(id, `data:${mediaType};base64,${Buffer.from(image.data).toString('base64')}`)
        }
      } catch (error) {
// 读不出来就让这一张图缺席，不能把整轮打掉：`toChatMessages` 会记
        logger.warn?.(`get-it-for-free: 千问办公读图失败（${id}）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return urls
  }

// 工具必须一并透传：不透传模型收不到 schema，会自己编一段自由文本冒充调用。
  async function buildBody(options, modelId) {
    const images = await readImageDataUrls(options?.messages)
    const body = {
      model: modelId,
      messages: toChatMessages(options?.messages, attachment => images.get(String(attachment?.attachmentId ?? '')), []),
      stream: true,
      max_tokens: outputCeiling(options?.reasoningEffort, options?.maxTokens),
    }
    const tools = toToolDefs(options?.tools, 'chat')
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools
      body.tool_choice = 'auto'
    }
    return body
  }
  async function* stream(options, modelId) {
    const running = await ensureShim()
    if (running === null) {
      throw new Error(
        `千问办公还没接上：先在本机 QwenWork 桌面端登录一次（${lastError === '' ? '未找到凭据' : lastError}）`,
      )
    }
    const channel = createChannel()
    const controller = new AbortController()
    const signal = options?.signal
    if (signal !== undefined && signal !== null) {
      if (signal.aborted === true) { try { controller.abort() } catch { /* 已经断了 */ } }
// abort 回调里不能抛：宿主对未捕获异常直接 process.exit（2026-11-28 闪退
      else signal.addEventListener('abort', () => { try { controller.abort() } catch { /* 已经断了 */ } }, { once: true })
    }
    void (async () => {
      let response
      try {
        response = await fetch(running.baseUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${running.sharedSecret}`,
            accept: 'text/event-stream',
          },
          body: JSON.stringify(await buildBody(options, modelId)),
          signal: controller.signal,
        })
      } catch (error) {
        channel.push(new Error(`千问办公：本地 shim 请求失败（${error?.message ?? error}）`))
        return
      }
      if (!response.ok || response.body === null) {
        const text = await response.text().catch(() => '')
        channel.push(new Error(`千问办公：上游返回 ${response.status} ${text.slice(0, 200)}`))
        return
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done === true) break
          buffer += decoder.decode(value, { stream: true })
          let cut = buffer.indexOf('\n\n')
          while (cut !== -1) {
            const frame = buffer.slice(0, cut)
            buffer = buffer.slice(cut + 2)
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data:')) continue
              const payload = line.slice(5).trim()
              if (payload === '') continue
              if (payload === '[DONE]') {
                channel.push(undefined)
                return
              }
              channel.push(payload)
            }
            cut = buffer.indexOf('\n\n')
          }
        }
        channel.push(undefined)
      } catch (error) {
        channel.push(error instanceof Error ? error : new Error(String(error)))
      } finally {
        try {
          reader.cancel()
        } catch {
        }
      }
    })()

// readStream 只把上游的 finish 记进快照，不产出 finish 块 —— 而宿主的块协议
    const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
    if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
    yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
  }
  async function resolveModel(provider, model) {
    const id = String(model ?? '')
    const disabled = disabledSet()
    const entry = disabled.has(id) ? undefined : catalog.models().find(row => idOf(row) === id)
    const name = entry === undefined ? id : nameOf(entry, id)
    return {
      provider,
      id,
      name,
      inputModalities: modalitiesOf(entry),
      context: { contextWindow: contextWindowOf(entry) },
      defaultMaxTokens: MAX_OUTPUT_TOKENS,
      reasoning: { efforts: EFFORT_MENU, defaultEffort: 'medium' },
    }
  }
  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: QWENWORK_DISPLAY_NAME }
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
      const models = catalog.models()
      const disabled = disabledSet()
      return models
        .map(entry => {
          const id = idOf(entry)
          if (id === '' || disabled.has(id)) return null
          return {
            provider,
            id,
            name: nameOf(entry, id),
            description: '千问办公 · 桌面端额度',
// （目录说能看图、请求时又说不能，图在准入阶段就被拦）。
            inputModalities: modalitiesOf(entry),
            context: { contextWindow: contextWindowOf(entry) },
            reasoning: { efforts: EFFORT_MENU, defaultEffort: 'medium' },
          }
        })
        .filter(row => row !== null)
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

// 路径必须真的发一次请求。失败也回一条能读的原因，让卡片自己说明白，而不是
  async function quota(accountId) {
    const asked = findAccount(accountId)
    try {
      const store = readState()
      const account = asked
      if (account === null) {
        if (store.managed === true) {
          return { signedIn: false, error: '还没登录千问办公', at: Date.now() }
        }
        const overview = await getAccountContext({})
        return {
          signedIn: true,
          accountId: null,
          quota: overview?.quota ?? null,
          usage: overview?.usage ?? null,
          plan: overview?.plan ?? null,
          degraded: overview?.degraded === true,
          at: Date.now(),
        }
      }

// 多账号之后额度必须按「这一条账号的 token」问：接缝读的是那份单份
      const credential = accountCredential(
        isAccountExpired(account) === true ? await refreshAccount(account) : account,
      )
      const baseUrl = resolveGatewayEndpoint(credential)
      const overview = await fetchAccountOverview(credential.token, {
        baseUrl,
        fetchImpl: relaxTlsForVpc(baseUrl),
      })
      return {
        signedIn: true,
        accountId: account.id,
        quota: overview?.quota ?? null,
        usage: overview?.usage ?? null,
        plan: overview?.plan ?? null,
        degraded: overview?.degraded === true,
        at: Date.now(),
      }
    } catch (error) {
      return {
        signedIn: false,
        accountId: asked?.id ?? null,
        error: error?.message ?? String(error),
        at: Date.now(),
      }
    }
  }

// 旧的不认了。这种事只该在用户明确点「续期」时发生，不能藏在定时任务里。
  async function renew(accountId) {
    const account = findAccount(accountId)
    if (account === null) {
      try {
        await getValidToken({ forceRefresh: true })
        return { ok: true, refreshed: true, status: await status() }
      } catch (error) {
        return { ok: false, error: error?.message ?? String(error), status: await status() }
      }
    }
    if (String(account.refreshToken ?? '') === '') {
      return { ok: false, error: '这条账号没有 refresh token，需要重新登录一次', status: await status() }
    }
    const next = await refreshAccount(account)
    const refreshed = next.token !== account.token
    return {
      ok: refreshed,
      refreshed,
      accountId: account.id,
      error: refreshed ? undefined : (lastError === '' ? '续期没有换到新 token' : lastError),
      status: await status(),
    }
  }
  function setModelDisabled(modelId, disabled = true) {
    const id = String(modelId ?? '').trim()
    if (id === '') return { disabledModels: readState().disabledModels }
    const current = new Set(readState().disabledModels)
    if (disabled === true) current.add(id)
    else current.delete(id)
    patchState({ disabledModels: [...current] })
    onTopology()
    return { disabledModels: [...current] }
  }
  function setAllModelsDisabled(disabled = true) {
    const current = new Set(readState().disabledModels)
    if (disabled === true) {
      for (const entry of catalog.models()) {
        const id = idOf(entry)
        if (id !== '') current.add(id)
      }
    } else {
      for (const entry of catalog.models()) current.delete(idOf(entry))
    }
    patchState({ disabledModels: [...current] })
    onTopology()
    return { disabledModels: [...current] }
  }
  async function accountName() {
    try {
      const credential = await resolveCredential()
      const hold = describeHold(credential)
      return typeof hold?.name === 'string' ? hold.name : ''
    } catch {
      return ''
    }
  }
  async function runPlain({ modelId, messages, maxTokens, timeoutMs }) {
    const running = await ensureShim()
    if (running === null) {
      return { ok: false, message: lastError === '' ? '千问办公还没接上：先登录一次' : lastError }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    const startedAt = Date.now()
    let firstMs = 0
    let text = ''
    try {
      const response = await fetch(running.baseUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${running.sharedSecret}`,
          accept: 'text/event-stream',
        },
        body: JSON.stringify({ model: modelId, messages, stream: true, max_tokens: maxTokens }),
        signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        const detail = await response.text().catch(() => '')
        return { ok: false, message: `上游返回 ${response.status} ${detail.slice(0, 200)}`.trim() }
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done === true) break
        buffer += decoder.decode(value, { stream: true })
        let cut = buffer.indexOf('\n\n')
        while (cut !== -1) {
          const frame = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (payload === '' || payload === '[DONE]') continue
            let parsed
            try {
              parsed = JSON.parse(payload)
            } catch {
              continue
            }
            const delta = parsed?.choices?.[0]?.delta?.content
            if (typeof delta === 'string' && delta !== '') {
              if (firstMs === 0) firstMs = Date.now() - startedAt
              text += delta
            }
          }
          cut = buffer.indexOf('\n\n')
        }
      }
      try {
        void reader.cancel().catch(() => {})
      } catch {
      }
      return { ok: true, text, firstMs, totalMs: Date.now() - startedAt }
    } catch (error) {
      const aborted = controller.signal.aborted === true
      return {
        ok: false,
        firstMs,
        totalMs: Date.now() - startedAt,
        message: aborted
          ? `等了 ${Math.round(timeoutMs / 1000)} 秒还没回完`
          : `请求失败：${error?.message ?? error}`,
      }
    } finally {
      clearTimeout(timer)
    }
  }
  async function degrade(modelId) {
    const id = String(modelId ?? '').trim()
    if (id === '') return { ok: false, modelId: id, message: '没指定要测哪个模型' }
    const nickname = await accountName()
    const result = await runPlain({
      modelId: id,
      messages: [
        { role: 'system', content: DEGRADE_SYSTEM },
        { role: 'user', content: DEGRADE_PROMPT },
      ],
      maxTokens: 2048,
      timeoutMs: DEGRADE_TIMEOUT_MS,
    })
    if (result.ok !== true) {
      return { ok: false, modelId: id, message: String(result.message ?? '失败') }
    }
    const answer = {
      ok: result.text !== '',
      modelId: id,
      nickname,
      text: result.text,
      firstMs: result.firstMs,
      totalMs: result.totalMs,
    }
    if (answer.ok !== true) answer.message = '模型一个字都没吐'
    return answer
  }
  async function test(accountId) {
    const startedAt = Date.now()
    const wanted = typeof accountId === 'string' ? accountId.trim() : ''
// 别的账号不能换 shim ——「切过去」是用户的决定，不是点测试的副作用 ——
    const active = pickUsableAccount(readState())
    if (wanted !== '' && active?.id !== wanted) {
      let other = findAccount(wanted)
      if (other === null) return { ok: false, ms: Date.now() - startedAt, message: '没有这个账号' }
      if (isAccountExpired(other) === true) other = await refreshAccount(other)
      const boxed = accountCredential(other)
      const base = resolveGatewayEndpoint(boxed)
      try {
        await fetchAccountOverview(boxed.token, { baseUrl: base, fetchImpl: relaxTlsForVpc(base) })
        return { ok: true, ms: Date.now() - startedAt, message: 'token 有效（非当前账号，只验了鉴权）' }
      } catch (error) {
        return { ok: false, ms: Date.now() - startedAt, message: String(error?.message ?? error).slice(0, 120) }
      }
    }
    let credential
    try {
      credential = await resolveCredential()
    } catch (error) {
      credential = undefined
      lastError = error?.message ?? String(error)
    }
    if (credential === undefined || credential === null) {
      return { ok: false, ms: Date.now() - startedAt, message: '还没有登录千问办公' }
    }
    const models = catalog.models().filter(entry => idOf(entry) !== '')
    if (models.length === 0) {
      return { ok: false, ms: Date.now() - startedAt, message: '目录里一个模型都没有' }
    }
    const disabled = disabledSet()
    const pick = models.find(entry => !disabled.has(idOf(entry))) ?? models[0]
    const result = await runPlain({
      modelId: idOf(pick),
      messages: [{ role: 'user', content: '只回两个字：在的' }],
      maxTokens: 64,
      timeoutMs: PROBE_TIMEOUT_MS,
    })
    const ms = result.ok === true ? result.totalMs : Date.now() - startedAt
    return {
      ok: result.ok === true && result.text !== '',
      ms,
      message: result.ok === true
        ? (result.text === '' ? '回来了但一个字都没有' : String(result.text).slice(0, 80))
        : String(result.message ?? '失败'),
    }
  }
  const prime = setTimeout(() => {
    void refresh(false)
    void ensureShim()
  }, 3_000)
  if (typeof prime.unref === 'function') prime.unref()
  return {
    adapter,
    status,
    refresh,
    login,
    quota,
    renew,
    setModelDisabled,
    setAllModelsDisabled,
    degrade,
    test,

// 多账号之后不能再一把清空 —— 用户点退出指的是卡片上正在用的那个号，
    async logout() {
      const store = readState()
      const account = pickUsableAccount(store)
      if (account === null) {
        clearLocalCredential()
        recycleShim()
        onTopology()
      } else {
        await accountDelete({ accountId: account.id })
      }
      return status()
    },
    accounts() {
      return accountList()
    },
    accountCreate,
    accountUse,
    accountUpdate,
    accountDelete,
    async reload() {
// 登录失败 —— 这正是 2026-11-28 那次「登录未完成」的成因）。
      modelError = ''
      let credential
      try {
        credential = await resolveCredential()
      } catch (error) {
        modelError = error?.message ?? String(error)
        logger.warn?.(`get-it-for-free: 千问办公取凭据失败：${modelError}`)
        return status()
      }
      if (credential === undefined || credential === null) {
        modelError = '千问办公还没接上：先在本机 QwenWork 桌面端登录一次'
        return status()
      }
// 失败按 1/3/8 秒各重试一次；仍失败就保留旧目录（stale-while-revalidate），不清空列表。
      for (let attempt = 0; ; attempt += 1) {
        try {
          const next = await catalog.refresh({ credential })
          if (Array.isArray(next) && next.length > 0) onTopology()
          modelError = catalog.models().length === 0 ? '千问办公没有返回任何模型' : ''
        } catch (error) {
          modelError = error?.message ?? String(error)
          logger.warn?.(`get-it-for-free: 千问办公刷新模型失败：${modelError}`)
        }
        if (modelError === '' || attempt >= CATALOG_RETRY_DELAYS_MS.length) break
        const waitMs = CATALOG_RETRY_DELAYS_MS[attempt]
        logger.warn?.(`get-it-for-free: 千问办公模型目录将在 ${waitMs / 1000} 秒后重试（${attempt + 1}/${CATALOG_RETRY_DELAYS_MS.length}）`)
        await new Promise(resolve => setTimeout(resolve, waitMs))
      }
      return status()
    },
    dispose() {
      disposed = true
      clearTimeout(prime)
      const closing = shim?.close
      shim = null
      if (typeof closing === 'function') Promise.resolve(closing()).catch(() => {})
    },
  }
}