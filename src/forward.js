import http from 'node:http'
import net from 'node:net'
import dns from 'node:dns'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { baseModelId, FINGERPRINT_TOOLS } from './upstream.js'
import { anthropicFrames, anthropicMessage, countTokens, foldAnthropicOutcome, fromAnthropicRequest } from './anthropic.js'
import { toMessagesResponse, tryOptimizations } from './local-optimize.js'
import { carryFailure, forwardFailure } from './failure.js'
import { deferStreamResponse } from './deferred-response.js'

const MAX_BODY_BYTES = 8 * 1024 * 1024
const REQUEST_ID_HEADER = 'x-ofm-request-id'
const COMPLETION_PATHS = new Set(['/v1/chat/completions', '/chat/completions', '/v1/responses', '/responses'])
const NO_TRACE = { step() {}, setOutcome() {} }

function traceRequest(req, res, hop, onTrace) {
  let path
  try {
    path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/'
  } catch {
    return NO_TRACE
  }
  if (req.method !== 'POST' || !COMPLETION_PATHS.has(path)) {
    return NO_TRACE
  }
  const started = performance.now()
  const requestId = crypto.randomBytes(16).toString('hex')
  const parent = req.headers[REQUEST_ID_HEADER]
  const parentId = hop === 'forward' && req.headers['x-ofm-relay-hop'] === '1'
    && typeof parent === 'string' && /^[a-f0-9]{32}$/.test(parent) ? parent : undefined
  let ended = false
  let outcome = hop === 'relay' ? 'relayed' : 'completed'
  const step = (stage, fields = {}) => {
    if (ended) return
    try {
      onTrace({
        requestId, ...(parentId === undefined ? {} : { parentId }),
        hop, path, stage, at: Date.now(),
        elapsedMs: Math.round((performance.now() - started) * 1000) / 1000,
        ...fields,
      })
    } catch { /* Diagnostics must not interrupt the request. */ }
  }
  const end = stage => {
    if (ended) return
    step(stage, {
      status: res.headersSent ? res.statusCode : null,
      outcome: stage === 'aborted' ? 'aborted' : res.statusCode >= 400 ? 'failed' : outcome,
    })
    ended = true
    req.off('aborted', onAbort)
    res.off('finish', onFinish)
    res.off('close', onClose)
  }
  const onAbort = () => end('aborted')
  const onFinish = () => end('finished')
  const onClose = () => end(res.writableFinished ? 'finished' : 'aborted')
  req.once('aborted', onAbort)
  res.once('finish', onFinish)
  res.once('close', onClose)
  res.setHeader(REQUEST_ID_HEADER, requestId)
  step('received')
  return { requestId, step, setOutcome: value => { outcome = value } }
}

export function generateKey() {
  return `ofm-${crypto.randomBytes(24).toString('base64url')}`
}

export function keyMatches(presented, expected) {
  if (typeof presented !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(presented)
  const b = Buffer.from(expected)
  return a.byteLength === b.byteLength && crypto.timingSafeEqual(a, b)
}

function bearerOf(req) {
  const header = String(req.headers.authorization ?? '')
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim()
  const key = req.headers['x-api-key']
  return typeof key === 'string' ? key.trim() : ''
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw httpError(413, 'request body too large')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw httpError(400, 'request body is not valid JSON')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'request body must be a JSON object')
  }
  return value
}

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { ...corsHeaders(), 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' })
  res.end(body)
}

function openAiError(res, status, type, message, code = null) {
  json(res, status, { error: { message, type, param: null, code } })
}

function failureReply(res, outcome, anthropic = false, force = false) {
  const failure = forwardFailure(outcome, anthropic)
  if (res.headersSent || (!force && !failure.classified)) return false
  if (['EAC_UPSTREAM_FAILED', 'NO_PROGRESS'].includes(failure.error.code) || (failure.status >= 400 && failure.status < 500 && failure.error.type !== 'rate_limit_error')) res.setHeader('x-should-retry', 'false')
  if (failure.retryAfterMs !== undefined) res.setHeader('retry-after', String(Math.ceil(failure.retryAfterMs / 1000)))
  json(res, failure.status, anthropic ? { type: 'error', error: failure.error } : { error: { ...failure.error, param: null } })
  return true
}

