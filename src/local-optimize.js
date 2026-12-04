import { randomUUID } from 'node:crypto'

export const OPTIMIZATIONS = ['quota', 'prefix', 'title', 'suggestion', 'filepath']

const TWO_WORD_COMMANDS = new Set(['git', 'npm', 'docker', 'kubectl', 'cargo', 'go', 'pip', 'yarn'])

const LISTING_COMMANDS = new Set(['ls', 'dir', 'find', 'tree', 'pwd', 'cd', 'mkdir', 'rmdir', 'rm'])

const READING_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'type'])

const GREP_FLAGS_WITH_ARGS = new Set(['-e', '-f', '-m', '-A', '-B', '-C'])

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=[^\n]*$/

const EMPTY_FILEPATHS = '<filepaths>\n</filepaths>'

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (typeof block?.text === 'string' && block.text !== '') text += block.text
  }
  return text
}

function systemText(request) {
  const parts = []
  const top = textOf(request?.system)
  if (top !== '') parts.push(top)
  for (const message of request?.messages ?? []) {
    if (message?.role !== 'system') continue
    const text = textOf(message.content)
    if (text !== '') parts.push(text)
  }
  return parts.join('\n')
}

function singleUserTurn(request) {
  let turn
  for (const message of request?.messages ?? []) {
    if (message?.role === 'system') continue
    if (message?.role !== 'user' || turn !== undefined) return undefined
    turn = message
  }
  return turn
}

function hasTools(request) {
  const tools = request?.tools
  return Array.isArray(tools) ? tools.length > 0 : Boolean(tools)
}

const ESCAPABLE = new Set([' ', '\t', '\n', '\r', '\f', '\v', "'", '"'])

function shellWords(command) {
  const words = []
  let word = null
  let quote = ''
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (quote === "'") {
      if (char === "'") quote = ''
      else word += char
      continue
    }
    if (quote === '"') {
      if (char === '"') { quote = ''; continue }
      if (char === '\\') {
        const next = command[index + 1]
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          word += next
          index += 1
        } else word += '\\'
        continue
      }
      word += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      if (word === null) word = ''
      continue
    }
    if (char === '\\' && ESCAPABLE.has(command[index + 1])) {
      if (word === null) word = ''
      word += command[index + 1]
      index += 1
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' || char === '\v') {
      if (word !== null) { words.push(word); word = null }
      continue
    }
    if (word === null) word = ''
    word += char
  }
  if (quote !== '') throw new Error('no closing quotation')
  if (word !== null) words.push(word)
  return words
}

function isEnvAssignment(part) {
  return ENV_ASSIGNMENT.test(part)
}

function stripEnvAssignments(parts) {
  let start = 0
  for (let index = 0; index < parts.length; index += 1) {
    if (!isEnvAssignment(parts[index])) break
    start = index + 1
  }
  return parts.slice(start)
}

export function extractCommandPrefix(command) {
  const text = typeof command === 'string' ? command : ''
  if (text.includes('`') || text.includes('$(')) return 'command_injection_detected'
  let parts
  try {
    parts = shellWords(text)
  } catch {
    const fallback = stripEnvAssignments(text.split(/\s+/).filter(part => part !== ''))
    return fallback.length > 0 ? fallback[0] : 'none'
  }
  if (parts.length === 0) return 'none'
  const env = []
  let start = 0
  for (let index = 0; index < parts.length; index += 1) {
    if (!isEnvAssignment(parts[index])) break
    env.push(parts[index])
    start = index + 1
  }
  if (start >= parts.length) return 'none'
  const commandParts = parts.slice(start)
  const first = commandParts[0]
  if (TWO_WORD_COMMANDS.has(first) && commandParts.length > 1) {
    const second = commandParts[1]
    if (!second.startsWith('-')) return `${first} ${second}`
    return first
  }
  return env.length === 0 ? first : `${env.join(' ')} ${first}`
}

export function extractFilepathsFromCommand(command, output) {
  void output
  const text = typeof command === 'string' ? command : ''
  let parts
  try {
    parts = shellWords(text)
  } catch {
    return EMPTY_FILEPATHS
  }
  const commandParts = stripEnvAssignments(parts)
  if (commandParts.length === 0) return EMPTY_FILEPATHS
  const base = commandParts[0].split('/').pop().split('\\').pop().toLowerCase()
  if (LISTING_COMMANDS.has(base)) return EMPTY_FILEPATHS
  if (READING_COMMANDS.has(base)) {
    return filepathBlock(commandParts.slice(1).filter(part => !part.startsWith('-')))
  }
  if (base !== 'grep') return EMPTY_FILEPATHS
  let patternViaFlag = false
  const positional = []
  let skipNext = false
  for (const part of commandParts.slice(1)) {
    if (skipNext) { skipNext = false; continue }
    if (!part.startsWith('-')) { positional.push(part); continue }
    if (part === '-e' || part === '-f' || part === '--regexp') {
      patternViaFlag = true
      skipNext = true
    } else if (part.startsWith('--regexp=')) {
      patternViaFlag = true
    } else if (GREP_FLAGS_WITH_ARGS.has(part)) {
      skipNext = true
    }
  }
  return filepathBlock(patternViaFlag ? positional : positional.slice(1))
}

