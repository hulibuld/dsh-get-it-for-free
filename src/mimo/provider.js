// Wire facts that matter (measured by the upstream project on 2026-10-12):

import { MiMoCredentialStore } from './credential.js'
import {
  MiMoCatalog,
  MIMO_DISPLAY_NAME,
  MIMO_PROVIDER,
  describeModel,
  displayNameOf,
  readDesktopCatalog,
} from './catalog.js'
import { MiMoSession } from './session.js'
import { MiMoQuotaReader } from './quota.js'
import { createChannel } from '../channel.js'
import { readSse } from '../http.js'
import { finishReason, readStream } from '../stream.js'
import { toChatMessages } from '../messages.js'

export { MIMO_DISPLAY_NAME, MIMO_PROVIDER }

const DEFAULT_MAX_TOKENS = 65536
const MIMO_429_DEFAULT_COOLDOWN_MS = 60_000
const MIMO_429_MIN_COOLDOWN_MS = 15_000
const MIMO_429_MAX_COOLDOWN_MS = 15 * 60_000
const MIMO_429_QUOTA_COOLDOWN_MS = 10 * 60_000

function parseRetryAfterMs(headerValue, detailText) {
  if (typeof headerValue === 'string' && headerValue.trim().length > 0) {
    const trimmed = headerValue.trim()
    const seconds = Number(trimmed)
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(MIMO_429_MAX_COOLDOWN_MS, Math.max(MIMO_429_MIN_COOLDOWN_MS, Math.round(seconds * 1000)))
    }
    const at = Date.parse(trimmed)
    if (Number.isFinite(at) && at > Date.now()) {
      return Math.min(MIMO_429_MAX_COOLDOWN_MS, Math.max(MIMO_429_MIN_COOLDOWN_MS, at - Date.now()))
    }
  }
  if (typeof detailText === 'string' && detailText.length > 0) {
    if (/quota|exhaust|limit\s*exceeded|余额不足|额度已用尽/i.test(detailText)) {
      return MIMO_429_QUOTA_COOLDOWN_MS
    }
  }
  return MIMO_429_DEFAULT_COOLDOWN_MS
}

function toModelRows(provider, models) {
  return models.map(entry => ({
    provider,
    id: entry.id,
    name: displayNameOf(entry),
    description: entry.supportsImages === true ? '小米 MiMo · 桌面端额度 · 支持图片' : '小米 MiMo · 桌面端额度',
    inputModalities: entry.supportsImages === true ? ['text', 'image'] : ['text'],
  }))
}

