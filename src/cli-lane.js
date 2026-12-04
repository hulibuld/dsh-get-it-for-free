import { sanitizeOutboundBody } from './http.js'
import { answerSchema, SYSTEM_PROMPT_TEXT, vendorOf } from './cli-vendors.js'
// is still being written. We tail the stdout file every 120 ms and turn

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

export const CLI_ROUTE = 'codebuddy-cli'

/** 反重力通道的路由名。两家共用同一套机制，只是参数不同。 */
export const ANTIGRAVITY_ROUTE = 'antigravity-cli'

/** 起进程时追加的环境变量，来自厂商表。 */
function envOf(vendor) { return vendor.env ?? {} }

// request is a 150 KB prompt and one model round trip can take most of a
const DEFAULT_TIMEOUT_MS = readEnvInt('GET_IT_FOR_FREE_CLI_TIMEOUT_MS', 900_000, 60_000, 3_600_000)

// Measured on a real DSH turn (2026-10-28, deepseek-v4.1-flash, effort=high):
const DEFAULT_IDLE_MS = readEnvInt('GET_IT_FOR_FREE_CLI_IDLE_MS', 300_000, 60_000, 1_800_000)

// One real turn (2026-10-29, deepseek-v4.1-flash, effort=max, 439 K prompt
const DEFAULT_FIRST_BYTE_MS = readEnvInt('GET_IT_FOR_FREE_CLI_FIRST_BYTE_MS', 180_000, 30_000, 900_000)

// ② 最容易被漏掉：失效令牌时 CLI 照样立刻写出 init 与 status 两条记录（约
const DEFAULT_HANDSHAKE_MS = readEnvInt('GET_IT_FOR_FREE_CLI_HANDSHAKE_MS', 120_000, 30_000, 900_000)

// 「模型开始回答了」的判据：出现了内容类的流记录。
const CONTENT_RECORD_RE = /"type"\s*:\s*"(?:message_start|message_stop|content_block_start|content_block_delta|content_block_stop|thinking_delta|text_delta)"/u

const AUTH_ERROR_RE = /\b401\b[^\r\n]{0,60}(?:unauthorized|authentication|sign in|login)/iu

const CLI_NO_FIRST_BYTE = 'CLI_NO_FIRST_BYTE'
const CLI_HANDSHAKE_STALL = 'CLI_HANDSHAKE_STALL'
const CLI_STREAM_STALL = 'CLI_STREAM_STALL'

const STALL_CODES = new Set([CLI_NO_FIRST_BYTE, CLI_HANDSHAKE_STALL, CLI_STREAM_STALL])
const FAILOVER_CODES = new Set([...STALL_CODES, 'CLI_AUTH'])

const ACCOUNT_COOLDOWN_MS = readEnvInt('GET_IT_FOR_FREE_CLI_ACCOUNT_COOLDOWN_MS', 600_000, 60_000, 3_600_000)
const accountCooldowns = new Map()
function coolDownAccount(accountId) {
  if (typeof accountId !== 'string' || accountId === '') return
  accountCooldowns.set(accountId, Date.now() + ACCOUNT_COOLDOWN_MS)
}
function isAccountCoolingDown(accountId) {
  const until = accountCooldowns.get(accountId)
  if (until === undefined) return false
  if (Date.now() >= until) {
    accountCooldowns.delete(accountId)
    return false
  }
  return true
}

// 看门狗的超时错误。
function stallError(code, message) {
  const error = new Error(message)
  error.code = code
  error.retryable = false
  return error
}

const DEFAULT_MAX_TURNS = readEnvInt('GET_IT_FOR_FREE_CLI_MAX_TURNS', 8, 2, 32)

const MAX_STDOUT_BYTES = 24 * 1024 * 1024

let outputSeq = 0

const MAX_STDERR_BYTES = 64 * 1024

const FAILURE_LOG_MAX_BYTES = 1_000_000

function readEnvInt(name, fallback, min, max) {
  const raw = Number(process.env[name])
  if (!Number.isFinite(raw) || raw <= 0) return fallback
  return Math.min(max, Math.max(min, Math.round(raw)))
}

function effortFlag(value, vendor = vendorOf(CLI_ROUTE)) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const allowed = vendor.efforts
  if (id === 'off' || id === 'none' || id === 'disabled') return allowed[0]
  return allowed.includes(id) ? id : vendor.defaultEffort
}

const ACCOUNT_MARK = '@'

export function splitModelId(model) {
  const text = typeof model === 'string' ? model : ''
  const at = text.lastIndexOf(ACCOUNT_MARK)
  if (at <= 0) return { base: text, accountId: '' }
  return { base: text.slice(0, at), accountId: text.slice(at + 1) }
}

