/**
 * 秒悟**开放平台 Agent API** 客户端（A 路）。
 *
 * 为什么不走模型网关：网关的 Bearer 是「项目服务 AK」，而 AK 只在项目开通
 * **云服务**之后才签发（实测 `cloud/environment` 返回 `enabled:false`）。用户
 * 明确不开云服务，于是网关这条走不通。
 *
 * 开放平台的 Agent API 用**控制面 API Key**（`meoo_ak_…`）鉴权，实测 200，
 * 覆盖官网全量模型（含 `moonshot/kimi-k3`、`bigmodel/glm-5.3-flash`），
 * 并且支持 `disable_cloud: true` —— 正好满足「不碰云能力」的要求。
 *
 * 端点（2026-11-25 本机实测 + 官方文档 `docs.meoo.com/open/agent/runs`）：
 *   POST /open/v1/projects/{id}/agent/runs              启动 / 续聊
 *   GET  /open/v1/projects/{id}/agent/capabilities      模型与档位（200 实测）
 *   GET  /open/v1/projects/{id}/agent/runs/{run}/events 事件流
 *   POST /open/v1/projects/{id}/agent/runs/{run}/cancellations
 *
 * 事件流语义（官方文档「事件流与 Action」）：`message.snapshot` 是整段替换，
 * `message.delta` 是追加；终态 `run.completed` 之后服务端关闭连接。
 *
 * @module dsh-get-it-for-free/meoo-web/agent
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 开放平台基址。 */
export const AGENT_BASE = 'https://meoo.com/open/v1'

/** 控制面要求的客户端标记。 */
export const CLI_HEADERS = Object.freeze({
  'x-meoo-client': 'cli',
  'x-meoo-cli-version': '0.5.6',
})

/** 终态事件。 */
const TERMINAL_EVENTS = new Set(['run.completed', 'run.failed', 'run.canceled', 'run.interrupted', 'run.superseded'])

/** 这些模型 id 走网页 cookie 通道（用户 2026-11-25 指定）。 */
const COOKIE_PREFERRED_RE = /(^|[/\-])(kimi|moonshot|glm|bigmodel|minimax)([/\-]|$)/i

/**
 * 这个模型该走哪条路。
 *
 * 用户 2026-11-25 的分工：Kimi 与 GLM 走网页通道（B），其余能走官方 API 的走 A。
 * 没有 API Key 时一律回落 B —— A 路不能凭空存在。
 *
 * @param modelId - 模型 id。
 * @param hasApiKey - 手上有没有 `meoo_ak_…`。
 * @returns `'agent'` 或 `'cookie'`。
 */
export function pickRoute(modelId, hasApiKey) {
  if (hasApiKey !== true) return 'cookie'
  const id = String(modelId ?? '').trim()
  // `auto` 是官网的智能路由占位符，不是具体模型：当默认档用。它每轮都会起一个
  // Agent Run（写项目、按 Agent 结算），不该当默认通道，所以固定回网页侧。
  if (id === '' || id === 'auto') return 'cookie'
  return COOKIE_PREFERRED_RE.test(id) ? 'cookie' : 'agent'
}

/** API Key 落盘位置（与 scripts/_mw-apikey.mjs 一致）。 */
export function apiKeyPath() {
  return path.join(os.homedir(), '.dsh', 'get-it-for-free', 'meoo-gateway.json')
}

/** 读手上的 API Key；没有就是空串。 */
export function readApiKey() {
  try {
    const raw = JSON.parse(fs.readFileSync(apiKeyPath(), 'utf8'))
    const key = typeof raw?.apiKey === 'string' ? raw.apiKey.trim() : ''
    return key.startsWith('meoo_ak_') ? key : ''
  } catch {
    return ''
  }
}

