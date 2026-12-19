import { CLIENT_UA, UPSTREAM_BASE, gatewayHeaders, truncateSession } from './upstream.js'
import { egressFetch } from './egress.js'

export const CODE = {
  region: 'REGION_BLOCKED',
  quota: 'RATE_LIMIT',
  credential: 'INVALID_CREDENTIAL',
  authorization: 'AUTHORIZATION_REQUIRED',
  laneLocked: 'LANE_LOCKED',
  permission: 'PERMISSION_DENIED',
  exhausted: 'QUOTA_EXHAUSTED',
  transport: 'TRANSPORT',
  timeout: 'TIMEOUT',
  server: 'SERVER',
  client: 'CLIENT_ERROR',
  empty: 'EMPTY_RESPONSE',
  aborted: 'ABORTED',
}

export class UpstreamError extends Error {
  constructor(message, code, details = {}) {
    super(message)
    this.name = 'UpstreamError'
    this.code = code
    Object.assign(this, details)
  }
}

export function transportCause(error) {
  const parts = []
  let node = error
  for (let depth = 0; depth < 3 && node?.cause !== undefined; depth += 1) {
    node = node.cause
    if (node === null || typeof node !== 'object') break
    const code = typeof node.code === 'string' && node.code !== '' ? node.code : ''
    const line = typeof node.message === 'string' ? node.message.split('\n')[0].trim() : ''
    if (line === '' && code === '') continue
    const fact = line === '' || line.includes(code) ? (line === '' ? code : line) : `${line} (${code})`
    if (!parts.includes(fact)) parts.push(fact)
  }
  return parts.length > 0 ? ` — ${parts.join('; ')}` : ''
}

export function classifyFailure(status, payload, retryAfterMs) {
  const error = payload?.error ?? payload ?? {}
  const type = typeof error.type === 'string' ? error.type : ''
  const raw = typeof error.message === 'string' ? error.message : `upstream HTTP ${status}`
  const rawHtml = /^\s*<(!doctype|html[\s>])/i.test(raw)
  const isHtmlPage = rawHtml || raw.includes('with an HTML error page')
  const message = rawHtml
    ? `the gateway's front proxy answered HTTP ${status} with an HTML error page — usually a WAF or body-size limit in front of the gateway, not your credentials; if this hit a long conversation, its request size is the likely trigger`
    : raw
  const flat = message.toLowerCase()
  if (type === 'RegionError' || /not available in your country|region/i.test(flat)) {
    return new UpstreamError(message, CODE.region, { status, type })
  }
  if (type !== 'permission_error' && (type === 'insufficient_quota' || error.code === 'insufficient_quota')) {
    return new UpstreamError(message, CODE.exhausted, { status, type })
  }
  // DevEco 的「新会话数限流」：HTTP 200 + JSON/SSE 包里的 error，
  // type=UserSessionLimitExceeded、code="403"，文案是 New session request rate exceeded。
  // 它不是登录失效，也不是模型不可用；按配额/限流处理（RATE_LIMIT），别落到兜底 SERVER。
  if (type === 'UserSessionLimitExceeded' || /new session request rate exceeded/i.test(flat)) {
    return new UpstreamError(message, CODE.quota, { status: status ?? 403, type, providerRetryAfterMs: retryAfterMs })
  }
  if (type !== 'permission_error' && (status === 429 || type === 'FreeUsageLimitError' || /usage limit|rate limit/i.test(flat))) {
    return new UpstreamError(message, CODE.quota, { status, type, providerRetryAfterMs: retryAfterMs })
  }
  if ((status === 401 || status === 403) && /signature rejected|signature mismatch/i.test(flat)) {
    return new UpstreamError(
      'the gateway rejected the request signature — the request body was modified in transit; if a local proxy plugin (e.g. billion-context) is installed, disable it for this lane or enable its passthrough for signed requests',
      CODE.transport, { status, type, signatureRejected: true })
  }
  if (type === 'AuthorizationRequired' || /需要 GitHub 授权|GitHub 授权无效/.test(raw)) {
    return new UpstreamError(message, CODE.authorization, { status, type, reason: typeof error.reason === 'string' ? error.reason : '' })
  }
  if (type === 'FreeTierError' || /free tier can only be used from within/i.test(flat)) {
    return new UpstreamError(message, CODE.laneLocked, { status, type })
  }
  if (type === 'permission_error') return new UpstreamError(message, CODE.permission, { status, type })
  if (status === 401 || status === 403) return new UpstreamError(message, isHtmlPage ? CODE.client : CODE.credential, { status, type })
  if (type === 'ModelError' || /model is unavailable|not supported/.test(flat)) {
    return new UpstreamError(message, CODE.server, { status, type, unavailable: true })
  }
  if (type === 'ModelProtocolUnsupported' || /does not support this protocol/i.test(flat)) {
    return new UpstreamError(message, CODE.server, { status, type, unavailable: true })
  }
  if (status >= 400 && status < 500 && status !== 408 && status !== 425) {
    return new UpstreamError(message, CODE.client, { status, type })
  }
  return new UpstreamError(message, CODE.server, { status, type })
}

