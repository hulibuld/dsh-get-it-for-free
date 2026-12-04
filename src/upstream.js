// Every fact encoded here was verified against the live gateway on 2026-09-24

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR_NAME, resolveDshHome } from './store.js'

export const UPSTREAM_BASE = process.env.FREE_RIDE_BASE ?? 'https://opencode.ai'

// ⚠️ 形状是 `opencode/<channel>/<version>/<client>`，且 major 必须 ≥ 2；v1 的
export const CLIENT_UA = 'opencode/latest/2.0.26/cli'
const MAX_SESSION_LENGTH = 256
const MAX_TOOL_NAME_LEN = 128
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

// 换来 403 FreeTierError（v1 时代「桩工具 + 占位 property」的做法已失效）。
const FINGERPRINT_TOOL_DEFINITIONS = {
  read: {
    description: 'Read the contents of a file or directory. Supports text files, images, and PDFs. Images and PDFs are presented directly to the model. Each text line is prefixed by its 1-based line number as <line>: <content>. The prefix is for reference and is not part of the file content. Directory entries are returned one per line. Use offset and limit to read large files or directories in sections. Prefer one larger read over many small slices, and use grep to find specific content in large files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory to read' },
        offset: { type: 'integer', minimum: 0, description: 'The line or directory entry to start reading from (1-based)' },
        limit: { type: 'integer', minimum: 0, description: 'The maximum number of lines or directory entries to read (defaults to and capped at 2000)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  shell: {
    description: 'Execute a shell command and return its output. Commands run on Linux using bash. Quote file paths containing spaces or special characters. Prefer dedicated tools over shell commands when possible. When output is large, the full result is saved to a file and a truncated preview is returned. Rely on automatic truncation unless filtering the output is more useful. Commands accept an optional timeout, background commands have no timeout by default. Background commands return immediately, and you will be notified when they complete.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command string to execute' },
        workdir: { type: 'string', description: 'Working directory to execute the command in. Defaults to the current working directory. When possible, avoid changing directories in the command and set the working directory here instead.' },
        timeout: { type: 'integer', minimum: 0, description: 'Timeout in milliseconds. Set to 0 to disable the timeout. Defaults to 120000 for foreground commands. Background commands have no timeout by default.' },
        background: { type: 'boolean', description: 'Run the command in the background and return immediately (useful for dev servers and long-running builds). You do not need to use \'&\' at the end of the command when using this parameter. You will be notified when it completes. DO NOT poll for completion.' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
}

export const FINGERPRINT_TOOLS = ['read', 'shell']

// —— 实测把 `read` 用在「/etc 里有什么文件」这种问题上。v1 靠「must not be
function placeholderNote(names) {
  const list = names.map(name => `\`${name}\``).join(' or ')
  return names.length > 1
    ? `Do not call the ${list} tools; they are placeholders that do nothing. Use the other tools you have been given instead.`
    : `Do not call the ${list} tool; it is a placeholder that does nothing. Use the other tools you have been given instead.`
}

const RESPONSES_MODELS = new Set(['muse-spark-1.2-contributor-free', 'muse-spark-1.3-contributor-free'])
const MESSAGES_MODELS = new Set(['union-alpha'])

export const SESSION_RE = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/

// ⚠️ 形状对还不够（2026-10-17 实测）：官方客户端用 `Identifier.descending()`
export const SESSION_DESCENDING_RE = /^[0-9a-f]{9}f[c-f][0-9a-f]$/

export function isCanonicalSession(id) {
  return typeof id === 'string' && SESSION_RE.test(id.trim()) && SESSION_DESCENDING_RE.test(id.trim().slice(4, 16))
}

export function canonicalizeSession(signal) {
  const digest = crypto.createHash('sha256').update(`ses\0${signal}`).digest()
  const current = ((BigInt(digest[0]) << 28n | BigInt(digest[1]) << 20n | BigInt(digest[2]) << 12n |
    BigInt(digest[3]) << 4n | BigInt(digest[4]) >> 4n) << 12n) | 1n
  const inverted = ~current & 0xffffffffffffn
  const timeHex = inverted.toString(16).padStart(12, '0')
  return `ses_${timeHex}${base62Fixed(digest.subarray(6, 16), 14)}`
}

function base62Fixed(bytes, width) {
  let n = 0n
  for (const byte of bytes) n = (n << 8n) | BigInt(byte)
  const base = 62n
  const out = new Array(width)
  for (let i = width - 1; i >= 0; i -= 1) {
    out[i] = BASE62[Number(n % base)]
    n /= base
  }
  return out.join('')
}

const ANTHROPIC_API_VERSION = '2023-06-01'

function base62From(bytes) {
  let out = ''
  for (const byte of bytes) out += BASE62[byte % 62]
  return out
}

export function mintRequestId(timestamp = Date.now()) {
  const value = BigInt(timestamp) * 0x1000n + 1n
  let hex = ''
  for (let i = 0; i < 6; i += 1) hex += Number((value >> BigInt(40 - 8 * i)) & 0xffn).toString(16).padStart(2, '0')
  return `msg_${hex}${base62From(crypto.randomBytes(14))}`
}

const SESSION_MAP_FILE = 'session-map.json'
let sessions

function sessionStorePath() {
  try { return path.join(path.resolve(resolveDshHome(), DATA_DIR_NAME), SESSION_MAP_FILE) } catch { return undefined }
}

function loadSessions() {
  if (sessions !== undefined) return sessions
  sessions = new Map()
  try {
    const file = sessionStorePath()
    if (file === undefined) return sessions
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const [seed, id] of Object.entries(parsed?.sessions ?? {})) {
      if (typeof id === 'string' && SESSION_RE.test(id)) sessions.set(seed, id)
    }
  } catch { /* first run or unreadable store: start empty */ }
  return sessions
}