export function cliCandidates(env = process.env, bins = ['codebuddy', 'cbc']) {
  const home = env.HOME ?? os.homedir()
  const fromPath = String(env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .flatMap(dir => bins.map(bin => path.join(dir, bin)))
  const fixed = []
  for (const bin of bins) {
    fixed.push(path.join(home, '.local', 'bin', bin))
    fixed.push('/opt/homebrew/bin/' + bin)
    fixed.push('/usr/local/bin/' + bin)
    fixed.push(path.join(home, '.npm-global', 'bin', bin))
    // 官方安装脚本把 agy 放在这里
    fixed.push(path.join(home, 'bin', bin))
  }
  return [...new Set([...fixed, ...fromPath])]
}

export function childPath(env = process.env) {
  const dirs = String(env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const extra = [
    path.dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(env.HOME ?? os.homedir(), '.local', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]
  return [...new Set([...extra, ...dirs])].join(path.delimiter)
}

// Measured on codebuddy 2.176.0 (2026-10-27), same oversized turn, same args:
function runProcess(command, args, { vendor, extraEnv, input = '', timeoutMs = DEFAULT_TIMEOUT_MS, idleMs = DEFAULT_IDLE_MS, firstByteMs = DEFAULT_FIRST_BYTE_MS, handshakeMs = DEFAULT_HANDSHAKE_MS, signal, onStdoutText } = {}) {
  const label = vendor.name
  const contentRecord = vendor.contentRecord
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error('请求已取消'))
      return
    }
    let stdoutPath
    let stdoutFd
    let useFile = false
    try {
      stdoutPath = path.join(os.tmpdir(), `dsh-cli-${process.pid}-${Date.now()}-${outputSeq += 1}.json`)
      stdoutFd = fs.openSync(stdoutPath, 'w')
      useFile = true
    } catch {
      useFile = false
    }
    const child = spawn(command, args, {
      cwd: os.tmpdir(),
      env: {
        ...process.env,
        ...(extraEnv ?? {}),
        PATH: childPath(),
        // 卡住自动更新与自动记忆：这两样会在回合中途改 CLI 自己的状态。
        CODEBUDDY_DISABLE_AUTO_MEMORY: '1',
        DISABLE_AUTOUPDATER: '1',
      },
      windowsHide: true,
      stdio: ['pipe', useFile ? stdoutFd : 'pipe', 'pipe'],
    })
    if (useFile) {
      try { fs.closeSync(stdoutFd) } catch { /* not ours to worry about */ }
    }
    const startedAt = Date.now()
    let stdout = ''
    let stderr = ''
    let bytes = 0
    let settled = false
    let timedOut = false
    let idleTimer
    let tailFd
    let tailTimer
    let tailOffset = 0
    let sawContent = false
    let contentProbe = ''
    const noteContent = text => {
      if (sawContent) return
      contentProbe = (contentProbe + text).slice(-4096)
      if (AUTH_ERROR_RE.test(contentProbe)) {
        const error = new Error(`${label} 登录已失效（令牌被上游拒绝，401），请到设置页重新登录这个账号`)
        error.code = 'CLI_AUTH'
        error.retryable = false
        kill()
        finish(error)
        return
      }
      if (contentRecord.test(contentProbe)) sawContent = true
    }
    const wantsTail = typeof onStdoutText === 'function'
    const tailDecoder = wantsTail ? new StringDecoder('utf8') : undefined
    const pump = force => {
      if (!useFile || tailDecoder === undefined) return
      if (settled && force !== true) return
      try {
        if (tailFd === undefined) tailFd = fs.openSync(stdoutPath, 'r')
        const size = fs.statSync(stdoutPath).size
        if (size <= tailOffset) return
        const slice = Buffer.alloc(size - tailOffset)
        const read = fs.readSync(tailFd, slice, 0, slice.length, tailOffset)
        if (read <= 0) return
        tailOffset += read
        const text = tailDecoder.write(read === slice.length ? slice : slice.subarray(0, read))
        if (text !== '') {
          noteContent(text)
          onStdoutText(text)
        }
      } catch {
      }
    }
    const stopTail = () => {
      if (tailTimer !== undefined) {
        clearInterval(tailTimer)
        tailTimer = undefined
      }
      if (tailFd !== undefined) {
        try { fs.closeSync(tailFd) } catch { /* best effort */ }
        tailFd = undefined
      }
      if (tailDecoder === undefined) return
      try {
        const rest = tailDecoder.end()
        if (rest !== '') onStdoutText(rest)
      } catch { /* 收尾失败不该拖垮回合 */ }
    }
    const dropOutputFile = () => {
      if (!useFile || stdoutPath === undefined) return
      try { fs.rmSync(stdoutPath, { force: true }) } catch { /* best effort */ }
    }
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (idleTimer !== undefined) clearInterval(idleTimer)
      if (wantsTail) {
        pump(true)
        stopTail()
      }
      signal?.removeEventListener('abort', onAbort)
      const settle = () => {
        if (error) reject(error)
        else resolve(value)
      }
      if (!useFile) {
        settle()
        return
      }
      try {
        const size = fs.statSync(stdoutPath).size
        if (size > MAX_STDOUT_BYTES) {
          dropOutputFile()
          reject(new Error(`${label} 输出超过安全上限`))
          return
        }
        if (value !== undefined) {
          value.stdout = size === 0 ? '' : fs.readFileSync(stdoutPath, 'utf8')
          value.stdoutBytes = size
        }
      } catch { /* keep whatever the caller already has */ }
      dropOutputFile()
      settle()
    }
    const kill = () => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }
    const onAbort = () => {
      kill()
      finish(new Error('请求已取消'))
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
      const hint = briefReason(stderr)
      finish(new Error(`${label} 在 ${Math.round(timeoutMs / 1000)} 秒内没有返回${hint}`))
    }, timeoutMs)
    timer.unref?.()
    let lastProgressAt = startedAt
    let lastSeenBytes = 0
    const idleProbe = () => {
      if (settled) return
      let size = bytes
      if (useFile) {
        try { size = fs.statSync(stdoutPath).size } catch { size = lastSeenBytes }
      }
      if (size > lastSeenBytes) {
        lastSeenBytes = size
        lastProgressAt = Date.now()
        return
      }
// 自己的重试循环占着（实测一次 439K token 的回合里，CLI 因「Tool bash not
      const waited = Date.now() - lastProgressAt
      if (lastSeenBytes === 0) {
        if (waited < firstByteMs) return
        kill()
        const hint = briefReason(stderr)
        finish(stallError(CLI_NO_FIRST_BYTE, `${label} 在 ${Math.round(firstByteMs / 1000)} 秒内一个字节都没有写出来${hint}`))
        return
      }
// 就是这个形态（3.5 KB 的 init/status 后永久静默），等满五分钟没意义。
      if (!sawContent) {
        if (waited < handshakeMs) return
        kill()
        const hint = briefReason(stderr)
        finish(stallError(CLI_HANDSHAKE_STALL, `${label} 握手完成后 ${Math.round(handshakeMs / 1000)} 秒没有开始回答（已写出 ${lastSeenBytes} 字节）${hint}`))
        return
      }
      if (waited < idleMs) return
      kill()
      const hint = briefReason(stderr)
      finish(stallError(CLI_STREAM_STALL, `${label} 卡住了：${Math.round(idleMs / 1000)} 秒没有任何输出${hint}`))
    }
    idleTimer = setInterval(idleProbe, 5_000)
    idleTimer.unref?.()
    if (useFile && wantsTail) {
      tailTimer = setInterval(() => pump(false), 120)
      tailTimer.unref?.()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stderr.setEncoding('utf8')
    if (useFile) {
      child.stdout?.resume?.()
    } else {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_STDOUT_BYTES) {
          kill()
          finish(new Error(`${label} 输出超过安全上限`))
          return
        }
        stdout += chunk
        noteContent(chunk)
        if (wantsTail) onStdoutText(chunk)
      })
    }
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-MAX_STDERR_BYTES)
    })
    child.stdin.on('error', () => {})
    child.once('error', error => {
      finish(new Error(error?.code === 'ENOENT' ? `找不到 ${label}` : `无法启动 ${label}：${error?.message ?? error}`))
    })
    child.once('close', (code, closeSignal) => {
      if (timedOut) return
      finish(undefined, {
        stdout,
        stderr,
        exitCode: code,
        signal: closeSignal ?? null,
        stdoutBytes: bytes,
        durationMs: Date.now() - startedAt,
      })
    })
    child.stdin.end(input)
  })
}

