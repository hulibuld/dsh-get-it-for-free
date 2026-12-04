// 两种正文语义必须分开处理，混起来就会重复输出：

const TERMINAL_EVENTS = new Set(['ui:agent_task_end'])

const DELTA_EVENTS = new Set([
  'ui:agent_sub_task_text_delta',
  'ui:agent_synthesis_text_delta',
  'ui:agent_message_update',
  'ui:swarms_text_stream',
  'ui:btw_text_stream',
  'ui:enhance_text_stream',
])

const SNAPSHOT_EVENTS = new Set([
  'ui:add_agent_message',
  'ui:sync_assistant_update',
  'ui:sync_messages_update',
])

export const QUIET_EVENTS = new Set([
  'ui:agent_chat_state',
  'ui:agent_context_source',
  'ui:register_message_id',
  'ui:agent_token_usage',
])

function nestedOf(data) {
  if (data === null || typeof data !== 'object') return null
  const nested = data.data
  return nested !== null && typeof nested === 'object' ? nested : null
}

// 实测（2026-11-21）：query 流按 projectId 回放**旧任务**的帧，旧帧带旧 messageId。
function messageIdOf(data) {
  if (data === null || typeof data !== 'object') return ''
  if (typeof data.messageId === 'string' && data.messageId !== '') return data.messageId
  const nested = nestedOf(data)
  if (nested !== null && typeof nested.messageId === 'string') return nested.messageId
  return ''
}

function textOf(data) {
  if (typeof data === 'string') return data
  if (data === null || typeof data !== 'object') return undefined
  for (const key of ['text', 'delta', 'content', 'deltaText', 'answer', 'value']) {
    const value = data[key]
    if (typeof value === 'string' && value !== '') return value
  }
  const message = data.message
  if (typeof message === 'string' && message !== '') return message
  if (message !== null && typeof message === 'object') {
    for (const key of ['content', 'text', 'answer']) {
      const value = message[key]
      if (typeof value === 'string' && value !== '') return value
    }
  }
  const nested = data.data
  if (nested !== null && typeof nested === 'object') {
    const inner = textOf(nested)
    if (inner !== undefined) return inner
  }
  return undefined
}

export function translateEvent(payload, onUnknown) {
  if (payload === null || typeof payload !== 'object') return {}
  const type = payload.type
  if (type === 'task_id') {
    const id = typeof payload.text === 'string' ? payload.text.trim() : ''
    return id === '' ? {} : { taskId: id }
  }
  if (type === 'task_complete') {
    const final = textOf(payload) ?? textOf(payload.data)
    return { ...(final === undefined ? {} : { final }), done: true, messageId: messageIdOf(payload) }
  }
  if (type === 'error' || type === 'server_error') {
    const detail = payload.data !== null && typeof payload.data === 'object' ? payload.data.message : undefined
    const message = typeof detail === 'string' && detail !== '' ? detail
      : typeof payload.text === 'string' && payload.text !== '' ? payload.text
        : typeof payload.message === 'string' && payload.message !== '' ? payload.message : '秒悟上游返回了错误事件'
    return { error: message, done: true }
  }
  if (type !== 'ui_event') return {}
  const data = payload.data
  if (data === null || typeof data !== 'object') return {}
  const inner = typeof data.type === 'string' ? data.type : ''
  const messageId = messageIdOf(data)
  if (inner === 'ui:agent_thinking') {
    const reasoning = textOf(data)
    return reasoning === undefined ? {} : { reasoning, messageId }
  }
  if (TERMINAL_EVENTS.has(inner)) return { done: true, messageId }
  if (DELTA_EVENTS.has(inner)) {
    const text = textOf(data)
    return text === undefined ? {} : { text, messageId }
  }
  if (SNAPSHOT_EVENTS.has(inner)) {
    const snapshot = textOf(data)
    return snapshot === undefined ? {} : { snapshot, messageId }
  }
// `ui:register_message_id` …），它们本来就不带正文，所以不能当错误；但也不能
  if (typeof onUnknown === 'function') onUnknown(inner)
  return {}
}

function deltaChunk(delta) {
  return JSON.stringify({ id: 'meoo-web', object: 'chat.completion.chunk', choices: [{ index: 0, delta }] })
}