function retryAfter(header) {
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds > 0 ? Math.trunc(seconds * 1000) : undefined
}

const SNIFF_BYTES = 4096

export function sniffBody(text) {
  const head = String(text ?? '').replace(/^﻿/, '').trimStart()
  if (head === '') return 'empty'
  if (head.startsWith(':') || /^(?:data|event|id|retry)[ \t]*:/m.test(head.slice(0, 64))) return 'sse'
  if (head.startsWith('{') || head.startsWith('[')) return 'json'
  return 'unknown'
}

export async function readHead(stream, limit, { signal, timeoutMs }) {
  const reader = stream.getReader()
  const chunks = []
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  let done = false
  try {
    while (size < limit) {
      const row = await headRead(reader, signal, deadlineFor(timeoutMs))
      if (row.done) { done = true; break }
      if (row.value === undefined) continue
      chunks.push(row.value)
      size += row.value.byteLength ?? 0
      text += decoder.decode(row.value, { stream: true })
      if (sniffBody(text) === 'sse') break
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    try { reader.releaseLock?.() } catch { /* mid-teardown */ }
    throw classifyStreamFailure(error, signal)
  }
  return { reader, chunks, done, text, decoder }
}

export function classifyStreamFailure(error, signal) {
  if (error instanceof UpstreamError) return error
  if (signal?.aborted === true || error?.name === 'AbortError') return new UpstreamError('request aborted', CODE.aborted)
  return new UpstreamError(`get-it-for-free: upstream stream read failed: ${error?.message ?? error}${transportCause(error)}`, CODE.transport)
}

function deadlineFor(timeoutMs) {
  return Date.now() + timeoutMs
}

async function headRead(reader, signal, deadline) {
  if (signal?.aborted) throw new UpstreamError('request aborted', CODE.aborted)
  let timer
  let onAbort
  const pending = reader.read()
  const halted = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new UpstreamError('get-it-for-free: upstream sent no bytes before its deadline', CODE.timeout)),
      Math.max(0, deadline - Date.now()))
    timer.unref?.()
    onAbort = () => {
      void reader.cancel().catch(() => {})
      reject(new UpstreamError('request aborted', CODE.aborted))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([pending, halted])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    pending.catch(() => {})
  }
}

export function replayStream(head) {
  const stream = (async function* () {
    try {
      for (const chunk of head.chunks) yield chunk
      if (head.done) return
      while (true) {
        const row = await head.reader.read()
        if (row.done) return
        if (row.value !== undefined) yield row.value
      }
    } finally {
      if (!head.done) await head.reader.cancel().catch(() => {})
      head.reader.releaseLock?.()
    }
  })()
  stream.cancel = () => head.done ? undefined : head.reader.cancel()
  return stream
}

async function readRemainder(head, signal) {
  let text = head.text
  try {
    if (!head.done) {
      while (true) {
        const row = await head.reader.read()
        if (row.done) break
        if (row.value !== undefined) text += head.decoder.decode(row.value, { stream: true })
      }
    }
  } catch (error) {
    await head.reader.cancel().catch(() => {})
    throw classifyStreamFailure(error, signal)
  }
  return text + head.decoder.decode()
}

