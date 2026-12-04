import { carryFailure, forwardFailure } from './failure.js'

const CHARS_PER_TOKEN = 4
const IMAGE_TOKENS = 1024
const TOOL_FRAME_TOKENS = 8
const BASE_TOKENS = 16

// `light` caps generation at 2048 tokens, `balanced` at 8192, and `deep` has no
const BALANCED_AT = 4096
const DEEP_AT = 16384

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function string(value) {
  return typeof value === 'string' ? value : ''
}

function flattenSystem(system) {
  if (typeof system === 'string') return system
  if (!Array.isArray(system)) return ''
  const parts = []
  for (const block of system) {
    if (typeof block === 'string') {
      if (block !== '') parts.push(block)
      continue
    }
    if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text)
  }
  return parts.join('\n\n')
}

function harnessImage(source) {
  if (!isObject(source)) return undefined
  if (source.type === 'base64' && typeof source.data === 'string' && source.data !== '') {
    const mediaType = typeof source.media_type === 'string' && source.media_type !== '' ? source.media_type : 'image/png'
    const url = `data:${mediaType};base64,${source.data}`
    return { type: 'image', attachment: { attachmentId: url, mediaType, bytes: 0, width: 0, height: 0, url } }
  }
  if (source.type === 'url' && typeof source.url === 'string' && source.url !== '') {
    return {
      type: 'image',
      attachment: { attachmentId: `url:${source.url.slice(0, 64)}`, mediaType: 'image/png', bytes: 0, width: 0, height: 0, url: source.url },
    }
  }
  return undefined
}

function toolResultBlocks(content) {
  if (typeof content === 'string') return content === '' ? [] : [{ type: 'text', text: content }]
  if (!Array.isArray(content)) return []
  const out = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') out.push({ type: 'text', text: block.text })
    else if (block?.type === 'image') {
      const image = harnessImage(block.source)
      if (image !== undefined) out.push(image)
    }
  }
  return out
}

function assistantBlocks(blocks) {
  const content = []
  for (const block of blocks) {
    if (block?.type === 'text') {
      if (typeof block.text === 'string' && block.text !== '') content.push({ type: 'text', text: block.text })
      continue
    }
    if (block?.type === 'tool_use') {
      content.push({
        type: 'tool-call',
        id: String(block.id ?? ''),
        name: String(block.name ?? ''),
        arguments: JSON.stringify(block.input ?? {}),
      })
      continue
    }
    if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking !== '') {
      content.push({ type: 'reasoning', text: block.thinking })
    }
  }
  return content
}

function reasoningEffortFor(thinking) {
  if (!isObject(thinking)) return undefined
  if (thinking.type === 'disabled') return 'disabled'
  if (thinking.type !== 'enabled') return undefined
  const budget = number(thinking.budget_tokens)
  if (budget !== undefined && budget >= DEEP_AT) return 'deep'
  if (budget !== undefined && budget >= BALANCED_AT) return 'balanced'
  return 'light'
}

export function fromAnthropicRequest(body) {
  if (!isObject(body)) return { error: 'the request body must be a JSON object' }
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  if (model === '') return { error: '`model` is required' }
  if (!Array.isArray(body.messages) || body.messages.length === 0) return { error: '`messages` must be a non-empty array' }
  let system = flattenSystem(body.system)
  const messages = []
  for (const row of body.messages) {
    if (!isObject(row)) continue
    const blocks = Array.isArray(row.content)
      ? row.content
      : typeof row.content === 'string' ? [{ type: 'text', text: row.content }] : []
    if (row.role === 'system' || row.role === 'developer') {
      const text = blocks
        .map(block => (typeof block === 'string' ? block : block?.type === 'text' ? string(block.text) : ''))
        .filter(part => part !== '')
        .join('\n\n')
      if (text !== '') system = system === '' ? text : `${system}\n\n${text}`
      continue
    }
    if (row.role === 'assistant') {
      const content = assistantBlocks(blocks)
      if (content.length === 0) continue
      messages.push({ role: 'assistant', content })
      continue
    }
    const content = []
    for (const block of blocks) {
      if (block?.type === 'tool_result') {
        const callId = String(block.tool_use_id ?? '')
        messages.push({
          role: 'tool',
          content: toolResultBlocks(block.content),
          toolCallId: callId,
          source: { kind: 'tool', callId },
          ...block.is_error === true ? { isError: true } : {},
        })
        continue
      }
      if (block?.type === 'text') {
        if (typeof block.text === 'string' && block.text !== '') content.push({ type: 'text', text: block.text })
        continue
      }
      if (block?.type === 'image') {
        const image = harnessImage(block.source)
        if (image !== undefined) content.push(image)
      }
    }
    if (content.length === 0) continue
    messages.push({ role: 'user', content })
  }
  if (messages.length === 0) return { error: 'the request carried no convertible content' }
  const tools = []
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    if (!isObject(tool)) continue
    const name = typeof tool.name === 'string' ? tool.name.trim() : ''
    if (name === '') continue
    tools.push({
      name,
      description: string(tool.description),
      parameters: isObject(tool.input_schema) ? tool.input_schema : { type: 'object', properties: {} },
    })
  }
  const maxTokens = number(body.max_tokens)
  const temperature = number(body.temperature)
  return {
    model,
    messages,
    system,
    tools,
    maxTokens: maxTokens !== undefined && maxTokens > 0 ? maxTokens : undefined,
    temperature,
    stream: body.stream === true,
    reasoningEffort: reasoningEffortFor(body.thinking),
  }
}

