export const INJECT_MARKER = '<!-- ofm-token-saver -->'

const MARKER_END = '<!-- /ofm-token-saver -->'

const SEP = '\n\n'

const result = (payload, injected, reason) => ({ payload, injected, reason })

export function injectSystem(payload, wire, text) {
  try {
    if (payload === null || typeof payload !== 'object') return result(payload, false, 'shape-not-recognised')
    if (typeof text !== 'string' || text === '') return result(payload, false, 'no-text')
    const segment = `${INJECT_MARKER}${SEP}${text}${SEP}${MARKER_END}`
    if (wire === 'chat') return injectChat(payload, segment)
    if (wire === 'messages') return injectMessages(payload, segment)
    if (wire === 'responses') return injectResponses(payload, segment)
    return result(payload, false, 'shape-not-recognised')
  } catch {
    return result(payload, false, 'inject-failed')
  }
}

function stripInjected(payload, wire) {
  try {
    if (payload === null || typeof payload !== 'object') return { payload, stripped: false, reason: 'shape-not-recognised' }
    if (wire === 'chat') return stripChat(payload)
    if (wire === 'messages') return stripMessages(payload)
    if (wire === 'responses') return stripResponses(payload)
    return { payload, stripped: false, reason: 'shape-not-recognised' }
  } catch {
    return { payload, stripped: false, reason: 'strip-failed' }
  }
}

function hasInjected(payload, wire) {
  try {
    if (payload === null || typeof payload !== 'object') return false
    if (wire === 'chat') {
      const messages = payload.messages
      if (!Array.isArray(messages)) return false
      return messages.some(message => isSystem(message) && contentHasRegion(message.content))
    }
    if (wire === 'messages') {
      if (!Array.isArray(payload.messages)) return false
      return contentHasRegion(payload.system)
    }
    if (wire === 'responses') {
      if (hasRegion(payload.instructions)) return true
      const input = payload.input
      if (!Array.isArray(input)) return false
      return input.some(item => isResponsesSystem(item) && contentHasRegion(item.content))
    }
    return false
  } catch {
    return false
  }
}

const isSystem = message => message !== null && typeof message === 'object'
  && (message.role === 'system' || message.role === 'developer')

const isResponsesSystem = item => isSystem(item) && item.type === 'message'

function contentHasSegment(content, segment) {
  if (typeof content === 'string') return content.includes(segment)
  if (Array.isArray(content)) {
    return content.some(block => block !== null && typeof block === 'object'
      && typeof block.text === 'string' && block.text.includes(segment))
  }
  return false
}

function contentHasRegion(content) {
  if (typeof content === 'string') return hasRegion(content)
  if (Array.isArray(content)) {
    return content.some(block => block !== null && typeof block === 'object'
      && typeof block.text === 'string' && hasRegion(block.text))
  }
  return false
}

function hasRegion(text) {
  if (typeof text !== 'string') return false
  const start = text.indexOf(INJECT_MARKER)
  return start !== -1 && text.indexOf(MARKER_END, start + INJECT_MARKER.length) !== -1
}

function cutMarked(content) {
  let next = content
  let cut = false
  for (;;) {
    const start = next.indexOf(INJECT_MARKER)
    if (start === -1) break
    const end = next.indexOf(MARKER_END, start + INJECT_MARKER.length)
    if (end === -1) break
    let from = start
    let to = end + MARKER_END.length
    if (next.startsWith(SEP, to)) to += SEP.length
    else if (next.endsWith(SEP, from)) from -= SEP.length
    next = next.slice(0, from) + next.slice(to)
    cut = true
  }
  return cut ? next : null
}

function injectChat(payload, segment) {
  const messages = payload.messages
  if (!Array.isArray(messages)) return result(payload, false, 'shape-not-recognised')
  if (messages.some(message => isSystem(message) && contentHasSegment(message.content, segment))) {
    return result(payload, false, 'already-injected')
  }
  const target = chatSystemMessage(messages)
  if (target === undefined) {
    messages.unshift({ role: 'system', content: segment })
    return result(payload, true, 'injected')
  }
  appendChatSegment(target, segment)
  return result(payload, true, 'injected')
}

function chatSystemMessage(messages) {
  const first = messages[0]
  if (isSystem(first)) return first
  return messages.find(message => isSystem(message))
}

function appendChatSegment(message, segment) {
  const content = message.content
  if (typeof content === 'string') {
    message.content = content === '' ? segment : `${content}${SEP}${segment}`
    return
  }
  if (Array.isArray(content)) {
    content.push({ type: 'text', text: segment })
    return
  }
  message.content = segment
}

function stripChat(payload) {
  const messages = payload.messages
  if (!Array.isArray(messages)) return { payload, stripped: false, reason: 'shape-not-recognised' }
  let stripped = false
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (!isSystem(message)) continue
    const content = message.content
    if (typeof content === 'string') {
      const cut = cutMarked(content)
      if (cut === null) continue
      stripped = true
      if (cut === '') messages.splice(i, 1)
      else message.content = cut
      continue
    }
    if (!Array.isArray(content)) continue
    let changed = false
    for (let j = content.length - 1; j >= 0; j -= 1) {
      const block = content[j]
      if (block === null || typeof block !== 'object' || typeof block.text !== 'string') continue
      const cut = cutMarked(block.text)
      if (cut === null) continue
      changed = true
      if (cut === '') content.splice(j, 1)
      else block.text = cut
    }
    if (!changed) continue
    stripped = true
    if (content.length === 0) messages.splice(i, 1)
  }
  return { payload, stripped, reason: stripped ? 'stripped' : 'not-injected' }
}

