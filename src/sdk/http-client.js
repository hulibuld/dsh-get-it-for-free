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