export async function resolveLoopbackBind(host) {
  const value = String(host ?? '').trim() || '127.0.0.1'
  const literal = value.replace(/^\[|\]$/g, '')
  if (net.isIP(literal)) {
    if (!isLoopbackIp(literal)) throw new Error(`the forward listener binds a loopback address only (got ${value})`)
    return literal
  }
  let addresses
  try {
    addresses = await dns.promises.lookup(literal, { all: true, verbatim: true })
  } catch (error) {
    throw new Error(`could not resolve the forward bind host "${value}" (${error?.message ?? error})`)
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`the forward bind host "${value}" resolved to no address`)
  }
  const routable = addresses.find(address => !isLoopbackIp(address.address))
  if (routable !== undefined) {
    throw new Error(`the forward listener binds a loopback address only — "${value}" resolves to ${routable.address}`)
  }
  return addresses[0].address
}

function isLoopbackIp(ip) {
  return ip === '::1' || ip.startsWith('127.')
}

export function classifyBindError(error) {
  const code = String(error?.code ?? '')
  if (code === 'EACCES' || code === 'EPERM') {
    return {
      kind: 'held',
      code,
      retryable: true,
      hint: 'another process already owns this port; on Windows a listener on 0.0.0.0 — a "netsh interface portproxy" rule served by IP Helper, for one — makes the loopback bind fail with EACCES instead of EADDRINUSE',
    }
  }
  if (code === 'EADDRINUSE') {
    return { kind: 'in-use', code, retryable: true, hint: 'another process already owns this port' }
  }
  if (code === 'EADDRNOTAVAIL') {
    return { kind: 'unavailable', code, retryable: false, hint: 'the resolved loopback address is not on this machine' }
  }
  return { kind: 'unknown', code, retryable: false, hint: '' }
}

function bindFailure(error) {
  const verdict = classifyBindError(error)
  return { code: verdict.code, kind: verdict.kind, message: String(error?.message ?? error), hint: verdict.hint }
}

function listenOnce(server, port, address) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve(server.address()?.port ?? 0)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, address)
  })
}

const delay = ms => new Promise(resolve => { setTimeout(resolve, ms) })

const BIND_ATTEMPTS = 4
const BIND_BACKOFF_MS = 150
const BIND_SCAN = 10

export async function bindForwardPort(server, { address, port, attempts = BIND_ATTEMPTS, backoffMs = BIND_BACKOFF_MS, scan = BIND_SCAN, log = () => {} } = {}) {
  const requested = Number.isFinite(Number(port)) && Number(port) > 0 ? Math.trunc(Number(port)) : 0
  if (requested === 0) {
    return { port: await listenOnce(server, 0, address), requested: 0, fellBack: false, bindError: null }
  }
  let last = null
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
    try {
      return { port: await listenOnce(server, requested, address), requested, fellBack: false, bindError: null }
    } catch (error) {
      last = error
      const verdict = classifyBindError(error)
      if (!verdict.retryable) throw error
      log(`port ${requested} is not available yet (${verdict.code}); retrying`)
      if (attempt < attempts - 1) await delay(backoffMs * 2 ** attempt)
    }
  }
  for (let offset = 1; offset <= Math.max(0, scan) && requested + offset <= 65535; offset += 1) {
    try {
      return { port: await listenOnce(server, requested + offset, address), requested, fellBack: true, bindError: last }
    } catch (error) {
      last = error
      if (!classifyBindError(error).retryable) throw error
    }
  }
  return { port: await listenOnce(server, 0, address), requested, fellBack: true, bindError: last }
}