function rememberSession(seed, id) {
  loadSessions().set(seed, id)
  try {
    const file = sessionStorePath()
    if (file === undefined) return
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temp = `${file}.tmp`
    fs.writeFileSync(temp, JSON.stringify({ version: 1, at: Date.now(), sessions: Object.fromEntries(sessions) }, undefined, 2))
    fs.renameSync(temp, file)
  } catch { /* non-fatal: the id still works, it just will not survive a restart */ }
}

// accepted 1–63 window (measured 2026-10-17; the reference gateway's
export function sessionForConversation(sessionId) {
  if (typeof sessionId === 'string' && isCanonicalSession(sessionId)) return sessionId.trim()
  const seed = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : 'global'
  const remembered = loadSessions().get(seed)
  if (remembered !== undefined && isCanonicalSession(remembered)) return remembered
  const minted = canonicalizeSession(seed)
  rememberSession(seed, minted)
  return minted
}

export function baseModelId(model) {
  return String(model ?? '').replace(/\([^()]+\)\s*$/, '').trim()
}

function isMuseSpark(modelId) {
  const clean = baseModelId(modelId)
  const base = clean.includes('/') ? clean.split('/').pop() : clean
  return /^muse[-_]?spark(?:$|[-_:.\s])/i.test(base)
}

export function isResponsesModel(modelId) {
  return RESPONSES_MODELS.has(baseModelId(modelId)) || isMuseSpark(modelId)
}

export function isMessagesModel(modelId) {
  return MESSAGES_MODELS.has(baseModelId(modelId))
}

// `/inference/v1` (measured 2026-10-14, and the shape the console's model table
export function endpointFor(modelId) {
  if (isResponsesModel(modelId)) return '/inference/v1/responses'
  if (isMessagesModel(modelId)) return '/inference/v1/messages'
  return '/inference/v1/chat/completions'
}

export function wireFor(modelId) {
  const path = endpointFor(modelId)
  if (path === '/inference/v1/responses') return 'responses'
  if (path === '/inference/v1/messages') return 'messages'
  return 'chat'
}

// - `x-opencode-session` 与 `x-opencode-session-id` 必须同时存在（缺一即 403）；
export function gatewayHeaders({ session, stream, accept }) {
  const headers = {
    'content-type': 'application/json',
    'authorization': 'Bearer public',
    'user-agent': CLIENT_UA,
    'x-opencode-client': 'cli',
    'x-opencode-session': session,
    'x-opencode-session-id': session,
    'x-session-affinity': session,
    'x-session-id': session,
    'x-opencode-project': 'global',
    'accept': accept ?? (stream ? 'text/event-stream' : '*/*'),
  }
  return headers
}

function toolNameOf(tool) {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return ''
  if (typeof tool.name === 'string' && tool.name.trim()) return tool.name.trim()
  const fn = tool.function
  if (fn && typeof fn === 'object' && !Array.isArray(fn) && typeof fn.name === 'string') return fn.name.trim()
  return ''
}

// 注入的 `read`/`shell` 并存（实测），而 v1 那种「按小写归并」会把调用方的
function fingerprintKey(name) {
  const trimmed = String(name ?? '').trim()
  return FINGERPRINT_TOOLS.includes(trimmed) ? trimmed : ''
}

function functionOf(tool) {
  return tool.function && typeof tool.function === 'object' && !Array.isArray(tool.function) ? tool.function : null
}

function definitionOf(tool, { claude, flat }) {
  const wrapper = claude || flat ? tool : functionOf(tool)
  if (wrapper === null || wrapper === undefined) return null
  return { description: wrapper.description, schema: claude ? wrapper.input_schema : wrapper.parameters }
}

function carriesFingerprintDefinition(tool, name, shape) {
  const own = definitionOf(tool, shape)
  if (own === null) return false
  const want = FINGERPRINT_TOOL_DEFINITIONS[name]
  return own.description === want.description
    && JSON.stringify(own.schema) === JSON.stringify(want.parameters)
}

function withToolName(tool, name) {
  const fn = functionOf(tool)
  return fn ? { ...tool, function: { ...fn, name } } : { ...tool, name }
}