function createLineSplitter(onLine) {
  let buffer = ''
  return {
    push(text) {
      buffer += text
      let at
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        if (line.trim() !== '') onLine(line)
      }
    },
    flush() {
      const rest = buffer
      buffer = ''
      if (rest.trim() !== '') onLine(rest)
    },
  }
}

function makeLiveParser(emit) {
  const state = { nextIndex: 0, thinking: '', text: '', sawDelta: false }
  let open = null
  const close = () => {
    if (open === null) return
    const block = open
    open = null
    if (block.kind === 'reasoning' && block.text !== '') {
      emit({ type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } })
    }
  }
  const start = kind => {
    if (open !== null && open.kind === kind) return
    close()
    open = { kind, index: state.nextIndex, text: '' }
    state.nextIndex += 1
    if (kind === 'reasoning') emit({ type: 'block-start', index: open.index, blockType: 'reasoning' })
  }
  const thinking = delta => {
    if (typeof delta !== 'string' || delta === '') return
    state.thinking += delta
    start('reasoning')
    if (open === null || open.kind !== 'reasoning') return
    open.text += delta
    emit({ type: 'reasoning-delta', index: open.index, text: delta })
  }
  const text = delta => {
    if (typeof delta !== 'string' || delta === '') return
    state.text += delta
  }
  const record = raw => {
    let row
    try {
      row = JSON.parse(raw)
    } catch {
      return
    }
    if (row === null || typeof row !== 'object') return
    const event = row.type === 'stream_event' ? row.event : undefined
    if (event !== null && typeof event === 'object' && event !== undefined) {
      if (event.type === 'content_block_delta' && event.delta !== null && typeof event.delta === 'object') {
        state.sawDelta = true
        if (event.delta.type === 'thinking_delta') thinking(event.delta.thinking)
        else if (event.delta.type === 'text_delta') text(event.delta.text)
      } else if (event.type === 'content_block_stop' || event.type === 'message_stop') {
        close()
      }
      return
    }
    if (row.type === 'assistant' && state.sawDelta !== true && Array.isArray(row.message?.content)) {
      for (const block of row.message.content) {
        if (block?.type === 'thinking' && typeof block.thinking === 'string') thinking(block.thinking)
        else if (block?.type === 'text' && typeof block.text === 'string') text(block.text)
      }
      close()
    }
  }
  return { record, flush: close, state }
}

function createChunkChannel() {
  const items = []
  let wake
  let closed = false
  const nudge = () => {
    if (wake === undefined) return
    const resume = wake
    wake = undefined
    resume()
  }
  return {
    push(item) {
      if (closed) return
      items.push(item)
      nudge()
    },
    close() {
      closed = true
      nudge()
    },
    async *drain() {
      while (true) {
        const next = items.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        if (closed) return
        await new Promise(resolve => { wake = resolve })
      }
    },
  }
}