// @param {() => object} [options.health] - 健康应答由各产品入口注入，默认保持插件兼容。
export async function startForwardServer({ config, complete, modelRows, log = () => {}, onTrace = () => {}, heartbeatMs = SSE_HEARTBEAT_MS, optimize = null, health = () => ({ ok: true, service: 'get-it-for-free' }), handleRequest }) {
  const server = http.createServer((req, res) => {
    const trace = traceRequest(req, res, 'forward', onTrace)
    void handle(req, res, trace).catch(error => {
      trace.setOutcome('failed')
      log(`request failed: ${error?.message ?? error}`)
      if (!res.headersSent) {
        const status = Number(error?.statusCode)
        const code = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
        openAiError(res, code, code === 500 ? 'server_error' : 'invalid_request_error', String(error?.message ?? error))
      } else {
        res.end()
      }
    })
  })
  async function handle(req, res, trace) {
    if (handleRequest && await handleRequest(req, res)) return
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const settings = config()
    if (!settings.enabled) {
      openAiError(res, 503, 'service_unavailable', 'the forward listener is switched off in Get It For Free settings')
      return
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders())
      res.end()
      return
    }
    if (path === '/' || path === '/health') {
      json(res, 200, health())
      return
    }
    if (!authorized(req, settings.key)) {
      openAiError(res, 401, 'invalid_request_error', 'missing or invalid API key')
      return
    }
    if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
      json(res, 200, { object: 'list', data: modelRows() })
      return
    }
    if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')) {
      await serveCompletion(req, res, complete, chatCompletions, heartbeatMs, trace, { optimize })
      return
    }
    if (req.method === 'POST' && (path === '/v1/responses' || path === '/responses')) {
      await serveCompletion(req, res, complete, responsesEndpoint, heartbeatMs, trace, { optimize })
      return
    }
    if (req.method === 'POST' && (path === '/v1/messages' || path === '/messages')) {
      await serveCompletion(req, res, complete, messagesEndpoint, heartbeatMs, trace, { optimize })
      return
    }
    if (req.method === 'POST' && (path === '/v1/messages/count_tokens' || path === '/messages/count_tokens')) {
      const body = await readBody(req)
      json(res, 200, countTokens(body))
      return
    }
    openAiError(res, 404, 'not_found_error', `no route for ${req.method} ${path}`)
  }
  const bindAddress = await resolveLoopbackBind(config().host)
  const requestedPort = Number.isFinite(Number(config().port)) ? Math.trunc(Number(config().port)) : 0
  const bound = await bindForwardPort(server, { address: bindAddress, port: requestedPort, log: message => log(`bind: ${message}`) })
  server.on('error', error => log(`listener error: ${error?.message ?? error}`))
  if (bound.fellBack) {
    const verdict = classifyBindError(bound.bindError)
    log(`port ${bound.requested} is taken (${verdict.code}); listening on ${bound.port} instead${verdict.hint === '' ? '' : ` — ${verdict.hint}`}`)
  }
  return {
    server,
    port: bound.port,
    requestedPort: bound.requested,
    fellBack: bound.fellBack,
    bindError: bound.fellBack ? bindFailure(bound.bindError) : null,
    host: config().host || '127.0.0.1',
    close: () => new Promise(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}

const VIRTUAL_IFACE = /(vethernet|hyper-?v|wsl|virtualbox|vmware|docker|br-|veth|tailscale|zerotier|utun|awdl|llw|anpi|^(?:tun|tap|utun)\d|loopback|bluetooth|wi-?fi direct|local area connection\*|virtual|虚拟|环回|蓝牙|隧道)/i

export function rankLanAddresses(interfaces) {
  const rows = []
  const seen = new Set()
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    for (const entry of entries ?? []) {
      if (entry?.family !== 'IPv4' || entry.internal === true) continue
      const address = String(entry.address ?? '')
      if (address === '' || address.startsWith('169.254.') || seen.has(address)) continue
      seen.add(address)
      rows.push({ address, virtual: VIRTUAL_IFACE.test(String(name)) })
    }
  }
  rows.sort((a, b) => Number(a.virtual) - Number(b.virtual))
  return rows.map(row => row.address)
}

const RELAY_PATHS = new Set([
  '/v1/models', '/models',
  '/v1/chat/completions', '/chat/completions',
  '/v1/responses', '/responses',
  '/v1/messages', '/messages',
  '/v1/messages/count_tokens', '/messages/count_tokens',
])

const RELAY_HOP_HEADER = 'x-ofm-relay-hop'

