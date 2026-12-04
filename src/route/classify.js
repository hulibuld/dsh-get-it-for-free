export const FAILURE_KIND = Object.freeze({
  INVALID_REQUEST: 'invalid_request',
  CONTEXT_WINDOW: 'context_window',
  AUTH: 'auth',
  PERMISSION: 'permission',
  BILLING: 'billing',
  RATE_LIMIT: 'rate_limit',
  OVERLOADED: 'overloaded',
  TIMEOUT: 'timeout',
  UPSTREAM: 'upstream',
  UNAVAILABLE: 'unavailable',
  ABORTED: 'aborted',
  UNKNOWN: 'unknown',
})

export const FAILURE_SCOPE = Object.freeze({
  REQUEST: 'request',
  ACCOUNT: 'account',
  PROVIDER: 'provider',
  TRANSIENT: 'transient',
})

export const COOLDOWN_LONG_MS = 2 * 60 * 1000
export const COOLDOWN_SHORT_MS = 5 * 1000
export const TRANSIENT_COOLDOWN_MS = 30 * 1000
export const MAX_PROVIDER_COOLDOWN_MS = 30 * 60 * 1000
export const BACKOFF_BASE_MS = 2000
export const BACKOFF_MAX_MS = 300 * 1000
export const BACKOFF_MAX_LEVEL = 15

export function backoffFor(level) {
  const numeric = typeof level === 'number' && Number.isFinite(level) ? Math.floor(level) : 0
  const clamped = Math.min(Math.max(numeric, 1), BACKOFF_MAX_LEVEL)
  return Math.min(BACKOFF_BASE_MS * 2 ** (clamped - 1), BACKOFF_MAX_MS)
}

