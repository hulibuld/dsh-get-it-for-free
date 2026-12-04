import { CODE, UpstreamError, classifyFailure, classifyStreamFailure, readHead, readSse, replayStream, sniffBody, transportCause } from './http.js'
import { APP_USER_AGENT } from './ua.js'
import { egressFetch } from './egress.js'
import { chatEndpoint, defaultHeaders, getProvider, modelsEndpoint, providerModelId } from './providers/index.js'
import { displayModelName } from './catalog.js'

export const AGGREGATE_CHANNEL = 'aggregate'

const WIRE_BY_FORMAT = Object.freeze({
  'openai-chat': 'chat',
  'openai-responses': 'responses',
  'anthropic-messages': 'messages',
})

const CHAT_SUFFIX = Object.freeze({
  'openai-chat': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/messages',
})

const DEFAULT_CONTEXT_WINDOW = 131072
const DEFAULT_MAX_OUTPUT = 32768
const SNIFF_BYTES = 4096
const LISTING_TIMEOUT_MS = 15000
const TURN_TIMEOUT_MS = 300000
const USER_AGENT = APP_USER_AGENT

function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function settingFor(config, providerId) {
  const providers = config?.providers
  if (!isRecord(providers)) return null
  const setting = providers[providerId]
  return isRecord(setting) ? setting : null
}

function hasPlaceholder(baseUrl) {
  return /\{[^}]*\}/.test(baseUrl)
}

function effectiveBaseUrl(provider, setting) {
  const override = text(setting?.baseUrl)
  const base = override !== '' ? override : text(provider.baseUrl)
  return base.replace(/\/+$/, '')
}

function effectiveModelsUrl(provider, setting) {
  const declared = modelsEndpoint(provider)
  if (declared === null) return null
  const override = text(setting?.baseUrl).replace(/\/+$/, '')
  const registryBase = text(provider.baseUrl).replace(/\/+$/, '')
  if (override === '' || registryBase === '' || !declared.startsWith(registryBase)) return declared
  return `${override}${declared.slice(registryBase.length)}`
}

function effectiveChatUrl(provider, setting) {
  const override = text(setting?.baseUrl).replace(/\/+$/, '')
  const declared = chatEndpoint(provider)
  if (declared !== null) {
    const registryBase = text(provider.baseUrl).replace(/\/+$/, '')
    const url = override === '' || registryBase === '' ? declared : `${override}${declared.slice(registryBase.length)}`
    return hasPlaceholder(url) ? null : url
  }
  const suffix = CHAT_SUFFIX[provider.format]
  if (override === '' || suffix === undefined || hasPlaceholder(override)) return null
  return `${override}${suffix}`
}

function authUsable(provider, setting) {
  if (provider.auth.kind === 'oauth' || provider.auth.kind === 'adc') return false
  if (provider.auth.kind === 'apiKey') return text(setting?.apiKey) !== ''
  return true
}

function modelIdsFor(provider, setting) {
  const override = stringList(setting?.models)
  if (override.length > 0) return { ids: override, source: 'static' }
  const discovered = stringList(setting?.discovered)
  if (discovered.length > 0) return { ids: discovered, source: 'discovered' }
  return { ids: provider.models.map(model => model.id), source: 'static' }
}