/** 写一份 API Key（用户手输时用）。 */
export function writeApiKey(apiKey) {
  const key = String(apiKey ?? '').trim()
  if (!key.startsWith('meoo_ak_')) throw new Error('API Key 应该以 meoo_ak_ 开头（这是控制面 key，不是项目服务 AK）')
  const target = apiKeyPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify({ apiKey: key, savedAt: new Date().toISOString() }, null, 2), { mode: 0o600 })
  fs.chmodSync(target, 0o600)
  return { ok: true, length: key.length, prefix: key.slice(0, 14) }
}

/** 清掉 API Key。 */
export function clearApiKey() {
  try { fs.unlinkSync(apiKeyPath()) } catch { /* 本来就没有 */ }
}

/**
 * 造一个 Agent API 客户端。
 *
 * @param options - `{apiKey, fetch, origin}`。
 * @returns `{capabilities, createRun, cancel, events, project}`。
 */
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

  /** 官方业务错误也会走 200，必须先看 `success === false`。 */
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

    /** 项目详情（拿 name / accessUrl）。 */
    project(projectId) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}`, { headers: headers() })
    },

    /** 模型与性能档位。 */
    capabilities(projectId) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}/agent/capabilities`, { headers: headers() })
    },

    /** 启动一轮（或续聊）。 */
    createRun(projectId, body) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}/agent/runs`, {
        method: 'POST',
        headers: headers({ 'content-type': 'application/json', 'idempotency-key': `dsh_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` }),
        body: JSON.stringify(body),
      })
    },

    /** 取消一轮。 */
    cancel(projectId, runId) {
      return json(`${base}/projects/${encodeURIComponent(projectId)}/agent/runs/${encodeURIComponent(runId)}/cancellations`, {
        method: 'POST',
        headers: headers({ 'content-type': 'application/json' }),
        body: '{}',
      })
    },

    /** 订阅事件流，返回 Response（body 交给 sseFrames 读）。 */
    events(projectId, runId, signal) {
      return doFetch(`${base}/projects/${encodeURIComponent(projectId)}/agent/runs/${encodeURIComponent(runId)}/events`, {
        headers: headers({ accept: 'text/event-stream' }),
        signal,
      })
    },
  }
}

/**
 * 把一条 SSE 帧（`{event, data}`）翻成「这件事意味着什么」。
 *
 * @param event - 事件名。
 * @param data - 已解析的 JSON。
 * @returns `{delta?, snapshot?, done?, error?, usage?, toolCall?, status?}`。
 */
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

/**
 * 解析 `event:` / `data:` 形状的 SSE 流（开放平台用命名事件，不是 OpenAI 的裸 data）。
 *
 * @param body - `response.body`。
 * @param signal - abort signal。
 * @yields `{event, data}`；解析不了的帧跳过。
 */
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

/**
 * 一帧文本 → `{event, data}`。
 *
 * @param frame - 不含结尾空行的帧。
 * @returns 解析结果，或 undefined。
 */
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

/**
 * 一个 OpenAI 形状的增量 chunk。
 *
 * @param delta - `{content}` / `{reasoning}` / `{}`。
 * @returns JSON 字符串。
 */
export function chunkOf(delta) {
  return JSON.stringify({ id: 'meoo-openapi', object: 'chat.completion.chunk', choices: [{ index: 0, delta }] })
}

/** 收尾 chunk。 */
export function finishChunkOf(reason = 'stop') {
  return JSON.stringify({ id: 'meoo-openapi', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: reason }] })
}

/** 错误 chunk。 */
export function errorChunkOf(message) {
  return JSON.stringify({ error: { message, type: 'meoo_openapi_error' } })
}

/**
 * Agent 文本 reducer（官方文档那套）：snapshot 替换、delta 追加。
 *
 * @param current - 当前正文。
 * @param item - `{delta}` 或 `{snapshot}`。
 * @returns 新正文。
 */
export function reduceText(current, item) {
  if (item?.snapshot !== undefined) return String(item.snapshot)
  if (item?.delta !== undefined) return String(current) + String(item.delta)
  return current
}