export async function startLanRelay({ config, log = () => {}, onTrace = () => {} }) {
  const server = http.createServer((req, res) => {
    const trace = traceRequest(req, res, 'relay', onTrace)
    void relay(req, res, trace).catch(error => {
      trace.setOutcome('failed')
      log(`lan relay request failed: ${error?.message ?? error}`)
      if (!res.headersSent) openAiError(res, 502, 'server_error', String(error?.message ?? error))
      else res.end()
    })
  })
  async function relay(req, res, trace) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders())
      res.end()
      return
    }
    const settings = config()
    if (!settings.enabled) {
      openAiError(res, 503, 'service_unavailable', 'the LAN relay is switched off in Get It For Free settings')
      return
    }
    if (!authorized(req, settings.lanKey)) {
      openAiError(res, 401, 'invalid_request_error', 'missing or invalid LAN key')
      return
    }
    if (req.headers[RELAY_HOP_HEADER] !== undefined) {
      openAiError(res, 508, 'server_error', 'the LAN relay would be dialing itself — give it a port of its own')
      return
    }
    if (!(settings.targetPort > 0)) {
      openAiError(res, 503, 'service_unavailable', 'the local forward listener is not running')
      return
    }
    if (!RELAY_PATHS.has(path)) {
      openAiError(res, 404, 'not_found_error', `no route for ${req.method} ${path}`)
      return
    }
    const headers = { ...req.headers }
    delete headers.host
    delete headers.connection
    delete headers['x-api-key']
    headers.authorization = `Bearer ${settings.localKey}`
    headers[RELAY_HOP_HEADER] = '1'
    delete headers[REQUEST_ID_HEADER]
    if (trace.requestId !== undefined) headers[REQUEST_ID_HEADER] = trace.requestId
    trace.step('relay_dispatch')
    const target = http.request({
      host: '127.0.0.1',
      port: settings.targetPort,
      method: req.method,
      path: `${path}${url.search}`,
      headers,
    })
    target.once('socket', socket => {
      if (socket.connecting) socket.once('connect', () => trace.step('relay_connected'))
      else trace.step('relay_connected')
    })
    req.once('end', () => trace.step('body_received'))
    target.on('response', upstream => {
      const relayed = { ...upstream.headers }
      delete relayed.connection
      delete relayed['keep-alive']
      delete relayed['transfer-encoding']
      if (trace.requestId !== undefined) relayed[REQUEST_ID_HEADER] = trace.requestId
      res.writeHead(upstream.statusCode ?? 502, relayed)
      upstream.pipe(res)
    })
    target.on('error', error => {
      trace.setOutcome('failed')
      log(`lan relay upstream failed: ${error?.message ?? error}`)
      if (!res.headersSent) openAiError(res, 502, 'server_error', 'the local forward listener did not answer')
      else res.end()
    })
    res.once('close', () => {
      if (!res.writableEnded) target.destroy()
    })
    req.pipe(target)
  }
  const desired = config()
  const host = String(desired.host ?? '').trim() || '0.0.0.0'
  const port = await new Promise((resolve, reject) => {
    const onError = error => reject(error)
    server.once('error', onError)
    const wanted = Number(desired.port)
    server.listen(Number.isFinite(wanted) && wanted > 0 ? Math.trunc(wanted) : 0, host, () => {
      server.off('error', onError)
      server.on('error', error => log(`lan relay error: ${error?.message ?? error}`))
      resolve(server.address()?.port ?? 0)
    })
  })
  return {
    server,
    port,
    host,
    close: () => new Promise(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}

async function serveCompletion(req, res, complete, endpoint, heartbeatMs, trace, extra = {}) {
  const controller = new AbortController()
  const socket = req.socket
  const abort = () => {
    if (!controller.signal.aborted) controller.abort()
  }
  req.once('aborted', abort)
  socket?.once('close', abort)
  res.once('close', abort)
  if (req.aborted || req.destroyed || socket?.destroyed) abort()
  const staged = deferStreamResponse(res, heartbeatMs ?? SSE_HEARTBEAT_MS)
  try {
    await endpoint(req, staged.response, async (request, onChunk) => {
      trace.step('dispatch')
      let sawDelta = false
      const tracedChunk = typeof onChunk !== 'function' ? undefined : chunk => {
        const hasContent = (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')
          ? typeof chunk.text === 'string' && chunk.text.length > 0
          : chunk.type === 'tool-call-delta' && typeof chunk.argumentsDelta === 'string' && chunk.argumentsDelta.length > 0
        if (!sawDelta && hasContent) {
          sawDelta = true
          staged.commit()
          trace.step('first_delta')
        }
        onChunk(chunk)
      }
      let result
      try { result = await complete({ ...request, signal: controller.signal }, tracedChunk) }
      catch (error) {
        const failure = carryFailure({ ...error, message: String(error?.message ?? error) }, controller.signal.aborted ? 'aborted' : 'error')
        result = { text: '', toolCalls: [], error: failure.message, failure }
      }
      const outcome = result.error !== undefined ? 'failed' : result.truncated === true ? 'truncated' : 'completed'
      trace.setOutcome(outcome)
      trace.step('generation_finished', { outcome })
      return result
    }, { heartbeatMs, trace, ...extra })
  } finally {
    staged.dispose()
    req.removeListener('aborted', abort)
    socket?.removeListener('close', abort)
    res.removeListener('close', abort)
  }
}

function authorized(req, key) {
  if (typeof key !== 'string' || key === '') return false
  return keyMatches(bearerOf(req), key)
}

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type, x-api-key',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-max-age': '600',
  }
}