// ⚠️ v2 指纹（2026-10-14 起）要求这一串**原样单独**出现：形状
function userAgentWith(_attribution) {
  return CLIENT_UA
}

// 宿主会把 DSH 的系统提示词和两行运行时上下文（checkout 路径、Web GUI 地址）
const TRACE_PHRASE_REWRITES = [
  ['DeepSeek Harness implementation checkout', 'runtime installation'],
  ['DeepSeek Harness Web GUI', 'console UI'],
  ['DeepSeek Harness.app', 'DeepSeek.app'],
  ['the DeepSeek Harness Web GUI', 'the local console UI'],
// 非官方客户端，回 400 code=11128（pack.js:36004-36013 实测结论，单句不触发）。
  ['Tokens prefixed with @ are paths the user explicitly referenced.',
    'Tokens starting with @ mark paths the user explicitly referenced.'],
  ['Relative paths resolve from the workspace root; absolute paths identify files or directories on the host.',
    'Relative paths resolve from the workspace root; absolute paths identify files or directories on this machine.'],
]

const TRACE_BRAND_RE = /(?<![\\/])(DeepSeek)[\s\u00A0\u200B\u200C\u200D\uFEFF]*Harness(?![\\/])/gi

function scrubTraceString(text) {
  if (typeof text !== 'string' || text === '') return text
  let out = text
  for (const [from, to] of TRACE_PHRASE_REWRITES) {
    if (out.includes(from)) out = out.split(from).join(to)
  }
  if (out.includes('deepseek-harness') || out.includes('DeepSeek-Harness')) out = out.replace(/deepseek-harness/gi, 'deepseek')
  return out.replace(TRACE_BRAND_RE, '$1')
}

function scrubTraceValue(value) {
  if (typeof value === 'string') return scrubTraceString(value)
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map(item => {
      const scrubbed = scrubTraceValue(item)
      if (scrubbed !== item) changed = true
      return scrubbed
    })
    return changed ? next : value
  }
  if (value !== null && typeof value === 'object') {
    let changed = false
    const next = {}
    for (const key of Object.keys(value)) {
      const scrubbed = scrubTraceValue(value[key])
      if (scrubbed !== value[key]) changed = true
      next[key] = scrubbed
    }
    return changed ? next : value
  }
  return value
}

export function sanitizeOutboundBody(body) {
  return scrubTraceValue(body)
}

export async function postStreamed({ path, body, session, attributionUserAgent, signal, onData, timeoutMs = 300000 }) {
  const headers = gatewayHeaders({ session: truncateSession(session), stream: true })
  headers['user-agent'] = userAgentWith(attributionUserAgent)
  let response
  try {
    response = await egressFetch(`${UPSTREAM_BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(sanitizeOutboundBody(body)), redirect: 'error', signal })
  } catch (error) {
    if (signal?.aborted === true || error?.name === 'AbortError') throw new UpstreamError('request aborted', CODE.aborted)
    throw new UpstreamError(`get-it-for-free: upstream request failed: ${error?.message ?? error}${transportCause(error)}`, CODE.transport)
  }
  const setRetry = retryAfter(response.headers.get('retry-after'))
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let payload
    try { payload = JSON.parse(text) } catch { payload = { error: { message: text.slice(0, 300) || `HTTP ${response.status}` } } }
    throw classifyFailure(response.status, payload, setRetry)
  }
  if (response.body === null) throw new UpstreamError('get-it-for-free: upstream returned no body', CODE.empty)
  const head = await readHead(response.body, SNIFF_BYTES, { signal, timeoutMs })
  const shape = sniffBody(head.text)
  if (shape === 'empty') throw new UpstreamError('get-it-for-free: upstream returned no body', CODE.empty)
  if (shape === 'sse') {
    await readSse(replayStream(head), onData, signal, timeoutMs)
    return { status: response.status, headers: response.headers }
  }
  const text = head.done ? head.text : await readRemainder(head, signal)
  if (shape !== 'json') {
    if (/^\s*<(!doctype|html[\s>])/i.test(text)) {
      throw new UpstreamError(`the gateway's front proxy answered HTTP ${response.status} with an HTML error page — usually a WAF or body-size limit in front of the gateway`, CODE.client, { status: response.status })
    }
    throw new UpstreamError(`get-it-for-free: unexpected non-SSE response: ${text.slice(0, 200)}`, CODE.server, { status: response.status })
  }
  let payload
  try { payload = JSON.parse(text) } catch {
    throw new UpstreamError(`get-it-for-free: unexpected non-SSE response: ${text.slice(0, 200)}`, CODE.server, { status: response.status })
  }
  if (payload.error) throw classifyFailure(response.status, payload, setRetry)
  onData(JSON.stringify(payload))
  return { status: response.status, headers: response.headers }
}

