// 并发闸门：上游按账号限单并发，第二个请求并上来不会排队等服务，而是直接报错。
// 所以在本地先排：同一时刻只放一个上游请求出去，队列满时回 429 让调用方退避。

export function createGate({ limit = 1, maxQueue = 3 } = {}) {
  let running = 0
  const waiters = []

  function pump() {
    if (running >= limit || waiters.length === 0) return
    const waiter = waiters.shift()
    running += 1
    waiter()
  }

  /**
   * 拿一个槽位。返回 { release }；排队期间 signal 断了就是 { cancelled: true }；
   * 队列满时是 { rejected: 'queue-full' }。
   */
  function acquire(signal) {
    if (signal?.aborted === true) return Promise.resolve({ cancelled: true })
    if (running < limit && waiters.length === 0) {
      running += 1
      return Promise.resolve({ release: makeRelease() })
    }
    if (waiters.length >= maxQueue) return Promise.resolve({ rejected: 'queue-full' })
    return new Promise(resolve => {
      let settled = false
      const waiter = () => {
        if (settled) return
        settled = true
        signal?.removeEventListener?.('abort', onAbort)
        resolve({ release: makeRelease() })
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        const index = waiters.indexOf(waiter)
        if (index >= 0) waiters.splice(index, 1)
        resolve({ cancelled: true })
      }
      waiters.push(waiter)
      signal?.addEventListener?.('abort', onAbort, { once: true })
    })
  }

  function makeRelease() {
    let released = false
    return () => {
      if (released) return
      released = true
      running -= 1
      pump()
    }
  }

  return { acquire, get running() { return running }, get queued() { return waiters.length } }
}