// 收尾 chunk：宿主看到 finish_reason 就会把这一轮判成正常结束。
function finishChunk() {
  return JSON.stringify({ id: 'meoo-web', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
}

// 错误 chunk：宿主的 chat 分支见到 `error` 会按 classifyFailure 抛出来。
function errorChunk(message) {
  return JSON.stringify({ error: { message, type: 'meoo_web_error' } })
}

export class MeooSseTranslator {
  #sent = ''
  #closed = false
  #taskId = ''
// query 流按 projectId 回放旧任务的帧（2026-11-21 实测：上一轮 300 字长文被
  #messageId = ''
  #unknownTypes = []
  #onUnknown
  constructor(options = {}) {
    this.#onUnknown = typeof options?.onUnknown === 'function' ? options.onUnknown : undefined
  }
  get taskId() {
    return this.#taskId
  }
  get messageId() {
    return this.#messageId
  }
  get closed() {
    return this.#closed
  }
  get text() {
    return this.#sent
  }
  get unknownTypes() {
    return [...this.#unknownTypes]
  }

// 吞一个事件，吐出要推给宿主的 chunk。
  handle(payload) {
    const event = translateEvent(payload, inner => this.#noteUnknown(inner))
    const out = []
    if (event.taskId !== undefined) this.#taskId = event.taskId

// 否则旧任务的 task_complete 会把本轮提前判成「正常结束」。
    const mid = typeof event.messageId === 'string' ? event.messageId : ''
    const carriesContent = event.text !== undefined || event.snapshot !== undefined
      || event.final !== undefined || event.reasoning !== undefined
    if (mid !== '') {
      if (this.#messageId === '' && carriesContent) this.#messageId = mid
      if (this.#messageId !== '' && mid !== this.#messageId) return out
    }
    if (event.reasoning !== undefined) out.push(deltaChunk({ reasoning: event.reasoning }))
    if (event.text !== undefined) {
      if (this.#sent !== '' && event.text.length > this.#sent.length && event.text.startsWith(this.#sent)) {
        const delta = event.text.slice(this.#sent.length)
        this.#sent += delta
        out.push(deltaChunk({ content: delta }))
      } else {
        this.#sent += event.text
        out.push(deltaChunk({ content: event.text }))
      }
    }
    if (event.snapshot !== undefined) {
      const delta = this.#diff(event.snapshot)
      if (delta !== '') out.push(deltaChunk({ content: delta }))
    }
    if (event.final !== undefined) {
      const delta = this.#diff(event.final)
      if (delta !== '') out.push(deltaChunk({ content: delta }))
    }
    if (event.error !== undefined) {
      out.push(errorChunk(event.error))
      this.#closed = true
      return out
    }
    if (event.done === true && !this.#closed) {
      this.#closed = true
      out.push(finishChunk())
    }
    return out
  }
  #noteUnknown(inner) {
    if (inner === '' || QUIET_EVENTS.has(inner)) return
    if (this.#unknownTypes.includes(inner)) return
    this.#unknownTypes.push(inner)
    this.#onUnknown?.(inner)
  }
  #diff(snapshot) {
    if (snapshot === this.#sent) return ''
    if (this.#sent === '') {
      this.#sent = snapshot
      return snapshot
    }
    if (snapshot.startsWith(this.#sent)) {
      const delta = snapshot.slice(this.#sent.length)
      this.#sent = snapshot
      return delta
    }
    return ''
  }
}

export async function* sseEvents(body, signal) {
  if (body === null || typeof body.getReader !== 'function') return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      if (signal?.aborted === true) return
      const { value, done } = await reader.read()
      if (done === true) break
      buffer += decoder.decode(value, { stream: true })
      let cut = buffer.indexOf('\n\n')
      while (cut !== -1) {
        const frame = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        const payload = parseFrame(frame)
        if (payload !== undefined) yield payload
        cut = buffer.indexOf('\n\n')
      }
    }
    const tail = parseFrame(buffer)
    if (tail !== undefined) yield tail
  } finally {
    try { await reader.cancel() } catch { /* already closed */ }
  }
}

function parseFrame(frame) {
  const data = []
  for (const rawLine of String(frame ?? '').split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '' || line.startsWith(':')) continue
    if (!line.startsWith('data:')) continue
    const value = line.slice(5)
    data.push(value.startsWith(' ') ? value.slice(1) : value)
  }
  if (data.length === 0) return undefined
  const text = data.join('\n').trim()
  if (text === '' || text === '[DONE]') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}