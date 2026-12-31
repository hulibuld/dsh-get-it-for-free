import { createChannel } from '../channel.js'
import { finishReason, readStream } from '../stream.js'
import { CAPY_DISPLAY_NAME, CAPY_LIMITS, CAPY_PROVIDER, CAPY_TIMEOUTS, redactSecrets } from './config.js'
import { createCapyCatalog } from './catalog.js'
import { createCapyLoginController } from './login.js'
import { createCapyProxyManager } from './proxy.js'
import { createCapySession } from './session.js'
import { createConcurrencyQueue, isCapyVisionModel, runCapyTurn } from './turn.js'

export { CAPY_DISPLAY_NAME, CAPY_PROVIDER }

export function createCapy({ env = process.env, logger = console, onTopology = () => {}, fetchImpl = fetch } = {}) {
  const proxy = createCapyProxyManager({ env, fetchImpl })
  const session = createCapySession({ env, proxyFetch: (url, init) => proxy.fetch(url, init), fetchImpl })
  const catalog = createCapyCatalog({ session, proxy })
  const queue = createConcurrencyQueue(CAPY_LIMITS.maxConcurrency)

  const refreshCatalog = async options => {
    const result = await catalog.refresh(options)
    onTopology()
    return result
  }

  const loginCtl = createCapyLoginController({
    env,
    proxy,
    session,
    onSignedIn: async () => {
      await refreshCatalog({ force: true })
    },
  })

  void proxy.testEgress().then(tested => {
    if (tested?.qualified && session.isSignedIn()) return refreshCatalog({ force: false })
    return undefined
  }).catch(err => {
    logger.warn?.(`capy: boot egress probe skipped (${redactSecrets(err?.message ?? err)})`)
  })

  const disabledSet = () => new Set(session.readStore().disabledModels)

  const status = () => {
    const store = session.readStore()
    const signedIn = session.isSignedIn()
    const disabled = new Set(store.disabledModels)
    const modelRows = catalog.getModels().map(m => ({
      id: m.id,
      name: m.name,
      disabled: disabled.has(m.id),
      dead: false,
    }))
    return {
      provider: CAPY_PROVIDER,
      signedIn,
      needsRelogin: session.needsRelogin(),
      loginPending: loginCtl.isPending(),
      accounts: signedIn ? [{
        id: store.sessionId || 'capy-default',
        nickname: store.accountName || 'Capy',
        enabled: true,
        active: true,
        expiresAt: 0,
        refreshable: true,
      }] : [],
      models: modelRows,
      modelList: modelRows,
      proxy: proxy.status(),
      error: catalog.getLastError(),
    }
  }

  const testProxy = async () => {
    const tested = await proxy.testEgress()
    if (tested.qualified && session.isSignedIn()) await refreshCatalog({ force: true })
    else if (!tested.qualified) { catalog.clear(); onTopology() }
    return { ok: tested.ok, proxy: proxy.status(), test: tested }
  }

  async function resolveModel(provider, model) {
    const id = String(model ?? '')
    const found = catalog.getModels().find(m => m.id === id)
    return {
      provider,
      id,
      name: found?.name ?? id,
      inputModalities: isCapyVisionModel(id) ? ['text', 'image'] : ['text'],
      context: { contextWindow: found?.contextWindow ?? 128_000 },
      defaultMaxTokens: found?.maxOutputTokens ?? 8_192,
    }
  }

  async function* stream(options, modelId) {
    if (!session.isSignedIn()) throw new Error('尚未登录 Capy 账号')
    if (!proxy.isQualified()) await proxy.testEgress()
    if (!proxy.isQualified()) {
      throw new Error(proxy.status().reason || '当前网络出口未通过六国地区核验（US/CA/GB/AU/NZ/IE），请切换本机代理后重试')
    }
    const outerSignal = options?.signal
    if (outerSignal?.aborted === true) return

    const id = String(modelId || options?.model || '')
    const tools = Array.isArray(options?.tools) ? options.tools : []
    let release
    try {
      release = await queue.acquire(outerSignal)
    } catch (err) {
      if (err?.name === 'AbortError' || outerSignal?.aborted === true) return
      throw err
    }
    let handoffStarted = false

    const controller = new AbortController()
    const onOuterAbort = () => { try { controller.abort() } catch { /* ignore */ } }
    outerSignal?.addEventListener?.('abort', onOuterAbort, { once: true })
    const timeoutTimer = setTimeout(() => { try { controller.abort() } catch { /* ignore */ } }, CAPY_TIMEOUTS.turnMaxMs + 15_000)
    timeoutTimer.unref?.()

    const channel = createChannel()
    const pushDelta = delta => {
      channel.push(JSON.stringify({
        id: 'capy',
        object: 'chat.completion.chunk',
        model: id,
        choices: [{ index: 0, delta, finish_reason: null }],
      }))
    }

    void (async () => {
      let streamedAny = false
      try {
        const res = await runCapyTurn({
          session,
          modelId: id,
          reasoningMode: options?.reasoningEffort,
          system: options?.system,
          messages: options?.messages ?? [],
          tools,
          signal: controller.signal,
          onDelta: text => {
            if (!text) return
            streamedAny = true
            pushDelta({ content: text })
          },
        })
        if (res.toolCalls.length > 0) {
          res.toolCalls.forEach((call, idx) => {
            pushDelta({
              tool_calls: [{
                index: idx,
                id: call.id,
                type: 'function',
                function: {
                  name: call.name,
                  arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}),
                },
              }],
            })
          })
        } else if (!streamedAny && res.text) {
          pushDelta({ content: res.text })
        }
        channel.push(JSON.stringify({
          id: 'capy',
          object: 'chat.completion.chunk',
          model: id,
          ...(res.usage ? { usage: res.usage } : {}),
          choices: [{ index: 0, delta: {}, finish_reason: res.toolCalls.length > 0 ? 'tool_calls' : 'stop' }],
        }))
        channel.push(undefined)
      } catch (error) {
        const isUserAbort = outerSignal?.aborted === true
        if (isUserAbort) {
          channel.push(undefined)
          return
        }
        channel.push(new Error(redactSecrets(error?.message ?? error)))
      } finally {
        clearTimeout(timeoutTimer)
        outerSignal?.removeEventListener?.('abort', onOuterAbort)
        release()
      }
    })()
    handoffStarted = true

    try {
      const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
      if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
      yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
    } catch (error) {
      yield { type: 'finish', reason: { kind: 'error', failure: { message: redactSecrets(error?.message ?? error), code: 'TRANSPORT' } } }
    } finally {
      clearTimeout(timeoutTimer)
      outerSignal?.removeEventListener?.('abort', onOuterAbort)
      try { controller.abort() } catch { /* ignore */ }
      if (!handoffStarted) release()
    }
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: CAPY_DISPLAY_NAME }
    },
    providerRetryPolicy() {
      return Object.freeze({ mode: 'none', maxRetries: 0, retryableCodes: Object.freeze([]) })
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(provider, model, image) {
      return { width: image.width, height: image.height }
    },
    async listModels(provider) {
      if (!session.isSignedIn() || !proxy.isQualified()) return []
      if (catalog.getModels().length === 0) await refreshCatalog({ force: false })
      const disabled = disabledSet()
      return catalog.getModels()
        .filter(m => !disabled.has(m.id))
        .map(m => ({
          provider,
          id: m.id,
          name: m.name,
          description: `Capy · 广告免费模型 (${proxy.currentCountry() || 'US'})`,
          inputModalities: isCapyVisionModel(m.id) ? ['text', 'image'] : ['text'],
          context: { contextWindow: m.contextWindow },
        }))
    },
    resolveModel,
    async prepareCall(provider, model) {
      const id = String(model ?? '')
      return {
        model: await resolveModel(provider, id),
        stream: options => stream(options, id),
      }
    },
    stream(options) {
      return stream(options, String(options?.model ?? ''))
    },
  }

  return {
    adapter,
    status,
    login: () => loginCtl.startBrowserLogin(),
    cancelLogin: () => loginCtl.cancel(),
    loginWithCookie: cookie => loginCtl.loginWithCookie(cookie),
    logout: () => { catalog.clear(); const res = session.logout(); onTopology(); return res },
    refreshCatalog,
    setModelsDisabled: ({ ids = [], disabled = true }) => {
      const current = disabledSet()
      for (const id of ids) {
        if (disabled) current.add(id)
        else current.delete(id)
      }
      session.writeStore({ disabledModels: [...current] })
      onTopology()
      return { disabledModels: [...current] }
    },
    testProxy,
    dispose: async () => {
      await loginCtl.dispose()
      await proxy.dispose()
    },
  }
}