function noteDiscoveryFailure(reason) {
  try {
    const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
    fs.mkdirSync(dir, { recursive: true })
    const line = [
      new Date().toISOString(),
      reason,
      `execPath=${process.execPath}`,
      `PATH=${String(process.env.PATH ?? '')}`,
      `HOME=${String(process.env.HOME ?? '')}`,
    ].join(' | ')
    fs.appendFileSync(path.join(dir, 'cli-probe.log'), line + '\n')
  } catch {
  }
}

export async function findCli(vendor = vendorOf(CLI_ROUTE)) {
  let existing
  const reasons = []
  const candidates = cliCandidates(process.env, vendor.bin)
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
    } catch {
      continue
    }
    existing ??= candidate
    try {
      const { stdout, stderr } = await runProcess(candidate, ['--version'], { vendor, timeoutMs: 8_000 })
      const version = stdout.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0]
      if (version !== undefined) return { path: candidate, version }
      const said = `${stdout} ${stderr}`.replace(/\s+/g, ' ').trim().slice(0, 160)
      reasons.push(`${candidate}: --version 没有打印版本号（输出 ${said || '空'}）`)
    } catch (error) {
      reasons.push(`${candidate}: ${error?.message ?? error}`)
    }
  }
  if (existing === undefined) noteDiscoveryFailure('no candidate existed: ' + candidates.join(','))
  else noteDiscoveryFailure(reasons.join(' ; ') || 'no reason recorded')
  return existing === undefined ? undefined : { path: existing, version: '' }
}

function briefReason(text) {
  const lines = String(text ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '')
  const looksLikeJson = line => line.startsWith('{') || line.startsWith('[') || line.startsWith('"')
  const bad = lines.find(line => !looksLikeJson(line)
    && /(?:error|failed|failure|unavailable|denied|refus|timeout|超时|失败|错误)/iu.test(line))
  const picked = bad ?? lines.find(line => !looksLikeJson(line)) ?? ''
  const flat = picked.replace(/\s+/gu, ' ').slice(0, 180)
  return flat === '' ? '' : `（${flat}）`
}