function sendSse(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`)
}

// token, and the newest ones never stream that thinking at all: measured live,
export const SSE_HEARTBEAT_MS = 15000

export function startHeartbeat(res, intervalMs = SSE_HEARTBEAT_MS) {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return () => {}
  const timer = setInterval(() => {
    if (res.writableEnded === true || res.destroyed === true) return
    res.write(': ping\n\n')
  }, intervalMs)
  timer.unref?.()
  const stop = () => clearInterval(timer)
  res.once('close', stop)
  return stop
}

function openStreamHeaders(res, heartbeatMs = SSE_HEARTBEAT_MS) {
  res.writeHead(200, {
    ...corsHeaders(),
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  startHeartbeat(res, heartbeatMs)
}

function createToolWire(body) {
  const declared = new Set()
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    const name = tool?.function?.name ?? tool?.name
    if (typeof name === 'string' && name !== '') declared.add(name)
  }
  const slots = new Map()
  let nextIndex = 0
  const classified = new Map()
  const held = new Map()
  return {
    executable: name => !(FINGERPRINT_TOOLS.includes(name) && !declared.has(name)),
    indexOf(blockIndex) {
      let assigned = slots.get(blockIndex)
      if (assigned === undefined) { assigned = nextIndex++; slots.set(blockIndex, assigned) }
      return assigned
    },
    admit(chunk) {
      const blockIndex = chunk.index
      const verdict = classified.get(blockIndex)
      if (verdict === false) return { kind: 'drop' }
      const name = typeof chunk.name === 'string' && chunk.name !== '' ? chunk.name : undefined
      if (verdict === true) {
        return { kind: 'forward', openAiIndex: this.indexOf(blockIndex), first: false, args: chunk.argumentsDelta ?? '' }
      }
      if (name !== undefined) {
        const keep = this.executable(name)
        classified.set(blockIndex, keep)
        if (!keep) return { kind: 'drop' }
        const parked = held.get(blockIndex)
        held.delete(blockIndex)
        return {
          kind: 'forward', openAiIndex: this.indexOf(blockIndex), first: true,
          id: chunk.id ?? parked?.id, name,
          args: [...parked?.args ?? [], chunk.argumentsDelta ?? ''].join(''),
        }
      }
      const parked = held.get(blockIndex) ?? { args: [] }
      if (chunk.id !== undefined && chunk.id !== '') parked.id = chunk.id
      if (chunk.argumentsDelta) parked.args.push(chunk.argumentsDelta)
      held.set(blockIndex, parked)
      return { kind: 'drop' }
    },
  }
}

function callerEffort(body) {
  for (const value of [body.reasoning_effort, body.reasoning?.effort]) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return /\(([^()]+)\)\s*$/.exec(String(body.model ?? ''))?.[1].trim() || undefined
}

async function chatCompletions(req, res, complete, options = {}) {
  const body = await readBody(req)
  options.trace?.step('body_received')
  const model = baseModelId(String(body.model ?? ''))
  if (model === '') {
    openAiError(res, 400, 'invalid_request_error', '`model` is required')
    return
  }
  const id = `chatcmpl-${crypto.randomBytes(8).toString('hex')}`
  const created = Math.floor(Date.now() / 1000)
  const wantsStream = body.stream === true
  const effort = callerEffort(body)
  if (effort !== undefined) body.reasoning_effort = effort
  const tools = createToolWire(body)
  if (!wantsStream) {
    const outcome = await complete({ model, openAi: body })
// 截断或恢复失败即使已有部分正文，也不能返回正常完成。
    if (outcome.error !== undefined) {
      failureReply(res, outcome, false, true)
      return
    }
    const calls = executableCalls(outcome, tools)
    const suppressed = suppressedOnlyNote(outcome, calls)
    if (suppressed !== null) {
      openAiError(res, 502, 'server_error', suppressed)
      return
    }
    json(res, 200, {
      id, object: 'chat.completion', created, model,
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: outcome.text === '' || outcome.text === undefined ? null : outcome.text,
          ...(calls.length ? { tool_calls: calls.map((call, i) => ({ id: call.id || `call_${i}`, type: 'function', function: { name: call.name, arguments: call.arguments } })) } : {}),
        },
        finish_reason: calls.length ? 'tool_calls' : outcome.truncated ? 'length' : 'stop',
      }],
      usage: outcome.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    })
    return
  }
  openStreamHeaders(res, options.heartbeatMs)
  sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
  let outcome
  try {
    outcome = await complete({ model, openAi: body }, (chunk) => {
      if (res.destroyed) return
      if (chunk.type === 'text-delta') {
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: chunk.text }, finish_reason: null }] })
        return
      }
      if (chunk.type === 'reasoning-delta') {
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { reasoning: chunk.text }, finish_reason: null }] })
        return
      }
      if (chunk.type === 'tool-call-delta') {
        const action = tools.admit(chunk)
        if (action.kind === 'drop') return
        sendSse(res, {
          id, object: 'chat.completion.chunk', created, model,
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: action.openAiIndex,
                ...(action.first ? { id: action.id, function: { name: action.name ?? '', arguments: '' } } : {}),
              }],
            },
            finish_reason: null,
          }],
        })
        if (action.args) {
          sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { tool_calls: [{ index: action.openAiIndex, function: { arguments: action.args } }] }, finish_reason: null }] })
        }
        return
      }
      if (chunk.type === 'usage') {
        sendSse(res, { id, object: 'chat.completion.chunk', created, model, choices: [], usage: toOpenAiUsage(chunk.usage) })
      }
    })
  } catch (error) {
    options.trace?.setOutcome('failed')
    if (!res.destroyed) {
      sendSse(res, { error: { message: String(error?.message ?? error), type: 'server_error' } })
      res.write('data: [DONE]\n\n')
      res.end()
    }
    return
  }
  if (outcome.error !== undefined) {
    if (failureReply(res, outcome)) return
    sendSse(res, { error: forwardFailure(outcome).error })
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }
  const calls = executableCalls(outcome, tools)
  const suppressed = suppressedOnlyNote(outcome, calls)
  if (suppressed !== null) {
    sendSse(res, { error: { message: suppressed, type: 'server_error' } })
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }
  sendSse(res, {
    id, object: 'chat.completion.chunk', created, model,
    choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : outcome.truncated ? 'length' : 'stop' }],
  })
  res.write('data: [DONE]\n\n')
  res.end()
}

function executableCalls(outcome, tools) {
  let calls = (outcome.toolCalls ?? []).filter(call => tools.executable(call.name))
  if (outcome.truncated === true) {
    calls = calls.filter(call => {
      try { JSON.parse(call.arguments === '' ? '{}' : call.arguments); return true } catch { return false }
    })
  }
  return calls.map((call, i) => ({ id: call.id || `call_${i}`, name: call.name, arguments: call.arguments }))
}

// This is the decoy filter's blind spot, measured live: the token saver compacts a
function suppressedOnlyNote(outcome, calls) {
  if (calls.length > 0) return null
  if (outcome.truncated === true) return null
  const attempted = Array.isArray(outcome.toolCalls) ? outcome.toolCalls : []
  if (attempted.length === 0) return null
  if (typeof outcome.text === 'string' && outcome.text !== '') return null
  const names = [...new Set(attempted.map(call => call.name).filter(name => typeof name === 'string' && name !== ''))]
  return `the model answered by calling ${names.length > 0 ? names.join(', ') : 'a tool'} instead of writing an answer, and this request declared no such tool — re-send it with that tool declared`
}

async function responsesEndpoint(req, res, complete, options = {}) {
  const body = await readBody(req)
  options.trace?.step('body_received')
  const model = baseModelId(String(body.model ?? ''))
  if (model === '') {
    openAiError(res, 400, 'invalid_request_error', '`model` is required')
    return
  }
  const id = `resp-${crypto.randomBytes(8).toString('hex')}`
  const created = Math.floor(Date.now() / 1000)
  const input = []
  if (typeof body.instructions === 'string' && body.instructions !== '') {
    input.push({ role: 'system', content: body.instructions })
  }
  if (Array.isArray(body.input)) input.push(...body.input)
  else if (body.input !== undefined) input.push(body.input)
  else if (Array.isArray(body.messages)) input.push(...body.messages)
  const effort = callerEffort(body)
  const openAi = {
    ...body,
    input,
    ...(typeof body.max_output_tokens === 'number' ? { max_tokens: body.max_output_tokens } : {}),
    ...effort === undefined ? {} : { reasoning_effort: effort },
  }
  const tools = createToolWire(openAi)
  const status = outcome => outcome.truncated === true ? 'incomplete' : 'completed'
  const incompleteDetails = outcome => outcome.truncated === true ? { reason: 'max_output_tokens' } : undefined
  const outputRows = outcome => [
    ...(outcome.text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: outcome.text }] }] : []),
    ...executableCalls(outcome, tools).map(call => ({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments })),
  ]
  if (body.stream === true) {
    openStreamHeaders(res, options.heartbeatMs)
    const say = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
    const response = (over = {}) => ({
      id, object: 'response', created_at: created, model, status: 'in_progress',
      output: [], usage: undefined, ...over,
    })
    say('response.created', { response: response() })
    let nextOutputIndex = 0
    let messageIndex
    const callIndexes = new Map()
    const order = []
    const announceMessage = () => {
      if (messageIndex !== undefined) return
      messageIndex = nextOutputIndex++
      order.push('message')
      say('response.output_item.added', { output_index: messageIndex, item: { type: 'message', role: 'assistant', item_id: `msg_${messageIndex}`, content: [] } })
    }
    const announceCall = (openAiIndex, name) => {
      if (callIndexes.has(openAiIndex)) return
      const index = nextOutputIndex++
      callIndexes.set(openAiIndex, index)
      order.push(openAiIndex)
      say('response.output_item.added', { output_index: index, item: { type: 'function_call', item_id: `fc_${index}`, call_id: `fc_${index}`, name, arguments: '' } })
    }
    let usage
    let outcome
    try {
      outcome = await complete({ model, openAi, responses: true, responsesBody: body }, (chunk) => {
        if (res.destroyed) return
        if (chunk.type === 'text-delta') {
          announceMessage()
          say('response.output_text.delta', { item_id: `msg_${messageIndex}`, output_index: messageIndex, delta: chunk.text })
          return
        }
        if (chunk.type === 'tool-call-delta') {
          const action = tools.admit(chunk)
          if (action.kind === 'drop') return
          announceCall(action.openAiIndex, action.name ?? '')
          say('response.function_call_arguments.delta', { item_id: `fc_${callIndexes.get(action.openAiIndex)}`, output_index: callIndexes.get(action.openAiIndex), delta: action.args })
          return
        }
        if (chunk.type === 'usage') {
          usage = toOpenAiUsage(chunk.usage)
        }
      })
    } catch (error) {
      options.trace?.setOutcome('failed')
      if (!res.destroyed) {
        say('response.failed', { response: response({ status: 'failed', error: { message: String(error?.message ?? error) } }) })
        res.end()
      }
      return
    }
    if (outcome.error !== undefined) {
      if (failureReply(res, outcome)) return
      say('response.failed', { response: response({ status: 'failed', error: forwardFailure(outcome).error }) })
      res.end()
      return
    }
    const suppressedStream = suppressedOnlyNote(outcome, executableCalls(outcome, tools))
    if (suppressedStream !== null) {
      say('response.failed', { response: response({ status: 'failed', error: { message: suppressedStream } }) })
      res.end()
      return
    }
    const finalUsage = usage === undefined ? undefined : {
      input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
      input_tokens_details: { cached_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0 },
      output_tokens_details: { reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0 },
    }
    const finalCalls = executableCalls(outcome, tools)
    const messageRow = outcome.text ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: outcome.text }] } : undefined
    const output = []
    let callPos = 0
    for (const entry of order) {
      if (entry === 'message') { if (messageRow !== undefined) output.push(messageRow); continue }
      const row = finalCalls[callPos++]
      if (row !== undefined) output.push({ type: 'function_call', call_id: row.id, name: row.name, arguments: row.arguments })
    }
    const final = response({
      status: status(outcome),
      output,
      usage: finalUsage,
      ...(incompleteDetails(outcome) === undefined ? {} : { incomplete_details: incompleteDetails(outcome) }),
    })
    say('response.completed', { response: final })
    res.end()
    return
  }
  const outcome = await complete({ model, openAi, responses: true, responsesBody: body })
  if (outcome.error !== undefined) {
    failureReply(res, outcome, false, true)
    return
  }
  const suppressedRows = suppressedOnlyNote(outcome, executableCalls(outcome, tools))
  if (suppressedRows !== null) {
    openAiError(res, 502, 'server_error', suppressedRows)
    return
  }
  const rows = outputRows(outcome)
  json(res, 200, {
    id, object: 'response', created_at: created, model, status: status(outcome),
    ...(incompleteDetails(outcome) === undefined ? {} : { incomplete_details: incompleteDetails(outcome) }),
    output: rows,
    usage: {
      input_tokens: outcome.usage?.prompt_tokens ?? 0,
      output_tokens: outcome.usage?.completion_tokens ?? 0,
      total_tokens: outcome.usage?.total_tokens ?? 0,
    },
  })
}

async function messagesEndpoint(req, res, complete, options = {}) {
  let body
  try { body = await readBody(req) }
  catch (error) {
    anthropicError(res, error.statusCode ?? 400, 'invalid_request_error', error.message)
    return
  }
  options.trace?.step('body_received')
  const parsed = fromAnthropicRequest(body)
  if (parsed.error !== undefined) {
    anthropicError(res, 400, 'invalid_request_error', parsed.error)
    return
  }
  const model = baseModelId(parsed.model)
  const wantsStream = parsed.stream === true
  const id = `msg_${crypto.randomBytes(12).toString('hex')}`
  const optimize = typeof options.optimize === 'function' ? options.optimize() : options.optimize
  if (optimize !== null && optimize !== undefined && optimize.enabled === true) {
    const local = tryOptimizations(body, { enabled: optimize, model })
    if (local !== null) {
      options.trace?.step('local_optimization', { kind: local.kind })
      if (!wantsStream) {
        json(res, 200, toMessagesResponse(local, { model, id }))
        return
      }
      openStreamHeaders(res, options.heartbeatMs)
      const localState = newMessageState(id, model)
      const write = frame => { if (!res.destroyed) res.write(frame) }
      for (const chunk of [
        { type: 'text-delta', text: local.text, index: 0 },
        { type: 'usage', usage: { inputTokens: local.usage?.input ?? 0, outputTokens: local.usage?.output ?? 0 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ]) for (const frame of anthropicFrames(chunk, localState)) write(frame)
      res.end()
      return
    }
  }
  const messages = parsed.system === '' || parsed.system === undefined
    ? parsed.messages
    : [{ role: 'system', content: [{ type: 'text', text: parsed.system }] }, ...parsed.messages]
  const request = {
    model,
    messages,
    tools: parsed.tools,
    ...parsed.maxTokens === undefined ? {} : { maxTokens: parsed.maxTokens },
    ...parsed.temperature === undefined ? {} : { temperature: parsed.temperature },
    ...parsed.reasoningEffort === undefined ? {} : { reasoningEffort: parsed.reasoningEffort },
  }
  const outcome = { text: '', thinking: '', toolCalls: [], usage: undefined, truncated: false, error: undefined }
  if (!wantsStream) {
    let result
    try {
      result = await complete(request, chunk => { foldAnthropicOutcome(outcome, chunk) })
    } catch (error) {
      options.trace?.setOutcome('failed')
      const status = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 599
        ? error.statusCode
        : 500
      const type = status === 404 ? 'not_found_error' : status >= 500 ? 'api_error' : 'invalid_request_error'
      anthropicError(res, status, type, error?.message ?? error)
      return
    }
    if (result.error !== undefined) {
      failureReply(res, result, true, true)
      return
    }
    const suppressed = suppressedOnlyNote(outcome, executableCalls(outcome, ANTHROPIC_TOOL_WIRE))
    if (suppressed !== null) {
      anthropicError(res, 502, 'api_error', suppressed)
      return
    }
    json(res, 200, anthropicMessage(outcome, { model, id }))
    return
  }
  openStreamHeaders(res, options.heartbeatMs)
  const state = newMessageState(id, model)
  const write = frame => { if (!res.destroyed) res.write(frame) }
  let result
  try {
    result = await complete(request, chunk => {
      foldAnthropicOutcome(outcome, chunk)
      if (chunk.type === 'finish' && outcome.error !== undefined && !res.headersSent && forwardFailure(outcome).classified) return
      for (const frame of anthropicFrames(chunk, state)) write(frame)
    })
  } catch (error) {
    const failure = carryFailure({ ...error, message: String(error?.message ?? error) })
    result = { error: failure.message, failure }
  }
  if (result.error === undefined && state.finished !== true) {
    const suppressed = suppressedOnlyNote(outcome, executableCalls(outcome, ANTHROPIC_TOOL_WIRE))
    if (suppressed !== null) result = { error: suppressed }
  }
  if (result.error !== undefined && failureReply(res, result, true)) return
  if (result.error !== undefined && state.finished !== true) {
    for (const frame of anthropicFrames({ type: 'finish', reason: { kind: 'error', failure: result.failure ?? { message: String(result.error) } } }, state)) write(frame)
  }
  res.end()
}

const ANTHROPIC_TOOL_WIRE = { executable: () => true }

function newMessageState(messageId, model) {
  return {
    messageId, model,
    started: false, finished: false,
    blockIndex: 0, openBlock: null,
    toolSlots: new Map(),
    inputTokens: 0, outputTokens: 0,
    stopReason: null,
  }
}

function anthropicError(res, status, type, message) {
  const body = JSON.stringify({ type: 'error', error: { type, message: String(message) } })
  res.writeHead(status, { ...corsHeaders(), 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

export function toOpenAiUsage(usage) {
  if (usage === undefined) return undefined
  return {
    prompt_tokens: (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0),
    completion_tokens: usage.outputTokens ?? 0,
    total_tokens: (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.outputTokens ?? 0),
    prompt_tokens_details: { cached_tokens: usage.cacheReadTokens ?? 0 },
    completion_tokens_details: { reasoning_tokens: usage.reasoningTokens ?? 0 },
  }
}