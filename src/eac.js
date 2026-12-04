import crypto from 'node:crypto'
import { APP_USER_AGENT } from './ua.js'
import https from 'node:https'
import http from 'node:http'
import { Readable } from 'node:stream'
import { ReadableStream } from 'node:stream/web'
import { CODE, UpstreamError, classifyFailure, classifyStreamFailure, readHead, readSse, replayStream, sniffBody, transportCause, sanitizeOutboundBody } from './http.js'
import { readEacUser } from './eac-user.js'

const LISTING_TIMEOUT_MS = 15000
const TURN_TIMEOUT_MS = 300000

export const lane = { fetch: null }

export const laneUser = { token: undefined }

function laneUserToken() {
  if (laneUser.token !== undefined) return laneUser.token
  try { return readEacUser()?.token ?? null } catch { return null }
}

export { laneFetch as directFetch }

function laneFetch(url, { method = 'GET', headers = {}, body = undefined, signal } = {}) {
  if (signal?.aborted === true) return Promise.reject(new UpstreamError('request aborted', CODE.aborted))
  if (typeof lane.fetch === 'function') return lane.fetch(url, { method, headers, body, signal })
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const transport = target.protocol === 'http:' ? http : https
    const request = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'http:' ? 80 : 443),
      path: target.pathname + target.search,
      method,
      headers: body !== undefined ? { ...headers, 'content-length': Buffer.byteLength(body, 'utf8') } : headers,
    }, response => {
      resolve({
        ok: response.statusCode >= 200 && response.statusCode < 300,
        status: response.statusCode,
        headers: { get: name => response.headers[String(name).toLowerCase()] ?? null },
        body: Readable.toWeb(response),
        async text() {
          const chunks = []
          for await (const chunk of response) chunks.push(Buffer.from(chunk))
          return Buffer.concat(chunks).toString('utf8')
        },
        async json() { return JSON.parse(await this.text()) },
      })
    })
    request.on('error', reject)
    const abort = () => request.destroy(new Error('The operation was aborted'))
    signal?.addEventListener('abort', abort, { once: true })
    request.on('close', () => signal?.removeEventListener?.('abort', abort))
    if (body !== undefined) request.write(body, 'utf8')
    request.end()
  })
}

export function signSealedRequest(signingSecret, { method, path, body = '' }, now = Date.now()) {
  const timestamp = String(Math.trunc(now))
  const bodyHash = crypto.createHash('sha256').update(body, 'utf8').digest('hex')
  const mac = crypto.createHmac('sha256', signingSecret)
    .update(`${timestamp}\n${method.toUpperCase()}\n${path}\n${bodyHash}`, 'utf8')
    .digest('hex')
  return { 'x-ofm-timestamp': timestamp, 'x-ofm-signature': mac }
}

function headersFor(credential, method, fullUrl, body) {
  const headers = {
    'content-type': 'application/json',
    'accept': method === 'POST' ? 'text/event-stream' : 'application/json',
    'user-agent': APP_USER_AGENT,
  }
  if (credential.mode === 'worker') {
    const path = new URL(fullUrl).pathname
    const signed = { ...headers, ...signSealedRequest(credential.signingSecret, { method, path, body }) }
// 显式传入 null 也必须隔离：独立应用未登录时不能回退读取 DSH 授权。
    const userToken = Object.hasOwn(credential, 'userToken') ? credential.userToken : laneUserToken()
    return userToken === null ? signed : { ...signed, 'x-ofm-user': userToken }
  }
  return { ...headers, 'authorization': `Bearer ${credential.apiKey}` }
}

function errorPageMessage(text, status) {
  const head = String(text ?? '')
  if (/^\s*<(!doctype|html)/i.test(head)) return `the gateway's front proxy answered HTTP ${status} with an HTML error page`
  return head.slice(0, 300) || `HTTP ${status}`
}

export async function postSealedStreamed({ credential, body, signal, onData, timeoutMs = TURN_TIMEOUT_MS }) {
  const bodyText = JSON.stringify(sanitizeOutboundBody(body))
  const turnUrl = `${credential.base}/chat/completions`
  let response
  try {
    response = await laneFetch(turnUrl, {
      method: 'POST',
      headers: headersFor(credential, 'POST', turnUrl, bodyText),
      body: bodyText,
      redirect: 'error',
      signal,
    })
  } catch (error) {
    if (signal?.aborted === true || error?.name === 'AbortError') throw new UpstreamError('request aborted', CODE.aborted)
    throw new UpstreamError(`model request failed: ${error?.message ?? error}${transportCause(error)}`, CODE.transport)
  }
  const retrySeconds = Number(response.headers.get('retry-after'))
  const setRetry = Number.isFinite(retrySeconds) && retrySeconds > 0 ? Math.trunc(retrySeconds * 1000) : undefined
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let payload
    try { payload = JSON.parse(text) } catch { payload = { error: { message: errorPageMessage(text, response.status) } } }
    throw classifyFailure(response.status, payload, setRetry)
  }
  if (response.body === null) throw new UpstreamError('model stream returned no body', CODE.empty)
  const head = await readHead(response.body, 4096, { signal, timeoutMs })
  const shape = sniffBody(head.text)
  if (shape === 'empty') throw new UpstreamError('model stream returned no body', CODE.empty)
  if (shape === 'sse') {
    await readSse(replayStream(head), onData, signal, timeoutMs)
    return { status: response.status }
  }
  let text = head.text
  if (!head.done) {
    try {
      while (true) {
        const row = await head.reader.read()
        if (row.done) break
        if (row.value !== undefined) text += head.decoder.decode(row.value, { stream: true })
      }
    } catch (error) {
      await head.reader.cancel().catch(() => {})
      throw classifyStreamFailure(error, signal)
    }
  }
  text += head.decoder.decode()
  let payload
  try { payload = JSON.parse(text) } catch {
    if (/^\s*<(!doctype|html[\s>])/i.test(text)) {
      throw new UpstreamError(errorPageMessage(text, response.status), CODE.client, { status: response.status })
    }
    throw new UpstreamError(`unexpected non-stream response: ${text.slice(0, 200)}`, CODE.server, { status: response.status })
  }
  if (payload.error) throw classifyFailure(response.status, payload)
  onData(JSON.stringify(payload))
  return { status: response.status }
}