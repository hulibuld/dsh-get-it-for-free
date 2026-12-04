const HEARTBEAT_MS = 25_000

export function createPushHub({ logger = console, heartbeatMs = HEARTBEAT_MS } = {}) {
  const clients = new Set()
  let heartbeat = undefined
  function startHeartbeat() {
    if (heartbeat !== undefined || clients.size === 0) return
    heartbeat = setInterval(() => {
      for (const res of clients) {
        if (res.writableEnded === true || res.destroyed === true) { clients.delete(res); continue }
        res.write(': ping\n\n')
      }
      if (clients.size === 0) stopHeartbeat()
    }, heartbeatMs)
    heartbeat.unref?.()
  }
  function stopHeartbeat() {
    if (heartbeat === undefined) return
    clearInterval(heartbeat)
    heartbeat = undefined
  }
  return {
    get size() { return clients.size },
    attach(req, res, hello) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(': connected\n\n')
      if (hello !== undefined) this.sendTo(res, 'hello', hello)
      clients.add(res)
      startHeartbeat()
      const drop = () => {
        clients.delete(res)
        if (clients.size === 0) stopHeartbeat()
      }
      req.on('close', drop)
      res.on('close', drop)
    },
    sendTo(res, event, data) {
      if (res.writableEnded === true || res.destroyed === true) { clients.delete(res); return }
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`)
      } catch (error) {
        clients.delete(res)
        logger.debug?.(`get-it-for-free push: dropped client (${error?.message ?? error})`)
      }
    },
    emit(event, data) {
      for (const res of [...clients]) this.sendTo(res, event, data)
    },
    dispose() {
      for (const res of [...clients]) {
        try { res.end() } catch { /* already gone */ }
      }
      clients.clear()
      stopHeartbeat()
    },
  }
}