import { randomUUID } from 'node:crypto'
import { createChannel } from '../channel.js'
import { finishReason, readStream } from '../stream.js'
import { buildSinglePrompt, buildToolProtocolPrompt, createConcurrencyQueue, parseAndValidateToolCalls } from '../capy/turn.js'
import { DEEPSEEK_WEB_DISPLAY_NAME, DEEPSEEK_WEB_MODELS, DEEPSEEK_WEB_PROVIDER, DEEPSEEK_WEB_TIMEOUTS } from './config.js'
import { createDeepSeekWebLoginController } from './login.js'
import { solvePowChallengeAsync } from './pow.js'
import { createDeepSeekWebSession } from './session.js'
import { parseDeepSeekWebSse } from './stream.js'

export { DEEPSEEK_WEB_DISPLAY_NAME, DEEPSEEK_WEB_PROVIDER }

export function createDeepSeekWeb({ env = process.env, onTopology = () => {}, fetchImpl = fetch, powSolver } = {}) {
  const session = createDeepSeekWebSession({ env, fetchImpl })
  const queue = createConcurrencyQueue(1)
  let lastSearchAt = 0

  const loginCtl = createDeepSeekWebLoginController({
    env,
    session,
    onSignedIn: async () => { onTopology() },
  })

  const disabledSet = () => new Set(session.readStore().disabledModels)

  const status = () => {
    const store = session.readStore()
    const signedIn = session.isSignedIn()
    const disabled = new Set(store.disabledModels)
    const modelRows = DEEPSEEK_WEB_MODELS.map(m => ({
      id: m.id,
      name: m.name,
      disabled: disabled.has(m.id),
      dead: false,
    }))
    return {
      provider: DEEPSEEK_WEB_PROVIDER,
      signedIn,
      needsRelogin: session.needsRelogin(),
      loginPending: loginCtl.isPending(),
      accounts: signedIn ? [{
        id: 'deepseek-web-default',
        nickname: store.accountName || 'DeepSeek 网页账号',
        enabled: true,
        active: true,
        expiresAt: 0,
        refreshable: true,
      }] : [],
      models: modelRows,
      modelList: modelRows,
      error: loginCtl.getLastError?.() || '',
    }
  }

  const runCompletion = async ({ prompt, thinking = false, searchEnabled = false, signal }) => {
    const chatSessionId = await session.createChatSession(signal)
    try {
      const powRes = await session.webFetch('/api/v0/chat/create_pow_challenge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target_path: '/api/v0/chat/completion' }),
        signal,
      })
      if (!powRes.ok) throw new Error(`获取 DeepSeek PoW 挑战失败 (${powRes.status})`)
      const powPayload = await powRes.json()
      const powBizCode = Number(powPayload?.data?.biz_code ?? powPayload?.biz_code ?? powPayload?.code ?? 0)
      if (Number.isFinite(powBizCode) && powBizCode !== 0) {
        throw new Error(`获取 DeepSeek PoW 挑战失败 (${powBizCode})：${powPayload?.data?.biz_msg ?? powPayload?.biz_msg ?? powPayload?.msg ?? ''}`)
      }
      const challenge = powPayload?.data?.biz_data?.challenge ?? powPayload?.biz_data?.challenge ?? powPayload?.data?.challenge ?? powPayload?.challenge
      const powHeader = await solvePowChallengeAsync(challenge, { customSolver: powSolver, signal })

      const res = await session.webFetch('/api/v0/chat/completion', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ds-pow-response': powHeader,
        },
        body: JSON.stringify({
          chat_session_id: chatSessionId,
          parent_message_id: null,
          prompt,
          ref_file_ids: [],
          thinking_enabled: thinking,
          search_enabled: searchEnabled,
        }),
        signal: signal ?? AbortSignal.timeout(DEEPSEEK_WEB_TIMEOUTS.streamMs),
      })
      if (!res.ok || !res.body) throw new Error(`DeepSeek 网页推理失败 (${res.status})`)
      return { res, chatSessionId }
    } catch (error) {
      await session.deleteChatSession(chatSessionId)
      throw error
    }
  }

  async function resolveModel(provider, model) {
    const id = String(model ?? 'deepseek-chat')
    const found = DEEPSEEK_WEB_MODELS.find(m => m.id === id) ?? DEEPSEEK_WEB_MODELS[0]
    return {
      provider,
      id: found.id,
      name: found.name,
      inputModalities: ['text'],
      context: { contextWindow: found.contextWindow },
      defaultMaxTokens: found.maxOutputTokens,
    }
  }

  async function* stream(options, modelId) {
    if (!session.isSignedIn()) throw new Error('尚未登录 DeepSeek 网页版')
    const outerSignal = options?.signal
    if (outerSignal?.aborted === true) return

    const id = String(modelId || options?.model || 'deepseek-chat')
    const spec = DEEPSEEK_WEB_MODELS.find(m => m.id === id) ?? DEEPSEEK_WEB_MODELS[0]
    const tools = Array.isArray(options?.tools) ? options.tools : []
    const requestId = randomUUID()
    const nonce = randomUUID().slice(0, 12)
    const toolBlock = buildToolProtocolPrompt(tools, { requestId, nonce })
    const prompt = buildSinglePrompt({ system: options?.system, messages: options?.messages ?? [], toolBlock })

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
    const timeoutTimer = setTimeout(() => { try { controller.abort() } catch { /* ignore */ } }, DEEPSEEK_WEB_TIMEOUTS.streamMs)
    timeoutTimer.unref?.()

    const channel = createChannel()
    const pushDelta = delta => {
      channel.push(JSON.stringify({
        id: 'deepseek-web',
        object: 'chat.completion.chunk',
        model: spec.id,
        choices: [{ index: 0, delta, finish_reason: null }],
      }))
    }

    void (async () => {
      let chatSessionId = ''
      const chunks = []
      try {
        const created = await runCompletion({
          prompt,
          thinking: spec.thinking,
          searchEnabled: false,
          signal: controller.signal,
        })
        chatSessionId = created.chatSessionId
        for await (const ev of parseDeepSeekWebSse(created.res.body, { signal: controller.signal })) {
          if (controller.signal.aborted) break
          if (ev.type === 'reasoning-delta') pushDelta({ reasoning_content: ev.text })
          else if (ev.type === 'text-delta') {
            chunks.push(ev.text)
            if (tools.length === 0) pushDelta({ content: ev.text })
          }
        }
        const fullText = chunks.join('')
        let finishToken = 'stop'
        if (tools.length > 0) {
          const allowedNames = new Set(tools.map(t => t.name))
          const calls = parseAndValidateToolCalls(fullText, { requestId, nonce, allowedNames })
          if (calls && calls.length > 0) {
            calls.forEach((call, idx) => {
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
            finishToken = 'tool_calls'
          } else if (fullText) {
            pushDelta({ content: fullText })
          }
        }
        channel.push(JSON.stringify({
          id: 'deepseek-web',
          object: 'chat.completion.chunk',
          model: spec.id,
          choices: [{ index: 0, delta: {}, finish_reason: finishToken }],
        }))
        channel.push(undefined)
      } catch (error) {
        if (outerSignal?.aborted === true) {
          channel.push(undefined)
        } else if (error?.name === 'AbortError') {
          channel.push(new Error('DeepSeek 网页上游响应超时，已断开'))
        } else {
          channel.push(error instanceof Error ? error : new Error(String(error)))
        }
      } finally {
        clearTimeout(timeoutTimer)
        outerSignal?.removeEventListener?.('abort', onOuterAbort)
        if (chatSessionId) await session.deleteChatSession(chatSessionId)
        release()
      }
    })()
    handoffStarted = true

    try {
      const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
      if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
      yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
    } catch (error) {
      yield { type: 'finish', reason: { kind: 'error', failure: { message: String(error?.message ?? error), code: 'TRANSPORT' } } }
    } finally {
      clearTimeout(timeoutTimer)
      outerSignal?.removeEventListener?.('abort', onOuterAbort)
      try { controller.abort() } catch { /* ignore */ }
      if (!handoffStarted) release()
    }
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: DEEPSEEK_WEB_DISPLAY_NAME }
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
      if (!session.isSignedIn()) return []
      const disabled = disabledSet()
      return DEEPSEEK_WEB_MODELS
        .filter(m => !disabled.has(m.id))
        .map(m => ({
          provider,
          id: m.id,
          name: m.name,
          description: m.thinking ? 'DeepSeek 网页版 · 深度思考' : 'DeepSeek 网页版 · 快速',
          inputModalities: ['text'],
          context: { contextWindow: m.contextWindow },
        }))
    },
    resolveModel,
    async prepareCall(provider, model) {
      const id = String(model ?? 'deepseek-chat')
      return {
        model: await resolveModel(provider, id),
        stream: options => stream(options, id),
      }
    },
    stream(options) {
      return stream(options, String(options?.model ?? 'deepseek-chat'))
    },
  }

  const webSearch = async (query, { signal } = {}) => {
    if (!session.isSignedIn()) throw new Error('DeepSeek 网页版未登录')
    if (Date.now() - lastSearchAt < DEEPSEEK_WEB_TIMEOUTS.searchCooldownMs) {
      const err = new Error('DeepSeek 网页搜索冷却中')
      err.code = 'COOLDOWN'
      throw err
    }
    return queue(async () => {
      if (Date.now() - lastSearchAt < DEEPSEEK_WEB_TIMEOUTS.searchCooldownMs) {
        const err = new Error('DeepSeek 网页搜索冷却中')
        err.code = 'COOLDOWN'
        throw err
      }
      lastSearchAt = Date.now()
      const { res, chatSessionId } = await runCompletion({
        prompt: String(query ?? '').trim(),
        thinking: false,
        searchEnabled: true,
        signal,
      })
      const sources = []
      const textParts = []
      try {
        for await (const ev of parseDeepSeekWebSse(res.body, { signal })) {
          if (signal?.aborted === true) break
          if (ev.type === 'search-sources') sources.push(...ev.sources)
          else if (ev.type === 'text-delta') textParts.push(ev.text)
        }
      } finally {
        await session.deleteChatSession(chatSessionId)
      }
      return {
        sources,
        summary: textParts.join('').trim(),
      }
    }, signal)
  }

  const refresh = async () => {
    if (session.readStore().token) {
      try {
        const verified = await session.verifySession()
        if (verified?.accountName && verified.accountName !== session.readStore().accountName) {
          session.writeStore({ accountName: verified.accountName })
        }
      } catch {
        /* verifySession updates needsRelogin on explicit authFailed */
      }
      onTopology()
    }
    return status()
  }

  return {
    adapter,
    status,
    refresh,
    login: () => loginCtl.startBrowserLogin(),
    cancelLogin: () => loginCtl.cancel(),
    loginWithToken: body => loginCtl.loginWithToken(body),
    logout: () => { const res = session.logout(); onTopology(); return res },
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
    webSearch,
    isSignedIn: () => session.isSignedIn(),
    dispose: () => loginCtl.dispose(),
  }
}