function stringList(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const ids = []
  for (const raw of value) {
    const id = text(raw)
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function entryOf(provider, modelId, source) {
  const row = provider.models.find(model => model.id === modelId) ?? null
  const contextWindow = number(row?.contextWindow) ?? DEFAULT_CONTEXT_WINDOW
  const label = text(row?.name) !== '' ? text(row.name) : displayModelName(modelId)
  return {
    id: providerModelId(provider.id, modelId),
    name: `${provider.name} ${label}`,
    channel: AGGREGATE_CHANNEL,
    providerId: provider.id,
    modelId,
    format: provider.format,
    vision: row?.vision === true,
    reasoning: row?.reasoning !== false,
    contextWindow,
    maxOutput: Math.min(DEFAULT_MAX_OUTPUT, contextWindow),
    wire: WIRE_BY_FORMAT[provider.format],
    source,
    canDisableThinking: true,
    regionSensitive: false,
  }
}

export function buildAggregateCatalog(config) {
  if (config?.enabled === false) return []
  const providers = config?.providers
  if (!isRecord(providers)) return []
  const entries = []
  for (const [key, setting] of Object.entries(providers)) {
    if (!isRecord(setting) || setting.enabled !== true) continue
    const provider = getProvider(key)
    if (provider === null) continue
    if (!authUsable(provider, setting)) continue
    if (effectiveChatUrl(provider, setting) === null) continue
    const { ids, source } = modelIdsFor(provider, setting)
    for (const modelId of ids) entries.push(entryOf(provider, modelId, source))
  }
  return entries
}

export function isAggregateEntry(entry) {
  return entry?.channel === AGGREGATE_CHANNEL
}

export function resolveProvider(config, providerId) {
  const id = text(providerId)
  const provider = id === '' ? null : getProvider(id)
  if (provider === null) {
    throw new UpstreamError(`the aggregate lane has no provider "${id === '' ? String(providerId ?? '') : id}"`, CODE.client)
  }
  const setting = settingFor(config, provider.id)
  if (setting?.enabled === false) {
    throw new UpstreamError(`"${provider.name}" is switched off in the aggregate settings`, CODE.client)
  }
  if (provider.auth.kind === 'oauth' || provider.auth.kind === 'adc') {
    throw new UpstreamError(`"${provider.name}" signs in with ${provider.auth.kind}, not with an API key, so the aggregate lane does not serve it`, CODE.credential)
  }
  const apiKey = text(setting?.apiKey)
  if (provider.auth.kind === 'apiKey' && apiKey === '') {
    throw new UpstreamError(`"${provider.name}" needs an API key: paste one in the aggregate settings (the provider issues them at ${provider.auth.url})`, CODE.credential)
  }
  const baseUrl = effectiveBaseUrl(provider, setting)
  if (baseUrl === '') {
    throw new UpstreamError(`"${provider.name}" has no base URL of its own — set one in the aggregate settings`, CODE.client)
  }
  if (hasPlaceholder(baseUrl)) {
    throw new UpstreamError(`"${provider.name}"'s base URL still carries a registry placeholder — set the real URL in the aggregate settings`, CODE.client)
  }
  const chatUrl = effectiveChatUrl(provider, setting)
  if (chatUrl === null) {
    throw new UpstreamError(`"${provider.name}" has no usable ${provider.format} endpoint`, CODE.client)
  }
  const headers = defaultHeaders(provider, apiKey)
  if (headers['user-agent'] === undefined) headers['user-agent'] = USER_AGENT
  return {
    providerId: provider.id,
    provider,
    apiKey,
    baseUrl,
    format: provider.format,
    wire: WIRE_BY_FORMAT[provider.format],
    chatUrl,
    modelsUrl: effectiveModelsUrl(provider, setting),
    headers,
  }
}

function redact(value, apiKey) {
  let source = String(value ?? '')
  const key = text(apiKey)
  if (key === '') return source
  const escaped = JSON.stringify(key).slice(1, -1)
  for (const needle of escaped === key ? [key] : [key, escaped]) {
    if (source.includes(needle)) source = source.split(needle).join('[redacted]')
  }
  return source
}

function classifyUpstream(status, bodyText, retryAfterMs, apiKey) {
  const safe = redact(bodyText, apiKey)
  let payload
  try { payload = JSON.parse(safe) } catch { payload = { error: { message: safe.slice(0, 300) || `HTTP ${status}` } } }
  const failure = classifyFailure(status, payload, retryAfterMs)
  for (const field of ['message', 'type']) {
    if (typeof failure[field] === 'string') failure[field] = redact(failure[field], apiKey)
  }
  return failure
}

function retryAfterMs(response) {
  const seconds = Number(response.headers.get('retry-after'))
  return Number.isFinite(seconds) && seconds > 0 ? Math.trunc(seconds * 1000) : undefined
}

export async function fetchProviderModels(config, providerId, { signal, timeoutMs = LISTING_TIMEOUT_MS } = {}) {
  let resolved
  try { resolved = resolveProvider(config, providerId) } catch { return null }
  if (resolved.modelsUrl === null) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  let callerAborted = false
  const onCallerAbort = () => { callerAborted = true; controller.abort() }
  signal?.addEventListener('abort', onCallerAbort, { once: true })
  try {
    const response = await egressFetch(resolved.modelsUrl, {
      headers: { ...resolved.headers, accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) return null
    const body = await response.text()
    let payload
    try { payload = JSON.parse(body) } catch { return null }
    return modelIdsFrom(payload)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onCallerAbort)
  }
}

export async function testProvider(config, providerId, { signal, timeoutMs = LISTING_TIMEOUT_MS } = {}) {
  let resolved
  try {
    resolved = resolveProvider(config, providerId)
  } catch (error) {
    return { ok: false, status: 0, message: String(error?.message ?? error) }
  }
  if (resolved.modelsUrl === null) {
    return {
      ok: false,
      status: 0,
      message: `"${resolved.provider.name}" declares no model listing, so its key cannot be verified without spending a generation`,
    }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  let callerAborted = false
  const onCallerAbort = () => { callerAborted = true; controller.abort() }
  signal?.addEventListener('abort', onCallerAbort, { once: true })
  try {
    const response = await egressFetch(resolved.modelsUrl, {
      headers: { ...resolved.headers, accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    })
    const body = await response.text().catch(() => '')
    if (!response.ok) {
      const failure = classifyUpstream(response.status, body, retryAfterMs(response), resolved.apiKey)
      return { ok: false, status: response.status, message: failure.message }
    }
    let payload
    try { payload = JSON.parse(redact(body, resolved.apiKey)) } catch { payload = null }
    const ids = modelIdsFrom(payload)
    if (ids === null) {
      return { ok: false, status: response.status, message: `the listing answered HTTP ${response.status} but its shape was not recognised` }
    }
    return { ok: true, status: response.status, message: `the key is accepted; ${ids.length} model(s) listed`, modelCount: ids.length }
  } catch (error) {
    if (callerAborted || signal?.aborted === true) return { ok: false, status: 0, message: 'request aborted' }
    if (error?.name === 'AbortError') return { ok: false, status: 0, message: `the provider did not answer within ${timeoutMs}ms` }
    return { ok: false, status: 0, message: redact(`the provider could not be reached: ${error?.message ?? error}${transportCause(error)}`, resolved.apiKey) }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onCallerAbort)
  }
}

function modelIdsFrom(payload) {
  const rows = Array.isArray(payload) ? payload
    : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.models) ? payload.models
        : null
  if (rows === null) return null
  const seen = new Set()
  const ids = []
  for (const row of rows) {
    let id = ''
    if (typeof row === 'string') id = text(row)
    else if (isRecord(row)) {
      for (const field of ['id', 'name', 'model', 'model_name']) {
        id = text(row[field])
        if (id !== '') break
      }
    }
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

export async function postAggregateStreamed({ config, providerId, modelId, body, signal, onData, timeoutMs = TURN_TIMEOUT_MS }) {
  const resolved = resolveProvider(config, providerId)
  const model = text(modelId)
  let outbound = body
  if (typeof outbound === 'string' && model !== '') {
    try { outbound = JSON.parse(outbound) }
    catch { throw new UpstreamError('aggregate request body is not valid JSON', CODE.client) }
    if (!isRecord(outbound)) throw new UpstreamError('aggregate request body must be a JSON object', CODE.client)
  }
  const bodyText = typeof outbound === 'string' ? outbound
    : JSON.stringify({ ...outbound, ...(model === '' ? {} : { model }), stream: true })
  let response
  try {
    response = await egressFetch(resolved.chatUrl, {
      method: 'POST',
      headers: { ...resolved.headers, accept: 'text/event-stream' },
      body: bodyText,
      redirect: 'error',
      signal,
    })
  } catch (error) {
    if (signal?.aborted === true || error?.name === 'AbortError') throw new UpstreamError('request aborted', CODE.aborted)
    throw new UpstreamError(
      `model request to ${resolved.provider.name} failed: ${redact(error?.message ?? error, resolved.apiKey)}${transportCause(error)}`,
      CODE.transport)
  }
  const setRetry = retryAfterMs(response)
  if (!response.ok) {
    const refusal = await response.text().catch(() => '')
    throw classifyUpstream(response.status, refusal, setRetry, resolved.apiKey)
  }
  if (response.body === null) throw new UpstreamError('model stream returned no body', CODE.empty)
  const head = await readHead(response.body, SNIFF_BYTES, { signal, timeoutMs })
  const shape = sniffBody(head.text)
  if (shape === 'empty') throw new UpstreamError('model stream returned no body', CODE.empty)
  if (shape === 'sse') {
    await readSse(replayStream(head), onData, signal, timeoutMs)
    return { status: response.status }
  }
  let rawText = head.text
  if (!head.done) {
    try {
      while (true) {
        const row = await head.reader.read()
        if (row.done) break
        if (row.value !== undefined) rawText += head.decoder.decode(row.value, { stream: true })
      }
    } catch (error) {
      await head.reader.cancel().catch(() => {})
      throw classifyStreamFailure(error, signal)
    }
  }
  rawText += head.decoder.decode()
  let payload
  try {
    payload = JSON.parse(redact(rawText, resolved.apiKey))
  } catch {
    if (/^\s*<(!doctype|html[\s>])/i.test(rawText)) {
      throw new UpstreamError(
        `the provider's front proxy answered HTTP ${response.status} with an HTML error page`,
        CODE.client, { status: response.status })
    }
    throw new UpstreamError(`unexpected non-stream response: ${redact(rawText, resolved.apiKey).slice(0, 200)}`, CODE.server, { status: response.status })
  }
  if (payload?.error !== undefined || payload?.type === 'error') {
    throw classifyUpstream(response.status, rawText, setRetry, resolved.apiKey)
  }
  for (const frame of synthesisedFrames(resolved.wire, payload, model)) onData(frame)
  return { status: response.status }
}

function synthesisedFrames(wire, payload, model) {
  if (wire === 'messages') return anthropicFrames(payload, model)
  if (wire === 'responses') return responsesFrames(payload, model)
  return chatFrames(payload, model)
}

function chatFrames(payload, model) {
  const choice = payload?.choices?.[0] ?? {}
  const message = choice.message ?? {}
  const frames = []
  const head = { id: text(payload?.id) || 'aggregate', object: 'chat.completion.chunk', created: number(payload?.created) ?? Math.floor(Date.now() / 1000), model }
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content
    : typeof message.reasoning === 'string' ? message.reasoning : ''
  if (reasoning !== '') {
    frames.push(JSON.stringify({ ...head, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: reasoning }, finish_reason: null }] }))
  }
  const content = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('') : ''
  if (content !== '') {
    frames.push(JSON.stringify({ ...head, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] }))
  }
  let index = 0
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    frames.push(JSON.stringify({
      ...head,
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index,
            id: text(call?.id) || `call_${index}`,
            type: 'function',
            function: { name: text(call?.function?.name), arguments: typeof call?.function?.arguments === 'string' ? call.function.arguments : '' },
          }],
        },
        finish_reason: null,
      }],
    }))
    index += 1
  }
  frames.push(JSON.stringify({
    ...head,
    choices: [{ index: 0, delta: {}, finish_reason: text(choice.finish_reason) || 'stop' }],
    ...payload?.usage === undefined ? {} : { usage: payload.usage },
  }))
  return frames
}

