// **云服务**之后才签发（实测 `cloud/environment` 返回 `enabled:false`）。用户

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const AGENT_BASE = 'https://meoo.com/open/v1'

export const CLI_HEADERS = Object.freeze({
  'x-meoo-client': 'cli',
  'x-meoo-cli-version': '0.5.6',
})

const TERMINAL_EVENTS = new Set(['run.completed', 'run.failed', 'run.canceled', 'run.interrupted', 'run.superseded'])

// 这些模型 id 走网页 cookie 通道（用户 2026-11-25 指定）。
const COOKIE_PREFERRED_RE = /(^|[/\-])(kimi|moonshot|glm|bigmodel|minimax)([/\-]|$)/i

// 用户 2026-11-25 的分工：Kimi 与 GLM 走网页通道（B），其余能走官方 API 的走 A。
export function pickRoute(modelId, hasApiKey) {
  if (hasApiKey !== true) return 'cookie'
  const id = String(modelId ?? '').trim()
// Agent Run（写项目、按 Agent 结算），不该当默认通道，所以固定回网页侧。
  if (id === '' || id === 'auto') return 'cookie'
  return COOKIE_PREFERRED_RE.test(id) ? 'cookie' : 'agent'
}

export function apiKeyPath() {
  return path.join(os.homedir(), '.dsh', 'get-it-for-free', 'meoo-gateway.json')
}

export function readApiKey() {
  try {
    const raw = JSON.parse(fs.readFileSync(apiKeyPath(), 'utf8'))
    const key = typeof raw?.apiKey === 'string' ? raw.apiKey.trim() : ''
    return key.startsWith('meoo_ak_') ? key : ''
  } catch {
    return ''
  }
}

export function writeApiKey(apiKey) {
  const key = String(apiKey ?? '').trim()
  if (!key.startsWith('meoo_ak_')) throw new Error('API Key 应该以 meoo_ak_ 开头（这是控制面 key，不是项目服务 AK）')
  const target = apiKeyPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify({ apiKey: key, savedAt: new Date().toISOString() }, null, 2), { mode: 0o600 })
  fs.chmodSync(target, 0o600)
  return { ok: true, length: key.length, prefix: key.slice(0, 14) }
}

export function clearApiKey() {
  try { fs.unlinkSync(apiKeyPath()) } catch { /* 本来就没有 */ }
}

export function createAgentClient(options = {}) {
  const apiKey = String(options.apiKey ?? '')
  const doFetch = options.fetch ?? globalThis.fetch
  const base = String(options.origin ?? 'https://meoo.com').replace(/\/+$/, '') + '/open/v1'
  const headers = (extra = {}) => ({
    ...CLI_HEADERS,
    authorization: `Bearer ${apiKey}`,
    accept: 'application/json',
    ...extra,
  })

// 官方业务错误也会走 200，必须先看 `success === false`。
  async function json(url, init = {}) {
    const response = await doFetch(url, init)
    const text = await response.text()
    let payload
    try { payload = JSON.parse(text) } catch { payload = undefined }
    if (response.ok !== true) {
      const detail = payload?.detail ?? payload?.error?.message ?? payload?.message ?? text.slice(0, 200)
      throw new Error(`秒悟开放平台 HTTP ${response.status}：${detail}`)
    }
    if (payload?.success === false) {
      throw new Error(`秒悟开放平台：${payload.errCode ?? ''} ${payload.message ?? '请求失败'}`)
    }
    return payload
  }
  return {
    hasKey: apiKey.startsWith('meoo_ak_'),
    project(projectId) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}`, { headers: headers() })
    },
    capabilities(projectId) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}/agent/capabilities`, { headers: headers() })
    },
    createRun(projectId, body) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}/agent/runs`, {
        method: 'POST',
        headers: headers({ 'content-type': 'application/json', 'idempotency-key': `dsh_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }),
        body: JSON.stringify(body),
      })
    },
    cancel(projectId, runId) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}/agent/runs/${encodeURIComponent(runId)}/cancellations`, {
        method: 'POST',
        headers: headers({ 'content-type': 'application/json' }),
        body: '{}',
      })
    },
    events(projectId, runId, signal) {
      return doFetch(`${base}/projects/${encodeURIComponent(projectId)}/agent/runs/${encodeURIComponent(runId)}/events`, {
        headers: headers({ accept: 'text/event-stream' }),
        signal,
      })
    },
  }
}

export function translateAgentEvent(event, data) {
  const name = String(event ?? '')
  if (name === 'message.delta') {
    const delta = typeof data?.delta === 'string' ? data.delta : ''
    return delta === '' ? {} : { delta }
  }
  if (name === 'message.snapshot') {
    const content = typeof data?.content === 'string' ? data.content : ''
    return { snapshot: content }
  }
  if (name === 'run.usage') {
    const credits = typeof data?.credits_used === 'string' ? data.credits_used : String(data?.credits_used ?? '')
    return credits === '' ? {} : { usage: { credits, usageId: String(data?.usage_id ?? '') } }
  }
  if (name === 'tool.call') {
    return {
      toolCall: {
        id: String(data?.tool_call_id ?? ''),
        name: String(data?.tool_name ?? ''),
        status: String(data?.status ?? ''),
        message: String(data?.message ?? ''),
      },
    }
  }
  if (name === 'run.input_required') return { status: 'input_required', action: data?.action }
  if (TERMINAL_EVENTS.has(name)) {
    if (name === 'run.failed') {
      const detail = data?.detail ?? data?.message ?? '上游执行失败'
      return { done: true, error: String(detail).slice(0, 300) }
    }
    return { done: true, status: name.replace('run.', '') }
  }
  return {}
}

export async function* sseFrames(body, signal) {
  if (body === null || typeof body?.getReader !== 'function') return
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
        const parsed = parseFrame(frame)
        if (parsed !== undefined) yield parsed
        cut = buffer.indexOf('\n\n')
      }
    }
    const tail = parseFrame(buffer)
    if (tail !== undefined) yield tail
  } finally {
    try { await reader.cancel() } catch { /* 已关闭 */ }
  }
}

function parseFrame(frame) {
  let event = ''
  const data = []
  for (const rawLine of String(frame ?? '').split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '' || line.startsWith(':')) continue
    if (line.startsWith('event:')) { event = line.slice(6).trim(); continue }
    if (line.startsWith('id:')) continue
    if (line.startsWith('data:')) {
      const value = line.slice(5)
      data.push(value.startsWith(' ') ? value.slice(1) : value)
    }
  }
  if (data.length === 0) return undefined
  const text = data.join('\n').trim()
  if (text === '') return undefined
  let parsed
  try { parsed = JSON.parse(text) } catch { return undefined }
  return { event: event === '' ? String(parsed?.event ?? '') : event, data: parsed }
}

export function chunkOf(delta) {
  return JSON.stringify({ id: 'meoo-openapi', object: 'chat.completion.chunk', choices: [{ index: 0, delta }] })
}

export function reduceText(current, item) {
  if (item?.snapshot !== undefined) return String(item.snapshot)
  if (item?.delta !== undefined) return String(current) + String(item.delta)
  return current
}