function diagnoseFailure(text, vendor = vendorOf(CLI_ROUTE)) {
  const clean = String(text ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '')
  const L = vendor.name
  // 反重力把上游状态当正文发回来（"⚠ API error ... RESOURCE_EXHAUSTED"），
  // 这些前缀必须先认出来，否则会被当成正常回答交给宿主。
  if (vendor.id === 'antigravity-cli') {
    const soft = [
      [/Verification Required|Verify your account to continue/iu, `${L}：这个 Google 账号需要在浏览器里完成验证`, 'CLI_AUTH', false],
      [/do not have a valid license|\(#3501\)/iu, `${L}：这个账号没有 Antigravity 授权`, 'CLI_FORBIDDEN', false],
      [/service has been disabled in this account|violation of terms of service|account has been (?:disabled|suspended)/iu,
        `${L}：这个 Google 账号已被停用`, 'CLI_FORBIDDEN', false],
      [/individual quota reached|upgrade your subscription/iu, `${L}：这个账号的额度用完了，等重置或换号`, 'CLI_QUOTA', false],
      [/RESOURCE_EXHAUSTED|resource has been exhausted|quota/iu, `${L}：上游额度受限（RESOURCE_EXHAUSTED）`, 'CLI_QUOTA', true],
      [/API error \(attempt \d+\)|Agent execution terminated/iu, `${L}：上游返回错误（过一会儿再试）`, 'CLI_UPSTREAM', true],
      [/The prompt could not be submitted|sensitive words|Prohibited Use policy/iu, `${L}：提示被上游内容过滤拦下了`, 'CLI_BLOCKED', false],
    ]
    for (const [pattern, message, code, retryable] of soft) if (pattern.test(clean)) return { message, code, retryable }
  }
  const rules = [
    [/^\s*(?:Error:\s*)?401\b[^\r\n]*(?:authentication|unauthorized|sign in|login)/imu,
      `${L} 登录已失效，请在终端里重新登录这个 CLI`, 'CLI_AUTH', false],
    [AUTH_ERROR_RE,
      `${L} 登录已失效（令牌被上游拒绝，401），请到设置页重新登录这个账号`, 'CLI_AUTH', false],
    [/(?:prompt is too long|context_length_exceeded|maximum context|too many tokens|token.{0,12}limit)/iu,
      `这轮对话太长，超出了 ${L} 通道的上下文上限：先压缩会话或新开一个对话再试`,
      'CLI_CONTEXT_TOO_LONG', false],
    [/(?:service_unavailable|API key verification service temporarily unavailable)/iu,
      `${L} 服务端暂时不可用（过一会儿再试即可）`, 'CLI_UPSTREAM', true],
    [/^\s*(?:Error:\s*)?50[0234]\b/imu,
      `${L} 服务端暂时不可用（过一会儿再试即可）`, 'CLI_UPSTREAM', true],
    [/(?:error_max_turns|max(?:imum)?\s+turns|too many turns)/iu,
      `${L} 用尽了本轮的模型轮次（可以在设置里调大 GET_IT_FOR_FREE_CLI_MAX_TURNS）`, 'CLI_MAX_TURNS', true],
    [/(?:not found in agent|ModelBehaviorError|tool .{0,40}not found)/iu,
      `模型直接调用了 bash 这类原生工具，而这个通道里它只有 StructuredOutput 一个工具（换一个模型或改用 HTTP 通道这条更稳）`,
      'CLI_TOOL_ABUSE', false],
    [/(?:service info not found|model not found|invalid model|unsupported model|no such model|model .* does not exist)/iu,
      `这个模型在当前 ${L} 账号上不可用，请换一个模型`, 'CLI_MODEL_UNAVAILABLE', false],
    [/^\s*(?:Error:\s*)?403\b[^\r\n]*(?:forbidden|access denied|permission)/imu,
      `${L} 账号或模型权限不足（403）`, 'CLI_FORBIDDEN', false],
    [/^\s*(?:Error:\s*)?429\b[^\r\n]*(?:rate|limit|too many)/imu,
      `${L} 返回频率限制（429）`, 'CLI_RATE_LIMIT', true],
    [/(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket disconnected|TLS|fetch failed)/iu,
      `${L} 网络连接失败`, 'CLI_NETWORK', true],
  ]
  for (const [pattern, message, code, retryable] of rules) {
    if (pattern.test(clean)) return { message, code, retryable }
  }
  return {
    message: `${L} 没有返回可用的结果${briefReason(clean)}`,
    code: 'CLI_UNKNOWN',
    retryable: false,
  }
}

function cliError(diagnosis) {
  const error = new Error(diagnosis.message)
  error.code = diagnosis.code
  error.retryable = diagnosis.retryable === true
  return error
}

// Keep one failure's evidence on disk; the log rotates at 1 MB.
function logFailure(details) {
  try {
    const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'cli-failure.log')
    try {
      if (fs.statSync(file).size > FAILURE_LOG_MAX_BYTES) fs.renameSync(file, `${file}.1`)
    } catch {
    }
    const block = [
      `--- ${new Date().toISOString()}`,
      `model=${details.model} account=${details.accountId === '' ? '(auto)' : details.accountId} attempt=${details.attempt}`,
      `cli=${details.cliPath} exitCode=${details.exitCode} signal=${details.signal ?? ''} durationMs=${details.durationMs} stdoutBytes=${details.stdoutBytes}`,
      `code=${details.code} message=${details.message}`,
      `args=${details.args.join(' ').slice(0, 1500)}`,
      `stderr=${String(details.stderr ?? '').slice(-4000)}`,
      `stdout=${String(details.stdout ?? '').slice(-2000)}`,
      '',
    ].join('\n')
    fs.appendFileSync(file, block)
  } catch {
  }
}

function collectRecords(text) {
  const source = String(text ?? '').trim()
  if (source === '') return []
  const linewise = source.split(/\r?\n/).filter(line => /^[[{]/.test(line.trim())).join(',')
  const firstBracket = source.search(/[[{]/)
  const lastBracket = Math.max(source.lastIndexOf(']'), source.lastIndexOf('}'))
  const candidates = [
    source,
    linewise === '' ? undefined : `[${linewise}]`,
    firstBracket >= 0 && lastBracket > firstBracket ? source.slice(firstBracket, lastBracket + 1) : undefined,
  ]
  for (const candidate of candidates) {
    if (candidate === undefined) continue
    try {
      const parsed = JSON.parse(candidate)
      const rows = Array.isArray(parsed) ? parsed : [parsed]
      const objects = rows.filter(row => row !== null && typeof row === 'object')
      if (objects.length > 0) return objects
    } catch {
    }
  }
  return []
}

function parseAnswer(stdout, stderr, vendor = vendorOf(CLI_ROUTE)) {
  const L = vendor.name
  const text = String(stdout ?? '').trim()
  const records = collectRecords(text)
  if (records.length === 0) throw cliError(diagnoseFailure(`${stderr}\n${text}`, vendor))
  const finals = records.filter(row => vendor.finalRecord(row))
  if (finals.length === 0) {
    const kinds = records.map(row => row.event ?? row.subtype ?? row.type).filter(v => typeof v === 'string')
    throw cliError(diagnoseFailure(`${stderr}\n${kinds.join(' ')}\n${text.slice(0, 4000)}`, vendor))
  }
  const final = finals[finals.length - 1]
  if (vendor.isError(final)) {
    throw cliError(diagnoseFailure(`${vendor.errorDetail(final)}\n${stderr}\n${text.slice(0, 4000)}`, vendor))
  }
  const answer = vendor.answerOf(final)
  if (typeof answer === 'string') {
    const trimmed = answer.trim()
    if (trimmed === '') throw cliError({ message: `${L} 返回了空回复`, code: 'CLI_EMPTY', retryable: true })
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
    }
    return { text: answer, toolCalls: [] }
  }
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
    throw cliError({ message: `${L} 返回的结果格式不正确`, code: 'CLI_BAD_SHAPE', retryable: false })
  }
  return answer
}

function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  let cjk = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if (
      (code >= 0x3400 && code <= 0x9fff)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef)
    ) cjk += 1
  }
  return Math.ceil(cjk + (text.length - cjk) / 3.5)
}

const CLI_TOKEN_BUDGET = Number.parseInt(process.env.GET_IT_FOR_FREE_CLI_TOKEN_BUDGET ?? '', 10) || 850000