export function createMiMo({ logger = console, onTopology = () => {}, region, serverUrl } = {}) {
  const store = new MiMoCredentialStore({})
  const catalog = new MiMoCatalog()
  let session = new MiMoSession({ region, serverUrl })
  let identity
  let rosterFor
  let disposed = false
  const cooldownUntil = new Map()
  const quota = new MiMoQuotaReader({ getSession: () => session })
  function cooldownKey(modelId) {
    return `${identity ?? 'anon'}:${modelId ?? '*'}`
  }
  function activeCooldownMs(modelId) {
    const until = cooldownUntil.get(cooldownKey(modelId)) ?? 0
    const remaining = until - Date.now()
    if (remaining <= 0) {
      if (until > 0) cooldownUntil.delete(cooldownKey(modelId))
      return 0
    }
    return remaining
  }
  async function adopt() {
    if (disposed) return undefined
    const status = await store.status()
    if (status.signedIn !== true) {
      if (identity !== undefined) {
        identity = undefined
        rosterFor = undefined
        cooldownUntil.clear()
        session = new MiMoSession({ region, serverUrl })
        quota.invalidate()
        onTopology()
      }
      return undefined
    }
    const next = store.identityOf(status.credential)
    const sessionOpts = {
      jar: MiMoCredentialStore.jarFor(status.credential),
      region: status.credential.region ?? region,
      serverUrl: status.credential.serverUrl ?? serverUrl,
    }
    if (next !== identity) {
      identity = next
      rosterFor = undefined
      cooldownUntil.clear()
      session = new MiMoSession(sessionOpts)
      quota.invalidate()
      onTopology()
      return status.credential
    }
    if (!session.hasPassport()) {
      session = new MiMoSession(sessionOpts)
      quota.invalidate()
    }
    return status.credential
  }
  async function refreshRoster(signal) {
    if (identity === undefined || identity === rosterFor) return
    try {
      const local = readDesktopCatalog()
      const adopted =
        local !== undefined && catalog.adoptDesktopModels(local.models) === true
          ? true
          : await catalog.refreshFromGateway(session, { signal })
      if (adopted === true) {
        rosterFor = identity
        onTopology()
      }
    } catch (error) {
      logger.warn?.(`get-it-for-free: MiMo 模型目录刷新失败：${error?.message ?? error}`)
    }
  }
  async function* stream(options, modelId) {
    const credential = await adopt()
    if (credential === undefined) {
      throw new Error('MiMo 尚未登录：请先登录小米 MiMo 桌面端，或把 passToken 写进 ~/.dsh/.mimo-connect-auth.json')
    }
    const remainingCooldownMs = activeCooldownMs(modelId)
    if (remainingCooldownMs > 0) {
      const waitSec = Math.ceil(remainingCooldownMs / 1000)
      const err = new Error(`MiMo 触发限流冷却（${modelId}），请约 ${waitSec} 秒后重试`)
      err.status = 429
      err.code = 'RATE_LIMIT'
      err.retryAfterMs = remainingCooldownMs
      throw err
    }
    await session.ensureSession()
    await refreshRoster(options?.signal)
    const budget = Number.isSafeInteger(options?.maxTokens) && options.maxTokens > 0 ? options.maxTokens : DEFAULT_MAX_TOKENS
    const body = JSON.stringify({
      model: modelId,
      messages: toChatMessages(options?.messages, undefined, []),
      stream: true,
      max_tokens: budget,
    })
    const response = await session.chatStream(body, options?.signal)
    if (!response.ok) {
      let detail = ''
      try {
        detail = (await response.text()).slice(0, 400)
      } catch { /* body already gone */ }
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'), detail)
        cooldownUntil.set(cooldownKey(modelId), Date.now() + retryAfterMs)
        quota.invalidate()
        const waitSec = Math.ceil(retryAfterMs / 1000)
        const err = new Error(
          `MiMo 触发限流（HTTP 429，冷却 ${waitSec} 秒）${detail === '' ? '' : ` · ${detail}`}`,
        )
        err.status = 429
        err.code = 'RATE_LIMIT'
        err.retryAfterMs = retryAfterMs
        throw err
      }
      throw new Error(`MiMo 拒绝了这个请求：HTTP ${response.status}${detail === '' ? '' : ` · ${detail}`}`)
    }
    const channel = createChannel()
    void readSse(response.body, payload => channel.push(payload), options?.signal)
      .then(() => channel.push(undefined))
      .catch(error => channel.push(error instanceof Error ? error : new Error(String(error))))

// readStream 只把上游的 finish 记进快照，不产出 finish 块 —— 而宿主的块协议
    const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
    if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
    yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
  }
  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: MIMO_DISPLAY_NAME }
    },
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
      const credential = await adopt()
      if (credential === undefined) return []
      return toModelRows(provider, catalog.current())
    },
    async resolveModel(provider, model) {
      const entry = catalog.find(model) ?? describeModel(model)
      return {
        provider,
        id: entry.id,
        name: displayNameOf(entry),
        inputModalities: entry.supportsImages === true ? ['text', 'image'] : ['text'],
        context: { contextWindow: entry.contextWindow },
        defaultMaxTokens: entry.maxTokens,
      }
    },
    async prepareCall(provider, model) {
      return {
        model: await adapter.resolveModel(provider, model),
        stream: options => stream(options, model),
      }
    },
  }
  async function status(options = {}) {
    const credential = await adopt()
    if (credential === undefined) {
      return { signedIn: false, provider: MIMO_PROVIDER, reason: '未在小米 MiMo 桌面端登录' }
    }
    let allowance
    try {
      allowance = await quota.read({ force: options.force === true })
    } catch (error) {
      logger.warn?.(`get-it-for-free: MiMo 额度读取失败：${error?.message ?? error}`)
    }
    if (catalog.source() !== 'gateway') {
      void refreshRoster(undefined)
    }
    return {
      signedIn: true,
      provider: MIMO_PROVIDER,
      region: session.region,
      serverUrl: session.serverUrl,
      source: credential.source === 'desktop' ? 'desktop' : 'plugin',
      models: catalog.current().map(entry => ({ id: entry.id, name: displayNameOf(entry) })),
      rosterSource: catalog.source(),
      quota: allowance ?? null,
    }
  }
  return {
    adapter,
    status,
    quota,
    dispose() {
      disposed = true
      cooldownUntil.clear()
    },
  }
}