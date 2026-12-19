export function composeTimeoutSignal(timeoutMs, signal) {
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
  if (!hasTimeout) return signal
  const timeout = AbortSignal.timeout(timeoutMs)
  if (signal === undefined || signal === null) return timeout
  return AbortSignal.any([timeout, signal])
}

export function isAbortError(error, signal) {
  return signal?.aborted === true || error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
}

export function isTimeoutError(error) {
  const name = String(error?.name ?? '')
  const code = String(error?.code ?? '')
  return name === 'TimeoutError'
    || code === 'ETIMEDOUT'
    || code === 'UND_ERR_CONNECT_TIMEOUT'
    || code === 'UND_ERR_HEADERS_TIMEOUT'
}

export function transportCause(error, maxDepth = 3) {
  const parts = []
  let node = error
  for (let depth = 0; depth < maxDepth && node?.cause !== undefined; depth += 1) {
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

export function retryAfterMs(header) {
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds > 0 ? Math.trunc(seconds * 1000) : undefined
}

export function classifyHttpStatus(status) {
  if (!Number.isFinite(status) || status <= 0) return 'network'
  if (status === 401 || status === 403) return 'auth'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429) return 'rate_limit'
  if (status >= 500) return 'server'
  if (status >= 400) return 'client'
  return 'ok'
}

export function backoffDelayMs(attempt, { baseMs = 500, maxMs = 15_000, factor = 2 } = {}) {
  const power = Math.max(0, Number(attempt) || 0)
  return Math.min(maxMs, Math.round(baseMs * factor ** power))
}

export function sleepMs(ms, signal) {
  const delay = Math.max(0, Number(ms) || 0)
  if (delay === 0) return Promise.resolve()
  if (signal?.aborted === true) return Promise.reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
  return new Promise((resolve, reject) => {
    let timer
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delay)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function fetchWithTimeout(url, init = {}, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const signal = composeTimeoutSignal(options.timeoutMs, options.signal ?? init.signal)
  return fetchImpl(url, signal === undefined ? init : { ...init, signal })
}

export async function fetchWithRetry(url, init = {}, options = {}) {
  const retries = Math.max(0, Math.trunc(options.retries ?? 2))
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const signal = options.signal ?? init.signal
  const shouldRetry = typeof options.shouldRetry === 'function'
    ? options.shouldRetry
    : ({ status, error }) => error !== undefined ? !isAbortError(error, signal) : (status === 429 || status >= 500)
  let lastError
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, init, { fetchImpl, timeoutMs: options.timeoutMs, signal })
      if (response.ok || attempt >= retries || !shouldRetry({ status: response.status, response, attempt })) {
        return response
      }
      const headerDelay = retryAfterMs(response.headers?.get?.('retry-after'))
      await sleepMs(headerDelay ?? backoffDelayMs(attempt, options), signal)
    } catch (error) {
      lastError = error
      if (attempt >= retries || !shouldRetry({ error, attempt })) throw error
      await sleepMs(backoffDelayMs(attempt, options), signal)
    }
  }
  throw lastError
}