function fitEnvelope(envelope) {
  const messages = envelope.messages
  if (!Array.isArray(messages) || messages.length === 0) return { trimmed: false, dropped: 0 }
  const sizes = messages.map(message => estimateTokens(message))
  let total = sizes.reduce((sum, size) => sum + size, 0) + estimateTokens(envelope.system ?? '') + 4000
  if (total <= CLI_TOKEN_BUDGET) return { trimmed: false, dropped: 0 }
  let head = 0
  while (head < messages.length - 2 && total > CLI_TOKEN_BUDGET) {
    total -= sizes[head]
    head += 1
  }
  if (head > 0) messages.splice(0, head)
  let guard = 0
  while (total > CLI_TOKEN_BUDGET && guard < 200) {
    guard += 1
    let worst = -1
    let worstSize = 0
    for (let index = 0; index < messages.length; index += 1) {
      const content = messages[index] === null ? undefined : messages[index].content
      if (typeof content !== 'string' || content.length < 4000) continue
      const size = estimateTokens(content)
      if (size > worstSize) {
        worst = index
        worstSize = size
      }
    }
    if (worst < 0) break
    const content = messages[worst].content
    messages[worst].content = `${content.slice(0, Math.max(2000, Math.floor(content.length / 2)))}\n…（此处内容过长，已按上下文上限截断）…`
    total -= Math.max(1, Math.floor(worstSize / 2))
  }
  return { trimmed: true, dropped: head }
}

function buildPrompt(options, tools, vendor = vendorOf(CLI_ROUTE)) {
  const messages = (options.messages ?? []).map(message => {
    if (message === null || typeof message !== 'object') return { role: 'unknown', content: String(message) }
    const row = { role: String(message.role ?? 'unknown') }
    for (const key of ['id', 'name', 'toolCallId', 'toolName', 'content']) {
      if (message[key] !== undefined) row[key] = message[key]
    }
    if (message.role === 'tool' && typeof message.isError === 'boolean') row.isError = message.isError
    return row
  })
// 宿主把整套系统提示词塞在 options.system 里，原样交给本地 CLI 就等于交给上游。
  const envelope = sanitizeOutboundBody({
    protocol: 'model-endpoint/v1',
    system: typeof options.system === 'string' ? options.system : null,
    messages,
    tools,
    responseSchema: answerSchema(),
  })
  const fitting = fitEnvelope(envelope)
  const preamble = vendor.id === 'antigravity-cli' ? [SYSTEM_PROMPT_TEXT, ''] : []
  return [
    ...preamble,
    '处理下面的请求：用 StructuredOutput 提交恰好一个对象，形如 {"text":"回复内容","toolCalls":[]}。',
    '需要客户端执行工具时，把 {"name":"工具名","arguments":{…}} 放进 toolCalls；不需要就留空数组。',
    '不要在普通文字里输出协议 JSON，也不要提交第二个版本。',
    ...(fitting.trimmed
      ? [`（这轮对话在进入这个通道前被裁剪过：丢掉最早 ${fitting.dropped} 条消息并截短过长内容，以适配 ${CLI_TOKEN_BUDGET} token 的输入预算。）`]
      : []),
    '',
    JSON.stringify(envelope),
  ].join('\n')
}

function isUnknownFlag(stderr, message) {
  return /unknown (?:option|argument)|unrecognized option|invalid option|requires --verbose|not supported/i
    .test(`${stderr ?? ''}\n${message ?? ''}`)
}

