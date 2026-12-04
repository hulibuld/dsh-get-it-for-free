import { applyFingerprint, endpointFor, sessionForConversation, wireFor } from './upstream.js'
import { CODE, postStreamed } from './http.js'
import { egressFetch } from './egress.js'

const ECHO_SOURCES = [
  { url: 'https://api.ipify.org?format=json', pick: payload => payload?.ip },
  { url: 'https://ipinfo.io/json', pick: payload => payload?.ip, extra: payload => payload?.country },
  { url: 'https://ipapi.co/json/', pick: payload => payload?.ip, extra: payload => payload?.country_code },
]

export const STATE = {
  available: 'available',
  regionBlocked: 'region-blocked',
  unavailable: 'unavailable',
  throttled: 'throttled',
  unknown: 'unknown',
}

const PING_PROMPT = 'ping'

export async function probeModel(model, { attributionUserAgent, signal, timeoutMs = 45000 } = {}) {
  const started = Date.now()
  const session = sessionForConversation('probe:get-it-for-free')
  const wire = wireFor(model.id)
  const body = buildPing(model.id, wire)
  applyFingerprint(body, wire === 'responses' ? true : wire === 'messages' ? 'claude' : false)
  let firstDelta
  let streamError
  try {
    await postStreamed({
      path: endpointFor(model.id),
      body,
      session,
      attributionUserAgent,
      signal,
      timeoutMs,
      onData: payload => {
        if (streamError === undefined && /"(?:type"\s*:\s*"error"|"error"\s*:)/.test(payload)) {
          try {
            const parsed = JSON.parse(payload)
            const failure = parsed?.error ?? (parsed?.type === 'error' ? parsed : undefined)
            if (failure !== undefined && failure !== null) {
              streamError = typeof failure.message === 'string' ? failure.message : 'upstream error'
              return
            }
          } catch { /* not JSON the lane emits; the delta regex below still runs */ }
        }
        if (firstDelta !== undefined) return
        if (/"(delta|content|text|output_item)"|response\.(output_item|output_text|function_call)/.test(payload)) firstDelta = Date.now()
      },
    })
    if (streamError !== undefined) {
      const detail = streamError.slice(0, 200)
      const latencyMs = Date.now() - started
      if (/free tier can only be used from within/i.test(streamError)) {
        return { state: STATE.unavailable, detail, latencyMs }
      }
      if (/unavailable|not supported|does not support|no such model|unknown model|invalid model|deprecated|no longer available/i.test(streamError)) {
        return { state: STATE.unavailable, detail, latencyMs }
      }
      return { state: STATE.unknown, detail, latencyMs }
    }
    return { state: STATE.available, latencyMs: Date.now() - started, ttftMs: firstDelta === undefined ? undefined : firstDelta - started }
  } catch (error) {
    return {
      state: stateOf(error),
      detail: typeof error?.message === 'string' ? error.message.slice(0, 200) : String(error),
      latencyMs: Date.now() - started,
    }
  }
}

function buildPing(modelId, wire) {
  if (wire === 'responses') {
    return {
      model: modelId,
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: PING_PROMPT }] }],
      stream: true,
      store: false,
      max_output_tokens: 16,
    }
  }
  if (wire === 'messages') {
    return {
      model: modelId,
      messages: [{ role: 'user', content: PING_PROMPT }],
      stream: true,
      max_tokens: 16,
    }
  }
  return { model: modelId, messages: [{ role: 'user', content: PING_PROMPT }], stream: true, max_tokens: 16 }
}

const ROUTING_REFUSAL_STATUS = new Set([400, 404, 422])

function stateOf(error) {
  switch (error?.code) {
    case CODE.region: return STATE.regionBlocked
    case CODE.quota: return STATE.throttled
    case CODE.laneLocked: return STATE.unavailable
    default: break
  }
  const message = String(error?.message ?? '')
  const gatewayTrouble = Number.isInteger(error?.status) && error.status >= 500
  const named = error?.unavailable === true
    || (!gatewayTrouble && /unavailable|not supported|no such model|unknown model|invalid model/i.test(message))
  if (named) return STATE.unavailable
  if (Number.isInteger(error?.status) && ROUTING_REFUSAL_STATUS.has(error.status)) return STATE.unavailable
  return STATE.unknown
}

export async function detectEgress({ signal, timeoutMs = 8000 } = {}) {
  for (const source of ECHO_SOURCES) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    const relayAbort = () => controller.abort()
    signal?.addEventListener('abort', relayAbort, { once: true })
    try {
      const response = await egressFetch(source.url, { signal: controller.signal, redirect: 'error', headers: { accept: 'application/json' } })
      if (!response.ok) continue
      const payload = await response.json()
      const ip = source.pick(payload)
      if (typeof ip !== 'string' || ip === '') continue
      const country = source.extra?.(payload)
      return { ip, ...country === undefined ? {} : { country: String(country) } }
    } catch {
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', relayAbort)
    }
  }
  return undefined
}

export async function probeCatalog(models, options = {}, onResult = () => {}, concurrency = 2) {
  const results = {}
  let cursor = 0
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, models.length)) }, async () => {
    while (cursor < models.length) {
      const index = cursor++
      const model = models[index]
      const startedAt = Date.now()
      const result = { ...await probeModel(model, options), startedAt }
      results[model.id] = result
      onResult(model.id, result)
    }
  })
  await Promise.all(workers)
  return results
}