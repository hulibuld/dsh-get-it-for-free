// **云服务**之后才签发（实测 `cloud/environment` 返回 `enabled:false`）。用户

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { readJsonSync, resolveDataPath, writeJsonAtomicSync } from '../sdk/store.js'
import { readSseFrames } from '../sdk/sse.js'

export const AGENT_BASE = 'https://meoo.com/open/v1'

export const CLI_HEADERS = Object.freeze({
  'x-meoo-client': 'cli',
  'x-meoo-cli-version': '0.5.9',
  'OneDay-App-Id': 'meoo-cli',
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
  return resolveDataPath('meoo-gateway.json')
}

export function readApiKey() {
  const raw = readJsonSync(apiKeyPath(), null)
  const key = typeof raw?.apiKey === 'string' ? raw.apiKey.trim() : ''
  return key.startsWith('meoo_ak_') ? key : ''
}

export function writeApiKey(apiKey) {
  const key = String(apiKey ?? '').trim()
  if (!key.startsWith('meoo_ak_')) throw new Error('API Key 应该以 meoo_ak_ 开头（这是控制面 key，不是项目服务 AK）')
  const target = apiKeyPath()
  writeJsonAtomicSync(target, { apiKey: key, savedAt: new Date().toISOString() }, { mode: 0o600, indent: 2, chmodFile: true })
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
    'x-meoo-request-id': `cli_req_${randomUUID()}`,
    authorization: `Bearer ${apiKey}`,
    accept: 'application/json',
    ...extra,
  })

// 官方业务错误也会走 200，必须先看 `success === false`；200 非 JSON（如 HTML WAF）不能静默返回 undefined。
  async function json(url, init = {}) {
    const response = await doFetch(url, init)
    const text = await response.text()
    let payload
    try { payload = JSON.parse(text) } catch { payload = undefined }
    if (response.ok !== true) {
      const detail = payload?.detail ?? payload?.error?.message ?? payload?.message ?? text.slice(0, 200)
      throw new Error(`秒悟开放平台 HTTP ${response.status}：${detail}`)
    }
    if (payload === undefined) {
      const ct = String(response.headers?.get?.('content-type') ?? 'unknown')
      const trace = response.headers?.get?.('x-meoo-trace-id') ?? response.headers?.get?.('eagleeye-traceid') ?? ''
      throw new Error(`秒悟开放平台返回非 JSON 响应（HTTP ${response.status}，content-type=${ct}${trace ? `，trace=${trace}` : ''}）`)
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
    globalCapabilities() {
      return json(`${base}/agent/capabilities`, { headers: headers() })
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
  yield* readSseFrames(body, { signal, includeEvent: true, skipDone: false })
}

export function chunkOf(delta) {
  return JSON.stringify({ id: 'meoo-openapi', object: 'chat.completion.chunk', choices: [{ index: 0, delta }] })
}

export function reduceText(current, item) {
  if (item?.snapshot !== undefined) return String(item.snapshot)
  if (item?.delta !== undefined) return String(current) + String(item.delta)
  return current
}