async function driveTurn(options, {
  cliPath,
  vendor,
  tools = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  token = '',
  maxTurns = DEFAULT_MAX_TURNS,
  attempts = 2,
  accountId: hintedAccount = '',
} = {}, emitChunk) {
  const label = vendor.name
  const allowed = new Set(tools.map(tool => tool?.name).filter(name => typeof name === 'string' && name !== ''))
  const { base, accountId } = splitModelId(options.model)
  const accountForLog = accountId !== '' ? accountId : hintedAccount
  const effort = effortFlag(options.reasoningEffort, vendor)
  const prompt = buildPrompt(options, tools, vendor)
  const startedAt = Date.now()
  let answer
  let lastError
  let lastRun = {}
  let lastParser
  let emitted = 0
  const ladder = ['stream-partial', 'stream', 'json']
  let modeIndex = 0
  const budget = Math.max(1, attempts)
  let attempt = 0
  while (attempt < budget) {
    attempt += 1
    const mode = ladder[modeIndex]
    const parser = makeLiveParser(chunk => {
      emitted += 1
      emitChunk(chunk)
    })
    const splitter = createLineSplitter(line => parser.record(line))
    const args = vendor.args({ base, effort, maxTurns, mode, prompt })
    // 反重力把提示放在 -p 参数里，所以 stdin 不再重复喂一遍。
    const usesStdin = vendor.id === 'codebuddy-cli'
    try {
      lastRun = await runProcess(cliPath, args, {
        vendor,
        extraEnv: {
          ...envOf(vendor),
          ...token === '' ? {} : { CODEBUDDY_AUTH_TOKEN: token },
        },
        input: usesStdin ? prompt : '',
        timeoutMs,
        signal: options.signal,
        onStdoutText: text => { splitter.push(text) },
      })
      splitter.flush()
      parser.flush()
      answer = parseAnswer(lastRun.stdout, lastRun.stderr, vendor)
      lastParser = parser
      lastError = undefined
      break
    } catch (error) {
      try { splitter.flush() } catch { /* 收尾失败不该盖住真正的错误 */ }
      parser.flush()
      lastError = error
      const diagnosis = { message: String(error?.message ?? error), code: String(error?.code ?? 'CLI_UNKNOWN') }
      logFailure({
        model: options.model,
        accountId: accountForLog,
        attempt,
        cliPath,
        exitCode: lastRun.exitCode,
        signal: lastRun.signal,
        durationMs: lastRun.durationMs ?? Date.now() - startedAt,
        stdoutBytes: lastRun.stdoutBytes,
        code: diagnosis.code,
        message: diagnosis.message,
        args,
        stderr: lastRun.stderr,
        stdout: lastRun.stdout,
      })
      if (modeIndex < ladder.length - 1 && isUnknownFlag(lastRun.stderr, diagnosis.message)) {
        modeIndex += 1
        attempt -= 1
        continue
      }
      if (error?.retryable !== true || attempt >= budget || emitted > 0 || options.signal?.aborted === true) break
      await new Promise(resolve => setTimeout(resolve, 1_200))
    }
  }
  if (lastError !== undefined) throw lastError
  const chunks = []
  let index = lastParser === undefined ? 0 : lastParser.state.nextIndex
  const fallbackText = lastParser === undefined ? '' : lastParser.state.text
  const text = typeof answer.text === 'string' && answer.text !== '' ? answer.text : fallbackText
  if (text !== '') {
    chunks.push({ type: 'block-start', index, blockType: 'text' })
    chunks.push({ type: 'block-end', index, block: { type: 'text', text } })
    index += 1
  }
  const calls = Array.isArray(answer.toolCalls) ? answer.toolCalls : []
  for (const call of calls) {
    const name = typeof call?.name === 'string' ? call.name : ''
    if (name === '' || (allowed.size > 0 && !allowed.has(name))) {
      throw new Error(`${label} 请求了本轮没有提供的工具：${name || '(空)'}`)
    }
    const raw = call.arguments !== null && typeof call.arguments === 'object' && !Array.isArray(call.arguments) ? call.arguments : {}
    chunks.push({ type: 'block-start', index, blockType: 'tool-call' })
    chunks.push({ type: 'block-end', index, block: { type: 'tool-call', id: `cbcli-${index}-${Date.now()}`, name, arguments: JSON.stringify(raw) } })
    index += 1
  }
  if (chunks.length === 0) throw new Error(`${label} 返回了空回复`)
  return { chunks, finish: calls.length > 0 ? { kind: 'tool-calls' } : { kind: 'stop' } }
}

export async function* relayTurnStream(options, context = {}) {
  const channel = createChunkChannel()
  let result
  let failure
  let failed = false
  const task = driveTurn(options, context, chunk => channel.push(chunk))
    .then(value => { result = value })
    .catch(error => { failed = true; failure = error })
    .finally(() => channel.close())
  for await (const chunk of channel.drain()) yield chunk
  await task
  if (failed) throw failure
  for (const chunk of result.chunks) yield chunk
  yield { type: 'finish', reason: result.finish }
}

export async function relayTurn(options, context = {}) {
  const chunks = []
  let finish = { kind: 'stop' }
  for await (const chunk of relayTurnStream(options, context)) {
    if (chunk.type === 'finish') finish = chunk.reason
    else chunks.push(chunk)
  }
  return { chunks, finish }
}

export async function runSelfTest({ cliPath, vendor = vendorOf(CLI_ROUTE), token = '', timeoutMs = 90_000 } = {}) {
  const startedAt = Date.now()
  try {
    const { chunks } = await relayTurn(
      { model: '', messages: [{ role: 'user', content: '只回复两个字符：OK' }], system: '你是一个简洁的助手。', tools: [] },
      { cliPath, vendor, token, timeoutMs, maxTurns: 4, attempts: 1 },
    )
    const text = chunks
      .filter(chunk => chunk.type === 'block-end' && chunk.block?.type === 'text')
      .map(chunk => chunk.block.text)
      .join('')
    return { ok: true, code: 'OK', message: text.slice(0, 200), durationMs: Date.now() - startedAt }
  } catch (error) {
    return {
      ok: false,
      code: typeof error?.code === 'string' ? error.code : 'CLI_UNKNOWN',
      message: String(error?.message ?? error),
      durationMs: Date.now() - startedAt,
    }
  }
}

