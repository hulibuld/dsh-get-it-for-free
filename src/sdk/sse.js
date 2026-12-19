export const SSE_DONE = 'data: [DONE]\n\n'
export const DEFAULT_MAX_SSE_BUFFER_BYTES = 8 * 1024 * 1024

export function extractSseData(line) {
  if (line === '' || line.startsWith(':')) return null
  if (!line.startsWith('data:')) return null
  let payload = line.slice(5)
  if (payload.startsWith(' ')) payload = payload.slice(1)
  return payload.trim()
}

export function parseSseFrame(frame, options = {}) {
  const includeEvent = options.includeEvent === true
  const parseJson = options.parseJson !== false
  const skipDone = options.skipDone !== false
  let event = ''
  const data = []
  for (const rawLine of String(frame ?? '').split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '' || line.startsWith(':')) continue
    if (includeEvent && line.startsWith('event:')) { event = line.slice(6).trim(); continue }
    if (line.startsWith('id:') || line.startsWith('retry:')) continue
    if (!line.startsWith('data:')) continue
    const value = line.slice(5)
    data.push(value.startsWith(' ') ? value.slice(1) : value)
  }
  if (data.length === 0) return undefined
  const text = data.join('\n').trim()
  if (text === '') return undefined
  if (skipDone && text === '[DONE]') return undefined
  if (!parseJson) return includeEvent ? { event, data: text } : text
  try {
    const parsed = JSON.parse(text)
    if (includeEvent) return { event: event === '' ? String(parsed?.event ?? '') : event, data: parsed }
    return parsed
  } catch {
    return undefined
  }
}

export class SseLineParser {
  constructor(options = {}) {
    this.maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_SSE_BUFFER_BYTES
    this.buffer = ''
    this.done = false
    this.droppedFrames = 0
    this.decoder = new TextDecoder('utf-8')
  }
  push(chunk) {
    if (this.done) return []
    if (chunk !== undefined && chunk !== null && chunk !== '') {
      this.buffer += typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true })
    }
    return this.#drain(false)
  }
  flush() {
    const out = this.#drain(true)
    try {
      const tail = this.decoder.decode()
      if (tail !== '') this.buffer += tail
    } catch { /* ignore trailing decoder errors */ }
    if (this.buffer !== '') {
      const payload = extractSseData(this.buffer)
      this.buffer = ''
      if (payload !== null && payload !== '' && payload !== '[DONE]') out.push(payload)
    }
    return out
  }
  #drain(atEnd) {
    const out = []
    if (this.buffer.length > this.maxBufferBytes) {
      this.droppedFrames += 1
      this.buffer = ''
      return out
    }
    while (true) {
      const nl = this.buffer.indexOf('\n')
      if (nl === -1) break
      let line = this.buffer.slice(0, nl)
      this.buffer = this.buffer.slice(nl + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const payload = extractSseData(line)
      if (payload !== null) {
        if (payload === '[DONE]') {
          this.done = true
          return out
        }
        if (payload === '') {
          this.droppedFrames += 1
          continue
        }
        out.push(payload)
      }
    }
    if (atEnd && this.buffer !== '') {
      const payload = extractSseData(this.buffer)
      this.buffer = ''
      if (payload !== null && payload !== '' && payload !== '[DONE]') out.push(payload)
    }
    return out
  }
}

export async function* readSseFrames(body, options = {}) {
  const signal = options.signal
  const delimiter = options.delimiter ?? '\n\n'
  if (body === null || body === undefined || typeof body.getReader !== 'function') return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      if (signal?.aborted === true) return
      const { value, done } = await reader.read()
      if (done === true) break
      buffer += decoder.decode(value, { stream: true })
      let cut = buffer.indexOf(delimiter)
      while (cut !== -1) {
        const frame = buffer.slice(0, cut)
        buffer = buffer.slice(cut + delimiter.length)
        const parsed = parseSseFrame(frame, options)
        if (parsed !== undefined) yield parsed
        cut = buffer.indexOf(delimiter)
      }
    }
    const tail = parseSseFrame(buffer, options)
    if (tail !== undefined) yield tail
  } finally {
    try { await reader.cancel() } catch { /* already closed */ }
  }
}

export function createLineSplitter(onLine, { trim = true } = {}) {
  let buffer = ''
  return {
    push(text) {
      buffer += text
      let at
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        if (!trim || line.trim() !== '') onLine(line)
      }
    },
    flush() {
      const rest = buffer
      buffer = ''
      if (!trim || rest.trim() !== '') onLine(rest)
    },
  }
}
