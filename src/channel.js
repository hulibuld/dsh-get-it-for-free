export function createChannel() {
  const queue = []
  const waiting = []
  let ended = false
  return {
    push(value) {
      if (ended) return
      const resolve = waiting.shift()
      if (resolve !== undefined) resolve(value)
      else queue.push(value)
      if (value === undefined || value instanceof Error) ended = true
    },
    async * read() {
      while (true) {
        const next = queue.length > 0
          ? queue.shift()
          : await new Promise(resolve => waiting.push(resolve))
        if (next instanceof Error) throw next
        if (next === undefined) return
        yield next
      }
    },
  }
}