function sseFrame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function contentDelta(index, delta) {
  return sseFrame('content_block_delta', { type: 'content_block_delta', index, delta })
}

function ensureState(state) {
  if (!Number.isSafeInteger(state.blockIndex) || state.blockIndex < 0) state.blockIndex = 0
  if (state.openBlock === undefined) state.openBlock = null
  if (!(state.toolSlots instanceof Map)) state.toolSlots = new Map()
  if (number(state.inputTokens) === undefined) state.inputTokens = 0
  if (number(state.outputTokens) === undefined) state.outputTokens = 0
}

function closeStreamingBlock(frames, state) {
  if (state.openBlock !== 'text' && state.openBlock !== 'thinking') return
  frames.push(sseFrame('content_block_stop', { type: 'content_block_stop', index: state.openIndex }))
  state.openBlock = null
  state.openIndex = null
}

function openStreamingBlock(frames, state, kind) {
  if (state.openBlock === kind) return
  closeStreamingBlock(frames, state)
  const index = state.blockIndex++
  state.openIndex = index
  state.openBlock = kind
  const content_block = kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' }
  frames.push(sseFrame('content_block_start', { type: 'content_block_start', index, content_block }))
}

function toolSlot(state, key) {
  let slot = state.toolSlots.get(key)
  if (slot === undefined) {
    slot = { block: null, open: false, id: '', name: '', held: '' }
    state.toolSlots.set(key, slot)
  }
  return slot
}

function openToolBlock(frames, state, slot) {
  closeStreamingBlock(frames, state)
  const index = state.blockIndex++
  slot.block = index
  slot.open = true
  state.openBlock = 'tool_use'
  frames.push(sseFrame('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: { type: 'tool_use', id: slot.id, name: slot.name, input: {} },
  }))
  if (slot.held !== '') {
    frames.push(contentDelta(index, { type: 'input_json_delta', partial_json: slot.held }))
    slot.held = ''
  }
}

function closeToolBlock(frames, state, slot) {
  if (slot.open !== true) return
  frames.push(sseFrame('content_block_stop', { type: 'content_block_stop', index: slot.block }))
  slot.open = false
  const another = [...state.toolSlots.values()].some(other => other.open === true)
  if (!another && state.openBlock === 'tool_use') state.openBlock = null
}

function closeAllBlocks(frames, state) {
  closeStreamingBlock(frames, state)
  for (const slot of state.toolSlots.values()) closeToolBlock(frames, state, slot)
}

function hasToolBlock(state) {
  for (const slot of state.toolSlots.values()) if (slot.block !== null) return true
  return false
}