function filepathBlock(paths) {
  return paths.length === 0 ? EMPTY_FILEPATHS : `<filepaths>\n${paths.join('\n')}\n</filepaths>`
}

function truncateOutput(output) {
  let text = output
  for (const marker of ['<', '\n\n']) {
    if (text.includes(marker)) text = text.split(marker)[0].trim()
  }
  return text
}

function quotaAnswer(request) {
  const message = singleUserTurn(request)
  if (message === undefined) return null
  const maxTokens = request?.max_tokens
  if (!(maxTokens === 1 || maxTokens === '1')) return null
  if (!textOf(message.content).toLowerCase().includes('quota')) return null
  return { text: 'Quota check passed.', usage: { input: 10, output: 5 } }
}

function prefixAnswer(request) {
  const message = singleUserTurn(request)
  if (message === undefined) return null
  const content = textOf(message.content)
  if (!content.includes('<policy_spec>') || !content.includes('Command:')) return null
  const start = content.lastIndexOf('Command:') + 'Command:'.length
  return { text: extractCommandPrefix(content.slice(start).trim()), usage: { input: 100, output: 5 } }
}

function titleAnswer(request) {
  if (hasTools(request)) return null
  const system = systemText(request).toLowerCase()
  if (!system.includes('title')) return null
  const sentenceCase = system.includes('sentence-case title')
  const jsonField = system.includes('return json') && system.includes('field')
    && (system.includes('coding session') || system.includes('this session'))
  if (!sentenceCase && !jsonField) return null
  return { text: 'Conversation', usage: { input: 100, output: 5 } }
}

function suggestionAnswer(request) {
  for (const message of request?.messages ?? []) {
    if (message?.role !== 'user') continue
    if (textOf(message.content).includes('[SUGGESTION MODE:')) {
      return { text: '', usage: { input: 100, output: 1 } }
    }
  }
  return null
}

function filepathAnswer(request) {
  const message = singleUserTurn(request)
  if (message === undefined || hasTools(request)) return null
  const content = textOf(message.content)
  if (!content.includes('Command:') || !content.includes('Output:')) return null
  const lower = content.toLowerCase()
  const userNamesFilepaths = lower.includes('filepaths') || lower.includes('<filepaths>')
  const system = systemText(request).toLowerCase()
  const systemAsksForPaths = system.includes('extract any file paths') || system.includes('file paths that this command')
  if (!userNamesFilepaths && !systemAsksForPaths) return null
  const start = content.indexOf('Command:') + 'Command:'.length
  const marker = content.indexOf('Output:', start)
  if (marker === -1) return null
  const command = content.slice(start, marker).trim()
  const output = truncateOutput(content.slice(marker + 'Output:'.length).trim())
  return { text: extractFilepathsFromCommand(command, output), usage: { input: 100, output: 10 } }
}

const DETECTORS = {
  quota: quotaAnswer,
  prefix: prefixAnswer,
  title: titleAnswer,
  suggestion: suggestionAnswer,
  filepath: filepathAnswer,
}

function firstAnswer(request, enabled) {
  for (const kind of OPTIMIZATIONS) {
    if (enabled?.[kind] === false) continue
    const answer = DETECTORS[kind](request)
    if (answer !== null) return { kind, ...answer }
  }
  return null
}

export function tryOptimizations(request, options = {}) {
  const answer = firstAnswer(request, options?.enabled)
  if (answer === null) return null
  const model = options?.model ?? request?.model
  return { kind: answer.kind, text: answer.text, usage: answer.usage, model: typeof model === 'string' ? model : '' }
}

export function toMessagesResponse(result, { model, id } = {}) {
  return {
    id: typeof id === 'string' && id !== '' ? id : `msg_${randomUUID().replace(/-/g, '')}`,
    type: 'message',
    role: 'assistant',
    model: model ?? result?.model ?? '',
    content: [{ type: 'text', text: result?.text ?? '' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: result?.usage?.input ?? 0,
      output_tokens: result?.usage?.output ?? 0,
    },
  }
}