const ERROR_RULES = Object.freeze([
  Object.freeze({ text: 'no credentials', cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ text: 'request not allowed', cooldownMs: COOLDOWN_SHORT_MS, kind: FAILURE_KIND.PERMISSION, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ text: 'improperly formed request', cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.INVALID_REQUEST, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ text: 'rate limit', backoff: true, kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true }),
  Object.freeze({ text: 'too many requests', backoff: true, kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true }),
  Object.freeze({ text: 'quota exceeded', backoff: true, kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true }),
  Object.freeze({ text: 'capacity', backoff: true, kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true }),
  Object.freeze({ text: 'overloaded', backoff: true, kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true }),
  Object.freeze({ status: 401, cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ status: 402, cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.BILLING, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ status: 403, cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.PERMISSION, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ status: 404, cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.UNAVAILABLE, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
  Object.freeze({ status: 429, backoff: true, kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true }),
])

const CODE_VERDICTS = Object.freeze({
  aborted: Object.freeze({ kind: FAILURE_KIND.ABORTED, scope: FAILURE_SCOPE.REQUEST, retryable: false, cooldownMs: 0 }),
  timeout: Object.freeze({ kind: FAILURE_KIND.TIMEOUT, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS }),
  transport: Object.freeze({ kind: FAILURE_KIND.UNAVAILABLE, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS }),
  server: Object.freeze({ kind: FAILURE_KIND.UPSTREAM, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS }),
  stream_cut: Object.freeze({ kind: FAILURE_KIND.UPSTREAM, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS }),
  empty_response: Object.freeze({ kind: FAILURE_KIND.UPSTREAM, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS }),
  client_error: Object.freeze({ kind: FAILURE_KIND.INVALID_REQUEST, scope: FAILURE_SCOPE.REQUEST, retryable: false, cooldownMs: 0 }),
  invalid_credential: Object.freeze({ kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS }),
  invalid_api_key: Object.freeze({ kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS }),
  unauthorized: Object.freeze({ kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS }),
  permission_denied: Object.freeze({ kind: FAILURE_KIND.PERMISSION, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS }),
  forbidden: Object.freeze({ kind: FAILURE_KIND.PERMISSION, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS }),
  rate_limit: Object.freeze({ kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true, backoff: true }),
  region_blocked: Object.freeze({ kind: FAILURE_KIND.UNAVAILABLE, scope: FAILURE_SCOPE.PROVIDER, retryable: false, cooldownMs: 0 }),
  authorization_required: Object.freeze({ kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.PROVIDER, retryable: false, cooldownMs: 0 }),
  lane_locked: Object.freeze({ kind: FAILURE_KIND.UNAVAILABLE, scope: FAILURE_SCOPE.PROVIDER, retryable: false, cooldownMs: 0 }),
})

const CONTEXT_WINDOW_CODES = Object.freeze(['context_length_exceeded', 'model_context_window_exceeded'])
const CONTEXT_WINDOW_MARKERS = Object.freeze([
  'context_length_exceeded',
  'maximum context length',
  'context window exceeded',
  'exceeds the context window',
  'prompt is too long',
])

const MARKER_RULES = Object.freeze([
  Object.freeze({ marker: 'rate_limit', backoff: true, kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true }),
  Object.freeze({ marker: 'resourceexhausted', backoff: true, kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true }),
  Object.freeze({ marker: 'resource exhausted', backoff: true, kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true }),
  Object.freeze({ marker: 'resource_exhausted', backoff: true, kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true }),
  Object.freeze({ marker: 'limit reached', backoff: true, kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true }),
  Object.freeze({ marker: 'internal_server_error', cooldownMs: TRANSIENT_COOLDOWN_MS, kind: FAILURE_KIND.UPSTREAM, scope: FAILURE_SCOPE.TRANSIENT, retryable: true }),
  Object.freeze({ marker: 'internal server error', cooldownMs: TRANSIENT_COOLDOWN_MS, kind: FAILURE_KIND.UPSTREAM, scope: FAILURE_SCOPE.TRANSIENT, retryable: true }),
  Object.freeze({ marker: 'model_not_found', cooldownMs: COOLDOWN_LONG_MS, kind: FAILURE_KIND.UNAVAILABLE, scope: FAILURE_SCOPE.ACCOUNT, retryable: false }),
])

const OVERLOAD_STATUSES = Object.freeze([502, 503, 504, 529])

function verdictOf(kind, scope, options = {}) {
  return {
    kind,
    scope,
    retryable: options.retryable === true,
    cooldownMs: options.cooldownMs ?? 0,
    cooldownLevel: options.cooldownLevel ?? 0,
    rule: options.rule ?? 'default',
  }
}

function backoffOf(kind, scope, level, rule) {
  const cooldownLevel = Math.min(Math.max(0, level) + 1, BACKOFF_MAX_LEVEL)
  return verdictOf(kind, scope, {
    retryable: true,
    cooldownMs: backoffFor(cooldownLevel),
    cooldownLevel,
    rule,
  })
}

function normalizeLevel(level) {
  return typeof level === 'number' && Number.isFinite(level) ? Math.max(0, Math.floor(level)) : 0
}

function normalizeStatus(status) {
  if (Number.isInteger(status)) return status
  if (typeof status === 'string' && /^\d{1,3}$/.test(status.trim())) return Number(status.trim())
  return undefined
}

function bodyTextOf(value) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

function failureText(message, body, code) {
  const parts = []
  const messageText = typeof message === 'string' ? message : bodyTextOf(message)
  if (messageText !== '') parts.push(messageText)
  if (typeof code === 'string' && code !== '') parts.push(code)
  const bodyText = bodyTextOf(body)
  if (bodyText !== '') parts.push(bodyText)
  return parts.join(' ').toLowerCase()
}

function failureCodes(code, body) {
  const found = []
  const add = value => {
    if (typeof value !== 'string') return
    const trimmed = value.trim().toLowerCase()
    if (trimmed !== '' && !found.includes(trimmed)) found.push(trimmed)
  }
  add(code)
  for (const candidate of bodyCandidates(body)) {
    if (candidate === null || typeof candidate !== 'object') continue
    add(candidate.code)
    add(candidate.type)
  }
  return found
}

function bodyCandidates(body) {
  if (typeof body === 'string') {
    try {
      return bodyCandidates(JSON.parse(body))
    } catch {
      return [body]
    }
  }
  if (body === null || typeof body !== 'object') return [body]
  const nested = body.error
  return nested !== null && typeof nested === 'object' && !Array.isArray(nested) ? [body, nested] : [body]
}

function contextWindowVerdict(codes, text) {
  const named = codes.some(code => CONTEXT_WINDOW_CODES.includes(code))
  const described = CONTEXT_WINDOW_MARKERS.some(marker => text.includes(marker))
  if (!named && !described) return null
  return verdictOf(FAILURE_KIND.CONTEXT_WINDOW, FAILURE_SCOPE.REQUEST, { rule: 'context-window' })
}

function textRuleVerdict(text, level) {
  if (text === '') return null
  for (const rule of ERROR_RULES) {
    if (rule.text === undefined || !text.includes(rule.text)) continue
    if (rule.backoff === true) return backoffOf(rule.kind, rule.scope, level, `text:${rule.text}`)
    return verdictOf(rule.kind, rule.scope, { retryable: rule.retryable, cooldownMs: rule.cooldownMs, rule: `text:${rule.text}` })
  }
  return null
}

function codeVerdict(codes, level) {
  for (const code of codes) {
    const rule = CODE_VERDICTS[code]
    if (rule === undefined) continue
    if (rule.backoff === true) return backoffOf(rule.kind, rule.scope, level, `code:${code}`)
    return verdictOf(rule.kind, rule.scope, { retryable: rule.retryable, cooldownMs: rule.cooldownMs, rule: `code:${code}` })
  }
  return null
}

function statusRuleVerdict(status, level) {
  if (status === undefined) return null
  for (const rule of ERROR_RULES) {
    if (rule.status === undefined || rule.status !== status) continue
    if (rule.backoff === true) return backoffOf(rule.kind, rule.scope, level, `status:${status}`)
    return verdictOf(rule.kind, rule.scope, { retryable: rule.retryable, cooldownMs: rule.cooldownMs, rule: `status:${status}` })
  }
  return null
}

function markerVerdict(text, level) {
  if (text === '') return null
  for (const rule of MARKER_RULES) {
    if (!text.includes(rule.marker)) continue
    if (rule.backoff === true) return backoffOf(rule.kind, rule.scope, level, `marker:${rule.marker}`)
    return verdictOf(rule.kind, rule.scope, { retryable: rule.retryable, cooldownMs: rule.cooldownMs, rule: `marker:${rule.marker}` })
  }
  return null
}

function statusLayerVerdict(status) {
  if (status === undefined) return null
  if (status === 408) return verdictOf(FAILURE_KIND.TIMEOUT, FAILURE_SCOPE.TRANSIENT, { retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, rule: 'status:408' })
  if (status === 425) return verdictOf(FAILURE_KIND.UPSTREAM, FAILURE_SCOPE.TRANSIENT, { retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, rule: 'status:425' })
  if (status >= 400 && status < 500) return verdictOf(FAILURE_KIND.INVALID_REQUEST, FAILURE_SCOPE.REQUEST, { rule: `status:${status}` })
  if (status >= 500 && status <= 599) {
    const kind = OVERLOAD_STATUSES.includes(status) ? FAILURE_KIND.OVERLOADED : FAILURE_KIND.UPSTREAM
    return verdictOf(kind, FAILURE_SCOPE.TRANSIENT, { retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, rule: `status:${status}` })
  }
  return null
}

function transientVerdict() {
  return verdictOf(FAILURE_KIND.UNKNOWN, FAILURE_SCOPE.TRANSIENT, { retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, rule: 'transient' })
}

function applyProviderReset(verdict, retryAfterMs) {
  const reported = typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) ? Math.trunc(retryAfterMs) : 0
  if (reported <= 0) return verdict
  if (verdict.retryable !== true || verdict.cooldownMs <= 0) return verdict
  return { ...verdict, cooldownMs: Math.min(reported, MAX_PROVIDER_COOLDOWN_MS), rule: `${verdict.rule}+provider-reset` }
}

export function classifyFailure({ status, code, message, body, retryAfterMs, backoffLevel = 0 } = {}) {
  const normalizedStatus = normalizeStatus(status)
  const text = failureText(message, body, code)
  const codes = failureCodes(code, body)
  const level = normalizeLevel(backoffLevel)
  const matched = contextWindowVerdict(codes, text)
    ?? textRuleVerdict(text, level)
    ?? codeVerdict(codes, level)
    ?? statusRuleVerdict(normalizedStatus, level)
    ?? markerVerdict(text, level)
    ?? statusLayerVerdict(normalizedStatus)
  const verdict = applyProviderReset(matched ?? transientVerdict(), retryAfterMs)
  return {
    kind: verdict.kind,
    retryable: verdict.retryable === true,
    cooldownMs: verdict.cooldownMs,
    cooldownLevel: verdict.cooldownLevel,
    scope: verdict.scope,
    rule: verdict.rule,
    ...normalizedStatus === undefined ? {} : { status: normalizedStatus },
  }
}

export function shouldAdvance(verdict) {
  if (verdict === null || typeof verdict !== 'object') return false
  return verdict.retryable === true || verdict.cooldownMs > 0
}

function humanCooldown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSeconds = Math.round(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const parts = []
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0) parts.push(`${minutes}m`)
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`)
  return parts.join(' ')
}

export function describeVerdict(verdict) {
  if (verdict === null || typeof verdict !== 'object') return 'unknown/unknown · no cooldown · via none'
  const parts = [`${verdict.kind ?? FAILURE_KIND.UNKNOWN}/${verdict.scope ?? 'unknown'}`]
  parts.push(verdict.cooldownMs > 0 ? `cooldown ${humanCooldown(verdict.cooldownMs)}` : 'no cooldown')
  if (verdict.cooldownLevel > 0) parts.push(`backoff level ${verdict.cooldownLevel}`)
  if (Number.isInteger(verdict.status)) parts.push(`HTTP ${verdict.status}`)
  parts.push(`via ${typeof verdict.rule === 'string' && verdict.rule !== '' ? verdict.rule : 'none'}`)
  return parts.join(' · ')
}