function anthropicFrames(payload, model) {
  const usage = isRecord(payload?.usage) ? payload.usage : undefined
  const frames = [JSON.stringify({
    type: 'message_start',
    message: {
      id: text(payload?.id) || 'aggregate',
      type: 'message',
      role: 'assistant',
      model,
      ...usage === undefined ? {} : { usage },
    },
  })]
  const blocks = Array.isArray(payload?.content) ? payload.content : []
  blocks.forEach((block, index) => {
    const type = text(block?.type)
    if (type === 'tool_use') {
      frames.push(JSON.stringify({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: text(block?.id) || `toolu_${index}`, name: text(block?.name) } }))
      frames.push(JSON.stringify({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block?.input ?? {}) } }))
    } else if (type === 'thinking' || type === 'redacted_thinking') {
      frames.push(JSON.stringify({ type: 'content_block_start', index, content_block: { type } }))
      const thinking = typeof block?.thinking === 'string' ? block.thinking : ''
      if (thinking !== '') frames.push(JSON.stringify({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } }))
    } else {
      frames.push(JSON.stringify({ type: 'content_block_start', index, content_block: { type: type === '' ? 'text' : type } }))
      const value = typeof block?.text === 'string' ? block.text : ''
      if (value !== '') frames.push(JSON.stringify({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: value } }))
    }
    frames.push(JSON.stringify({ type: 'content_block_stop', index }))
  })
  frames.push(JSON.stringify({
    type: 'message_delta',
    delta: { stop_reason: text(payload?.stop_reason) || 'end_turn', stop_sequence: payload?.stop_sequence ?? null },
    ...usage === undefined ? {} : { usage: { output_tokens: number(usage.output_tokens) ?? 0 } },
  }))
  frames.push(JSON.stringify({ type: 'message_stop' }))
  return frames
}