export function anthropicFrames(chunk, state) {
  const frames = []
  if (!isObject(chunk) || !isObject(state)) return frames
  ensureState(state)
  if (state.started !== true) {
    state.started = true
    frames.push(sseFrame('message_start', {
      type: 'message_start',
      message: {
        id: String(state.messageId ?? ''),
        type: 'message',
        role: 'assistant',
        model: String(state.model ?? ''),
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: state.inputTokens, output_tokens: 0 },
      },
    }))
  }
  switch (chunk.type) {
    case 'text-delta': {
      const text = string(chunk.text)
      if (text === '') break
      openStreamingBlock(frames, state, 'text')
      frames.push(contentDelta(state.openIndex, { type: 'text_delta', text }))
      break
    }
    case 'reasoning-delta': {
      const text = string(chunk.text)
      if (text === '') break
      openStreamingBlock(frames, state, 'thinking')
      frames.push(contentDelta(state.openIndex, { type: 'thinking_delta', thinking: text }))
      break
    }
    case 'tool-call-delta': {
      const slot = toolSlot(state, chunk.index)
      const fragment = string(chunk.argumentsDelta)
      if (slot.open === true) {
        if (fragment !== '') frames.push(contentDelta(slot.block, { type: 'input_json_delta', partial_json: fragment }))
        break
      }
      if (slot.name === '' && typeof chunk.name === 'string' && chunk.name !== '') slot.name = chunk.name
      if (slot.id === '' && typeof chunk.id === 'string' && chunk.id !== '') slot.id = chunk.id
      if (slot.name === '') {
        slot.held += fragment
        break
      }
      openToolBlock(frames, state, slot)
      if (fragment !== '') frames.push(contentDelta(slot.block, { type: 'input_json_delta', partial_json: fragment }))
      break
    }
    case 'block-end': {
      const block = isObject(chunk.block) ? chunk.block : {}
      if (block.type === 'tool-call') {
        const slot = toolSlot(state, chunk.index)
        if (slot.open === true) {
          closeToolBlock(frames, state, slot)
          break
        }
        if (slot.name === '') slot.name = string(block.name)
        if (slot.id === '') slot.id = string(block.id)
        slot.held = string(block.arguments)
        if (slot.name === '') {
          slot.held = ''
          break
        }
        openToolBlock(frames, state, slot)
        closeToolBlock(frames, state, slot)
        break
      }
      if (block.type === 'text') {
        if (state.openBlock === 'text') closeStreamingBlock(frames, state)
        break
      }
      if (block.type === 'reasoning') {
        if (state.openBlock === 'thinking') closeStreamingBlock(frames, state)
        break
      }
      break
    }
    case 'usage': {
      const usage = isObject(chunk.usage) ? chunk.usage : {}
      const input = number(usage.inputTokens) ?? number(usage.input_tokens)
      const output = number(usage.outputTokens) ?? number(usage.output_tokens)
      if (input !== undefined) state.inputTokens = input
      if (output !== undefined) state.outputTokens = output
      break
    }
    case 'finish': {
      const reason = isObject(chunk.reason) ? chunk.reason : {}
      state.finished = true
      closeAllBlocks(frames, state)
      if (reason.kind === 'error' || reason.kind === 'aborted') {
        const carried = string(reason.failure?.message)
        const message = carried !== '' ? carried : reason.kind === 'aborted' ? 'request aborted' : 'free ride failed the turn'
        state.stopReason = null
        const failure = carryFailure(reason.failure, reason.kind)
        frames.push(sseFrame('error', { type: 'error', error: forwardFailure({ error: message, failure }, true).error }))
        frames.push(sseFrame('message_stop', { type: 'message_stop' }))
        break
      }
      const stopReason = reason.kind === 'max-tokens'
        ? 'max_tokens'
        : reason.kind === 'tool-calls' || hasToolBlock(state) ? 'tool_use' : 'end_turn'
      state.stopReason = stopReason
      frames.push(sseFrame('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: state.inputTokens > 0
          ? { input_tokens: state.inputTokens, output_tokens: state.outputTokens }
          : { output_tokens: state.outputTokens },
      }))
      frames.push(sseFrame('message_stop', { type: 'message_stop' }))
      break
    }
    default: break
  }
  return frames
}

function usageOf(usage) {
  const input = number(usage?.input_tokens) ?? number(usage?.inputTokens) ?? number(usage?.prompt_tokens)
  const output = number(usage?.output_tokens) ?? number(usage?.outputTokens) ?? number(usage?.completion_tokens)
  return { input: input ?? 0, output: output ?? 0 }
}

