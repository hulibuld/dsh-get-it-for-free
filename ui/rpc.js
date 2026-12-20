import { useState, useEffect, useRef, useCallback } from './react.js'
import { API, ensureToken, resetApiToken } from './state.js'
import { sameChannelTransport } from './channels/registry.js'

let lastRaw = ''
let lastTransportKind = '?'

export async function api(path, options) {
  // 无超时请求可能阻塞宿主设置页初始化
  const { timeout = 8000, ...fetchOptions } = options ?? {}
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  try {
    // 插件热重载后进程内 token 会换新，收到 401 重取一次重试。
    let response
    for (let attempt = 0; ; attempt += 1) {
      const token = await ensureToken()
      const headers = { ...(fetchOptions.headers ?? {}) }
      if (token !== '') headers['x-dsh-token'] = token
      response = await fetch(`${API}${path}`, { ...fetchOptions, headers, redirect: 'error', signal: ctrl.signal })
      if (response.status !== 401 || attempt > 0) break
      resetApiToken()
    }
    const text = await response.text()
    let payload
    try { payload = text === '' ? {} : JSON.parse(text) } catch { payload = { error: text.slice(0, 200) } }
    if (!response.ok) {
      const failure = new Error(payload?.error ?? `HTTP ${response.status}`)
      failure.status = response.status
      throw failure
    }
    return payload
  } finally {
    clearTimeout(timer)
  }
}

export const post = (path, body, timeout) => api(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  ...body === undefined ? {} : { body: JSON.stringify(body) },
  ...timeout === undefined ? {} : { timeout },
})

// 老宿主没注册这条路由才算「没得刷」，其余失败不能当成功。
export const isMissingRoute = error => (error?.status === 404 || error?.status === 405)
  || /^HTTP 40[45]$/.test(String(error?.message ?? error ?? ''))
  || String(error?.message ?? '').trim().toLowerCase() === 'not found'

function useAsync(loader, deps) {
  const [state, setState] = useState({ status: 'loading', data: undefined, error: '' })
  const run = useCallback(() => {
    let alive = true
    setState(current => ({ ...current, status: 'loading' }))
    loader().then(data => { if (alive) setState({ status: 'ready', data, error: '' }) })
      .catch(error => { if (alive) setState({ status: 'error', data: undefined, error: String(error?.message ?? error) }) })
    return () => { alive = false }
  }, deps)
  useEffect(() => run(), [run])
  return { ...state, reload: run }
}
export { useAsync }

export function useChannelRpc(ctx) {
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx
  const readTransport = useCallback(() => {
    const current = ctxRef.current
    let connection
    try { connection = current?.connection } catch { /* service not provided yet */ }
    if (connection === undefined || connection === null) {
      try { connection = current?.get?.('connection') } catch { /* service not provided yet */ }
    }
    try {
      const call = connection?.rpc?.call
      return typeof call === 'function' ? { connection, call } : null
    } catch { return null }
  }, [])
  const [transport, setTransport] = useState(readTransport)
  useEffect(() => {
    let alive = true
    const check = () => {
      if (!alive) return
      const next = readTransport()
      setTransport(previous => sameChannelTransport(previous, next) ? previous : next)
    }
    check()
    const timer = setInterval(check, 500)
    return () => { alive = false; clearInterval(timer) }
  }, [readTransport])
// 宿主可能把处理结果再包一层 `{ok, value}`，这里统一剥到底
  const describeEnvelope = value => {
    try {
      const keys = value === null || typeof value !== 'object' ? String(value) : Object.keys(value).join(',')
      const reason = value?.error?.message ?? value?.message ?? value?.error
      const detail = typeof reason === 'string' && reason !== '' ? `：${reason}` : ''
      return `rpc-failed（{${keys}}${value?.type === undefined ? '' : ` type=${String(value.type)}`}）${detail}`
    } catch {
      return 'rpc-failed'
    }
  }
  const isRpcFailure = value => value !== null && typeof value === 'object' && value.ok === false &&
    (value.error !== undefined || value.code !== undefined)
  const unwrapEnvelope = value => {
    let current = value
    for (let depth = 0; depth < 4; depth++) {
      if (current === null || typeof current !== 'object') return current
      if (isRpcFailure(current)) throw new Error(describeEnvelope(current))
      if (current.ok === true && 'value' in current) { current = current.value; continue }
      if (current.type === 'server-response' && 'value' in current) { current = current.value; continue }
      return current
    }
    return current
  }
// 桌面宿主里 connection 服务有时不可见（或 rpc 不是可调用形态），
  const envelopeRpc = useCallback(async (method, payload, timeoutMs = 60_000) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch('/api/channel-pack', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          method: 'channel-pack',
          payload: { method, payload },
        }),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`http-${response.status}`)
      const rawText = await response.text()
      lastRaw = `status=${response.status} ${rawText.slice(0, 200)}`
      let body
      try { body = rawText === '' ? {} : JSON.parse(rawText) } catch { body = {} }
      if (body?.type === 'server-response' && isRpcFailure(body)) throw new Error(describeEnvelope(body))
      const inner = body?.value ?? body
      if (isRpcFailure(inner)) throw new Error(describeEnvelope(inner))
      if (inner?.ok === true && 'value' in inner) return unwrapEnvelope(inner.value)
      return inner
    } finally { clearTimeout(timer) }
  }, [])
  const rpc = useCallback(async (method, payload, timeoutMs = 60_000) => {
// ① 插件宿主侧的进程内桥：桌面端浏览器侧的 connection.rpc 会挂起不回
    try {
      const bridged = await post('/rpc', { method, payload }, timeoutMs)
      if (bridged?.ok === false) throw new Error(bridged.error ?? 'bridge-failed')
      const inner = unwrapEnvelope(bridged?.reply)
      if (isRpcFailure(inner)) throw new Error(describeEnvelope(inner))
      if (inner?.ok === true && 'value' in inner) { lastTransportKind = 'bridge'; return inner.value }
      lastTransportKind = 'bridge'
      return inner
    } catch { /* 桥不通，落到下面的浏览器侧通道 */ }
    const latest = readTransport()
    if (latest === null) return await envelopeRpc(method, payload, timeoutMs)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const result = await latest.call.call(latest.connection.rpc, '/api', 'channel-pack', { method, payload }, controller.signal)
      if (isRpcFailure(result)) throw new Error(describeEnvelope(result))
      if (result?.ok === true && 'value' in result) { lastTransportKind = 'rpc'; return unwrapEnvelope(result.value) }
      lastTransportKind = 'rpc'
      return result
    } catch (error) {
      const reason = String(error?.message ?? error)
      if (reason === 'no-connection' || /no connection|not provided|not registered|undefined is not a function/i.test(reason)) {
        lastTransportKind = 'http'
        return await envelopeRpc(method, payload, timeoutMs)
      }
      throw error
    } finally { clearTimeout(timer) }
  }, [readTransport, transport])
  rpc.transport = readTransport
  return { available: true, rpc }
}