function responsesFrames(payload, model) {
  const frames = []
  const output = Array.isArray(payload?.output) ? payload.output : []
  output.forEach((item, outputIndex) => {
    const type = text(item?.type)
    if (type === 'reasoning') {
      const summary = Array.isArray(item?.summary) ? item.summary : []
      const delta = summary.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
      if (delta !== '') frames.push(JSON.stringify({ type: 'response.reasoning_summary_text.delta', item_id: text(item?.id), output_index: outputIndex, delta }))
      return
    }
    if (type === 'message') {
      const content = Array.isArray(item?.content) ? item.content : []
      const delta = content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
      if (delta !== '') frames.push(JSON.stringify({ type: 'response.output_text.delta', item_id: text(item?.id), output_index: outputIndex, delta }))
      return
    }
    if (type === 'function_call') {
      frames.push(JSON.stringify({ type: 'response.output_item.added', output_index: outputIndex, item }))
      frames.push(JSON.stringify({
        type: 'response.function_call_arguments.delta',
        item_id: text(item?.id),
        output_index: outputIndex,
        delta: typeof item?.arguments === 'string' ? item.arguments : '',
      }))
    }
  })
  frames.push(JSON.stringify({ type: 'response.completed', response: { ...payload, model: text(payload?.model) || model } }))
  return frames
}