function parseInput(argumentsText) {
  if (typeof argumentsText !== 'string' || argumentsText.trim() === '') return {}
  try {
    const parsed = JSON.parse(argumentsText)
    return isObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function anthropicMessage(outcome, { model, id } = {}) {
  const text = string(outcome?.text)
  const thinking = string(outcome?.thinking)
  const calls = Array.isArray(outcome?.toolCalls) ? outcome.toolCalls : []
  const content = []
  if (thinking !== '') content.push({ type: 'thinking', thinking })
  if (text !== '') content.push({ type: 'text', text })
  for (const call of calls) {
    content.push({
      type: 'tool_use',
      id: String(call?.id ?? ''),
      name: String(call?.name ?? ''),
      input: parseInput(call?.arguments),
    })
  }
  const usage = usageOf(outcome?.usage)
  return {
    id: String(id ?? ''),
    type: 'message',
    role: 'assistant',
    model: String(model ?? ''),
    content,
    stop_reason: outcome?.truncated === true ? 'max_tokens' : calls.length > 0 ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: usage.input, output_tokens: usage.output },
  }
}

function toAnthropicUsage(usage) {
  if (!isObject(usage)) return undefined
  const input = number(usage.inputTokens) ?? number(usage.input_tokens) ?? number(usage.prompt_tokens)
  const output = number(usage.outputTokens) ?? number(usage.output_tokens) ?? number(usage.completion_tokens)
  if (input === undefined && output === undefined) return undefined
  const reasoning = number(usage.reasoningTokens)
  return {
    input_tokens: input ?? 0,
    output_tokens: output ?? 0,
    total_tokens: (input ?? 0) + (output ?? 0),
    ...reasoning === undefined || reasoning <= 0 ? {} : { reasoning_tokens: reasoning },
  }
}

export function foldAnthropicOutcome(outcome, chunk) {
  switch (chunk?.type) {
    case 'text-delta':
      outcome.text += string(chunk.text)
      break
    case 'reasoning-delta':
      outcome.thinking += string(chunk.text)
      break
    case 'tool-call-delta': {
      let call = outcome.toolCalls.find(candidate => candidate.slot === chunk.index)
      if (call === undefined) {
        call = { slot: chunk.index, id: chunk.id ?? '', name: chunk.name ?? '', arguments: chunk.argumentsDelta ?? '' }
        outcome.toolCalls.push(call)
      } else {
        call.arguments += chunk.argumentsDelta ?? ''
      }
      if (chunk.name) call.name = chunk.name
      if (chunk.id) call.id = chunk.id
      break
    }
    case 'block-end':
      if (chunk.block?.type === 'tool-call') {
        const bySlot = outcome.toolCalls.find(candidate => candidate.slot === chunk.index)
        if (bySlot !== undefined) {
          bySlot.id = string(chunk.block.id) !== '' ? chunk.block.id : bySlot.id
          bySlot.name = string(chunk.block.name) !== '' ? chunk.block.name : bySlot.name
          if (typeof chunk.block.arguments === 'string') bySlot.arguments = chunk.block.arguments
          break
        }
        const byId = outcome.toolCalls.find(candidate => candidate.id !== '' && candidate.id === chunk.block.id)
        if (byId === undefined) {
          outcome.toolCalls.push({
            slot: chunk.index,
            id: string(chunk.block.id),
            name: string(chunk.block.name),
            arguments: string(chunk.block.arguments),
          })
        }
      }
      break
    case 'usage':
      outcome.usage = toAnthropicUsage(chunk.usage)
      break
    case 'finish':
      if (chunk.reason?.kind === 'max-tokens') outcome.truncated = true
      if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted') {
        outcome.failure = carryFailure(chunk.reason.failure, chunk.reason.kind)
        outcome.error = outcome.failure.message
      }
      break
    default: break
  }
  return outcome
}

// tool results alike), a flat 1024 tokens per image — a base64 payload carries
export function countTokens(body) {
  let textChars = flattenSystem(body?.system).length
  let images = 0
  const rows = Array.isArray(body?.messages) ? body.messages : []
  for (const row of rows) {
    const blocks = Array.isArray(row?.content)
      ? row.content
      : typeof row?.content === 'string' ? [{ type: 'text', text: row.content }] : []
    for (const block of blocks) {
      if (block?.type === 'text') textChars += string(block.text).length
      else if (block?.type === 'image') images += 1
      else if (block?.type === 'tool_use') textChars += string(block.name).length + JSON.stringify(block.input ?? {}).length
      else if (block?.type === 'tool_result') {
        if (typeof block.content === 'string') textChars += block.content.length
        else if (Array.isArray(block.content)) {
          for (const inner of block.content) {
            if (inner?.type === 'text') textChars += string(inner.text).length
            else if (inner?.type === 'image') images += 1
          }
        }
      } else if (block?.type === 'thinking') textChars += string(block.thinking).length
      else if (block?.type === 'redacted_thinking') textChars += string(block.data).length
    }
  }
  let toolChars = 0
  let toolCount = 0
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!isObject(tool)) continue
    toolCount += 1
    toolChars += string(tool.name).length + string(tool.description).length + JSON.stringify(tool.input_schema ?? {}).length
  }
  const toolTokens = toolCount === 0 ? 0 : Math.ceil(toolChars / CHARS_PER_TOKEN) + toolCount * TOOL_FRAME_TOKENS
  return {
    input_tokens: BASE_TOKENS + Math.ceil(textChars / CHARS_PER_TOKEN) + images * IMAGE_TOKENS + toolTokens,
  }
}