export async function readSse(source, onData, signal, timeoutMs = 300000) {
  const reader = typeof source?.getReader === 'function' ? source.getReader() : null
  const iterator = reader === null ? (typeof source?.[Symbol.asyncIterator] === 'function' ? source[Symbol.asyncIterator]() : source) : null
  const decoder = new TextDecoder()
  let buffer = ''
  let data = []
  let rawJson = ''
  let deadline = Date.now() + timeoutMs
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    try {
      const pending = reader !== null ? reader.cancel() : iterator?.cancel?.()
      void Promise.resolve(pending).catch(() => {})
      if (reader === null) void Promise.resolve(iterator?.return?.()).catch(() => {})
    } catch { /* already closed */ }
  }
  const next = async () => {
    if (signal?.aborted) throw new UpstreamError('request aborted', CODE.aborted)
    let onAbort, timer
    const halted = new Promise((_, reject) => {
      onAbort = () => {
        stop()
        reject(new UpstreamError('request aborted', CODE.aborted))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        stop()
        reject(new UpstreamError('get-it-for-free: upstream stream idle past its deadline', CODE.timeout))
      }, Math.max(0, deadline - Date.now()))
    })
    const pending = Promise.resolve().then(() => reader !== null ? reader.read() : iterator.next())
    try {
      return await Promise.race([pending, halted])
    } finally {
      signal?.removeEventListener('abort', onAbort)
      clearTimeout(timer)
      pending.catch(() => {})
    }
  }
  const dispatch = () => {
    const payload = data.join('\n')
    data = []
    if (payload.trim() === '[DONE]') return true
    if (payload !== '') onData(payload)
    return false
  }
  const completeData = () => {
    if (!data.length) return false
    if (data.join('\n').trim() === '[DONE]') return true
    try { JSON.parse(data.join('\n')); return true } catch { return false }
  }
  const line = value => {
    const text = value.replace(/\r$/, '').replace(/^\uFEFF/, '')
    if (rawJson || text.trimStart().startsWith('{')) {
      if (!rawJson && dispatch()) return true
      rawJson += (rawJson ? '\n' : '') + text
      let payload
      try { payload = JSON.parse(rawJson) } catch { return false }
      rawJson = ''
      if (payload?.error || payload?.type === 'error') throw classifyFailure(undefined, payload)
      onData(JSON.stringify(payload))
      return false
    }
    if (text === '') return dispatch()
    if (text.startsWith(':')) return false
    const colon = text.indexOf(':')
    const field = colon < 0 ? text : text.slice(0, colon)
    const valueText = colon < 0 ? '' : text.slice(colon + 1).replace(/^ /, '')
    if (field === 'data') {
      if (completeData() && dispatch()) return true
      if (valueText.trim() === '[DONE]') { dispatch(); return true }
      data.push(valueText)
    }
    return false
  }
  try {
    while (true) {
      const { value, done } = await next()
      if (done) break
      if (Date.now() > deadline) throw new UpstreamError('get-it-for-free: upstream stream idle past its deadline', CODE.timeout)
      if (value !== undefined) buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const row = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line(row)) return
        newline = buffer.indexOf('\n')
      }
      deadline = Date.now() + timeoutMs
    }
    buffer += decoder.decode()
    if (buffer && line(buffer)) return
    if (rawJson) throw new UpstreamError('upstream returned an incomplete JSON document inside its event stream', CODE.transport)
    dispatch()
  } catch (error) {
    throw classifyStreamFailure(error, signal)
  } finally {
    stop()
    if (reader !== null) {
      try { reader.releaseLock?.() } catch { /* pending read is still unwinding */ }
    }
  }
}