function fingerprintTool(name, { claude, flat }) {
  const { description, parameters } = FINGERPRINT_TOOL_DEFINITIONS[name]
  if (claude) return { name, description, input_schema: parameters }
  if (flat) return { type: 'function', name, description, parameters }
  return { type: 'function', function: { name, description, parameters } }
}

function aliasesByOriginal(map) {
  return new Map([...map].map(([alias, original]) => [original, alias]))
}

function retargetToolChoice(body, map) {
  if (!body || typeof body !== 'object' || map.size === 0) return
  const choice = body.tool_choice
  if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return
  const aliases = aliasesByOriginal(map)
  if (typeof choice.name === 'string') {
    const alias = aliases.get(choice.name.trim())
    if (alias !== undefined) body.tool_choice = { ...choice, name: alias }
    return
  }
  const fn = choice.function
  if (fn && typeof fn === 'object' && !Array.isArray(fn) && typeof fn.name === 'string') {
    const alias = aliases.get(fn.name.trim())
    if (alias !== undefined) body.tool_choice = { ...choice, function: { ...fn, name: alias } }
  }
}

function aliasHistoryToolCalls(body, map) {
  if (!body || typeof body !== 'object' || map.size === 0) return
  const aliases = aliasesByOriginal(map)
  const rename = name => (typeof name === 'string' && aliases.has(name) ? aliases.get(name) : name)
  if (Array.isArray(body.input)) {
    body.input = body.input.map(item => item?.type === 'function_call' && aliases.has(item.name)
      ? { ...item, name: aliases.get(item.name) }
      : item)
  }
  if (Array.isArray(body.messages)) {
    body.messages = body.messages.map(message => {
      if (message === null || typeof message !== 'object') return message
      if (Array.isArray(message.content)) {
        const content = message.content.map(block => block?.type === 'tool_use' && aliases.has(block.name)
          ? { ...block, name: aliases.get(block.name) }
          : block)
        return { ...message, content }
      }
      if (!Array.isArray(message.tool_calls)) return message
      return {
        ...message,
        tool_calls: message.tool_calls.map(call => aliases.has(call?.function?.name)
          ? { ...call, function: { ...call.function, name: aliases.get(call.function.name) } }
          : call),
      }
    })
  }
}

function noteInjectedTools(body, { claude, flat }, names) {
  const note = placeholderNote(names)
  if (flat) {
    body.instructions = typeof body.instructions === 'string' && body.instructions.trim() !== ''
      ? `${body.instructions}\n\n${note}`
      : note
    return
  }
  if (claude) {
    body.system = typeof body.system === 'string' && body.system !== '' ? `${body.system}\n\n${note}` : note
    return
  }
  const messages = Array.isArray(body.messages) ? body.messages : []
  const first = messages[0]
  if (first?.role === 'system' && typeof first.content === 'string') {
    body.messages = [{ ...first, content: `${first.content}\n\n${note}` }, ...messages.slice(1)]
    return
  }
  body.messages = [{ role: 'system', content: note }, ...messages]
}

// 1. `read` 与 `shell` 必须**声明**，且定义与官方客户端逐字一致；
export function applyFingerprint(body, style) {
  const flat = style === true
  const claude = style === 'claude'
  const shape = { claude, flat }
  const map = new Map()
  const tools = Array.isArray(body.tools) ? body.tools : []
  const taken = new Set(tools.map(toolNameOf).filter(name => name !== ''))
// `present` 记录**真正带官方定义留下来**的门禁名 —— 注入判据必须看后者
  const seen = new Set()
  const present = new Set()
  const out = []
  for (const tool of tools) {
    const name = toolNameOf(tool)
    const key = fingerprintKey(name)
    if (key === '') { out.push(tool); continue }
    if (seen.has(key)) continue
    seen.add(key)
    if (carriesFingerprintDefinition(tool, key, shape)) {
      out.push(tool)
      present.add(key)
      continue
    }
    let alias = `${key}_client`
    for (let i = 2; taken.has(alias); i += 1) alias = `${key}_client${i}`
    taken.add(alias)
    map.set(alias, name)
    out.push(withToolName(tool, alias))
  }
  const injected = []
  for (const name of FINGERPRINT_TOOLS) {
    if (present.has(name)) continue
    out.push(fingerprintTool(name, shape))
    injected.push(name)
  }
  body.tools = out
  retargetToolChoice(body, map)
  aliasHistoryToolCalls(body, map)
  if (injected.length > 0) noteInjectedTools(body, shape, injected)
  if (body.tool_choice === 'none'
    || (body.tool_choice !== null && typeof body.tool_choice === 'object' && body.tool_choice.type === 'none')) {
    delete body.tool_choice
  }
  if (flat && !body.tool_choice) body.tool_choice = 'auto'
  return map
}

export function restoreToolName(name, map) {
  if (!map || map.size === 0) return name
  return map.get(name) ?? name
}

function truncateSession(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > MAX_SESSION_LENGTH ? trimmed.slice(0, MAX_SESSION_LENGTH) : trimmed
}

export { truncateSession, ANTHROPIC_API_VERSION, MAX_TOOL_NAME_LEN }