export function createCliLane({ route = CLI_ROUTE, logger = console, loadAccounts, enabled } = {}) {
  const vendor = vendorOf(route)
  const label = vendor.name
  const isEnabled = () => (typeof enabled === 'function' ? enabled() !== false : true)
  let located
  let locatedAt = 0
  let accounts
  let accountsAt = 0
  async function probe({ force = false } = {}) {
    if (!force && located !== undefined && Date.now() - locatedAt < 60_000) return located
    located = (await findCli(vendor)) ?? null
    locatedAt = Date.now()
    return located
  }
  async function listAccounts({ force = false } = {}) {
    if (!force && accounts !== undefined && Date.now() - accountsAt < 60_000) return accounts
    let rows = []
    try {
      rows = (await loadAccounts?.()) ?? []
    } catch (error) {
      logger.warn?.(`get-it-for-free: 读取 CLI 账号失败（${error?.message ?? error}）`)
      rows = []
    }
    accounts = Array.isArray(rows)
      ? rows.filter(row => row !== null && typeof row === 'object' && typeof row.token === 'string' && row.token !== '')
      : []
    accountsAt = Date.now()
    return accounts
  }
  function modelsOf(provider) {
    return vendor.families.map(model => ({
      provider,
      id: model.id,
      name: model.name,
      inputModalities: model.vision === true ? ['text', 'image'] : ['text'],
    }))
  }
  let accountCursor = 0
  function nextAccount(list) {
    if (list.length === 0) return undefined
    const now = Date.now()
    const live = list.filter(row => {
      const expiresAt = Number(row.expiresAt ?? 0)
      return expiresAt === 0 || expiresAt > now
    })
    const pool = live.length > 0 ? live : list
    const picked = pool[accountCursor % pool.length]
    accountCursor = (accountCursor + 1) % 1_000_003
    return picked
  }
  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: label }
    },
    providerRetryPolicy() {
      return undefined
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(provider, model, image) {
      return { width: image.width, height: image.height }
    },
    async listModels(provider) {
      if (!isEnabled()) return []
      const cli = await probe()
      if (cli === null) return []
      return modelsOf(provider)
    },
    async resolveModel(provider, model) {
      const { base } = splitModelId(model)
      const found = vendor.families.find(row => row.id === base)
      const info = found ?? { id: base === '' ? model : base, name: base === '' ? model : base, contextWindow: 128_000, maxTokens: 32_000, vision: false }
      const efforts = Array.isArray(info.efforts) ? info.efforts : []
      return {
        provider,
        id: model,
        name: info.name,
        inputModalities: info.vision === true ? ['text', 'image'] : ['text'],
        context: { contextWindow: info.contextWindow },
        defaultMaxTokens: info.maxTokens,
        ...efforts.length === 0 ? {} : {
          reasoning: {
            efforts: efforts.map(id => ({ id, name: EFFORT_NAMES[id] ?? id })),
            ...typeof info.defaultEffort === 'string' && efforts.includes(info.defaultEffort) ? { defaultEffort: info.defaultEffort } : {},
          },
        },
      }
    },
    async prepareCall(provider, model) {
      return {
        model: await adapter.resolveModel(provider, model),
        stream: options => streamTurn(options),
      }
    },
  }
  async function* streamTurn(options) {
    const cli = await probe()
    if (cli === null) {
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: `没有找到 ${label}，请先在终端里安装并登录它`, code: 'CLI_NOT_FOUND' } },
      }
      return
    }
    const { accountId } = splitModelId(options.model)
    let token = ''
    let usedAccount = accountId
    if (accountId !== '') {
      const list = await listAccounts()
      const found = list.find(row => row.id === accountId)
      if (found === undefined) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { message: `账号 ${accountId} 的登录已经失效，请到设置页把它重新加一次`, code: 'CLI_ACCOUNT_MISSING' },
          },
        }
        return
      }
      token = found.token
    } else {
      const all = await listAccounts()
      const fresh = all.filter(row => !isAccountCoolingDown(row.id))
      const picked = nextAccount(fresh.length > 0 ? fresh : all)
      if (picked !== undefined) {
        token = picked.token
        usedAccount = picked.id
      }
    }
// 一个账号卡死或登录失效，不代表这个通道坏了：换一个账号往往立刻就好。
    const tried = new Set()
    let emittedAny = false
    for (;;) {
      if (usedAccount !== '') tried.add(usedAccount)
      let failure
      try {
        for await (const chunk of relayTurnStream(options, {
          cliPath: cli.path,
          vendor,
          tools: options.tools ?? [],
          token,
          accountId: usedAccount,
        })) {
          if (chunk?.type !== 'finish') emittedAny = true
          yield chunk
        }
        return
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'CLI_FAILED'
        const message = String(error?.message ?? error)
        logger.warn?.(`get-it-for-free: ${label} 通道失败（${code}）${message}（详情见 ~/.dsh/get-it-for-free/cli-failure.log）`)
        if (!FAILOVER_CODES.has(code)) {
          yield { type: 'finish', reason: { kind: 'error', failure: { message, code } } }
          return
        }
        if (usedAccount !== '') coolDownAccount(usedAccount)
        failure = { message, code }
      }
      if (emittedAny || accountId !== '' || options.signal?.aborted === true) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }
      const next = nextAccount(
        (await listAccounts()).filter(row => !tried.has(row.id) && !isAccountCoolingDown(row.id))
      )
      if (next === undefined) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }
      token = next.token
      usedAccount = next.id
    }
  }
  return {
    adapter,
    probe,
    async selfTest({ timeoutMs = 90_000 } = {}) {
      const cli = await probe({ force: true })
      if (cli === null) {
        return { ok: false, code: 'CLI_NOT_FOUND', message: `没有找到 ${label}`, durationMs: 0 }
      }
      const account = nextAccount(await listAccounts({ force: true }))
      return runSelfTest({ cliPath: cli.path, vendor, token: account?.token ?? '', timeoutMs })
    },
    async status({ force = false } = {}) {
      const cli = await probe({ force })
      if (cli === null) {
        return { provider: route, enabled: isEnabled(), installed: false, path: '', version: '', accounts: [], models: [] }
      }
      const list = await listAccounts({ force })
      return {
        provider: route,
        enabled: isEnabled(),
        installed: true,
        path: cli.path,
        version: cli.version,
        accounts: list.map(row => ({ id: row.id, nickname: row.nickname ?? row.id, expiresAt: Number(row.expiresAt ?? 0) })),
        models: modelsOf(route).map(row => ({ id: row.id, name: row.name })),
      }
    },
    dispose() {
      located = undefined
      locatedAt = 0
      accounts = undefined
      accountsAt = 0
    },
  }
}