function injectMessages(payload, segment) {
  if (!Array.isArray(payload.messages)) return result(payload, false, 'shape-not-recognised')
  const system = payload.system
  if (typeof system === 'string') {
    if (system.includes(segment)) return result(payload, false, 'already-injected')
    payload.system = system === '' ? segment : `${system}${SEP}${segment}`
    return result(payload, true, 'injected')
  }
  if (Array.isArray(system)) {
    if (system.some(block => block !== null && typeof block === 'object'
      && typeof block.text === 'string' && block.text.includes(segment))) {
      return result(payload, false, 'already-injected')
    }
    const block = { type: 'text', text: segment }
    let lastCached = -1
    for (let i = system.length - 1; i >= 0; i -= 1) {
      if (system[i]?.cache_control) { lastCached = i; break }
    }
    if (lastCached >= 0) system.splice(lastCached, 0, block)
    else system.push(block)
    return result(payload, true, 'injected')
  }
  if (system === undefined || system === null) {
    payload.system = segment
    return result(payload, true, 'injected')
  }
  return result(payload, false, 'shape-not-recognised')
}

function stripMessages(payload) {
  if (!Array.isArray(payload.messages)) return { payload, stripped: false, reason: 'shape-not-recognised' }
  const system = payload.system
  if (typeof system === 'string') {
    const cut = cutMarked(system)
    if (cut === null) return { payload, stripped: false, reason: 'not-injected' }
    if (cut === '') delete payload.system
    else payload.system = cut
    return { payload, stripped: true, reason: 'stripped' }
  }
  if (Array.isArray(system)) {
    let changed = false
    for (let i = system.length - 1; i >= 0; i -= 1) {
      const block = system[i]
      if (block === null || typeof block !== 'object' || typeof block.text !== 'string') continue
      const cut = cutMarked(block.text)
      if (cut === null) continue
      changed = true
      if (cut === '') system.splice(i, 1)
      else block.text = cut
    }
    return { payload, stripped: changed, reason: changed ? 'stripped' : 'not-injected' }
  }
  return { payload, stripped: false, reason: 'not-injected' }
}

function injectResponses(payload, segment) {
  if (typeof payload.instructions === 'string') {
    if (payload.instructions.includes(segment)) return result(payload, false, 'already-injected')
    payload.instructions = payload.instructions === '' ? segment : `${payload.instructions}${SEP}${segment}`
    return result(payload, true, 'injected')
  }
  const input = payload.input
  if (!Array.isArray(input)) return result(payload, false, 'shape-not-recognised')
  if (input.some(item => isResponsesSystem(item) && contentHasSegment(item.content, segment))) {
    return result(payload, false, 'already-injected')
  }
  const target = input.find(item => isResponsesSystem(item))
  if (target === undefined) {
    input.unshift({ type: 'message', role: 'system', content: [{ type: 'input_text', text: segment }] })
  } else {
    appendResponsesSegment(target, segment)
  }
  return result(payload, true, 'injected')
}

function appendResponsesSegment(item, segment) {
  const content = item.content
  if (typeof content === 'string') {
    item.content = content === '' ? segment : `${content}${SEP}${segment}`
    return
  }
  if (Array.isArray(content)) {
    content.push({ type: 'input_text', text: segment })
    return
  }
  item.content = [{ type: 'input_text', text: segment }]
}

function stripResponses(payload) {
  let stripped = false
  if (typeof payload.instructions === 'string') {
    const cut = cutMarked(payload.instructions)
    if (cut !== null) {
      stripped = true
      if (cut === '') delete payload.instructions
      else payload.instructions = cut
    }
  }
  const input = payload.input
  if (Array.isArray(input)) {
    for (let i = input.length - 1; i >= 0; i -= 1) {
      const item = input[i]
      if (!isResponsesSystem(item)) continue
      const content = item.content
      if (typeof content === 'string') {
        const cut = cutMarked(content)
        if (cut === null) continue
        stripped = true
        if (cut === '') input.splice(i, 1)
        else item.content = cut
        continue
      }
      if (!Array.isArray(content)) continue
      let changed = false
      for (let j = content.length - 1; j >= 0; j -= 1) {
        const part = content[j]
        if (part === null || typeof part !== 'object' || typeof part.text !== 'string') continue
        const cut = cutMarked(part.text)
        if (cut === null) continue
        changed = true
        if (cut === '') content.splice(j, 1)
        else part.text = cut
      }
      if (!changed) continue
      stripped = true
      if (content.length === 0) input.splice(i, 1)
    }
  }
  if (stripped) return { payload, stripped: true, reason: 'stripped' }
  if (typeof payload.instructions !== 'string' && !Array.isArray(input)) {
    return { payload, stripped: false, reason: 'shape-not-recognised' }
  }
  return { payload, stripped: false, reason: 'not-injected' }
}