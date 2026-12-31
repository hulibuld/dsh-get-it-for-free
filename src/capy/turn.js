import { randomUUID } from 'node:crypto'
import { CAPY_LIMITS, CAPY_ORIGIN, CAPY_TIMEOUTS } from './config.js'

export const TOOL_PROTOCOL_VERSION = 'dsh-capy-tool-v1'

function abortError(message = '请求已取消') {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export function createConcurrencyQueue(maxConcurrency = CAPY_LIMITS.maxConcurrency) {
  let active = 0
  const waiting = []
  const acquire = async signal => {
    if (signal?.aborted === true) throw abortError()
    if (active >= maxConcurrency) {
      await new Promise((resolve, reject) => {
        const entry = { resolve, reject, onAbort: null }
        if (signal) {
          entry.onAbort = () => {
            const idx = waiting.indexOf(entry)
            if (idx >= 0) waiting.splice(idx, 1)
            reject(abortError())
          }
          signal.addEventListener('abort', entry.onAbort, { once: true })
        }
        waiting.push(entry)
      })
    }
    active += 1
    let released = false
    const release = () => {
      if (released) return
      released = true
      active -= 1
      while (waiting.length > 0) {
        const next = waiting.shift()
        if (next.onAbort && signal) signal.removeEventListener('abort', next.onAbort)
        next.resolve()
        break
      }
    }
    if (signal?.aborted === true) {
      release()
      throw abortError()
    }
    return release
  }
  const run = async (fn, signal) => {
    const release = await acquire(signal)
    try {
      return await fn()
    } finally {
      release()
    }
  }
  run.acquire = acquire
  return run
}

const CAPY_VISION_MODELS = new Set(['deepseek/deepseek-v4.1-flash-1214-ads'])

export function isCapyVisionModel(modelId) {
  return CAPY_VISION_MODELS.has(String(modelId ?? '').trim())
}

export function normalizeCapyReasoningMode(modelId, reasoningMode) {
  const mode = String(reasoningMode ?? '').trim().toLowerCase()
  if (!mode) return undefined
  if (String(modelId ?? '').endsWith('-ads')) {
    if (mode === 'medium') return 'high'
    if (mode === 'xhigh') return 'max'
  }
  return mode
}

const ADS_REFUSAL_RE = /Ads pay for this free model|ads_required|ads_not_loaded/i
const REGION_REFUSAL_RE = /only available in (?:the )?(?:US|United States|Canada|UK|United Kingdom|Australia|New Zealand|Ireland)|not available in your (?:region|country)/i

function checkAdOrRegionRefusal(text, jamId) {
  const s = String(text ?? '')
  if (ADS_REFUSAL_RE.test(s)) {
    const err = new Error(`Capy 免费模型需要加载广告确认（ads_required），请在浏览器打开 ${CAPY_ORIGIN}/thread/${jamId} 完成广告加载后再重试`)
    err.code = 'CAPY_ADS_REQUIRED'
    throw err
  }
  if (REGION_REFUSAL_RE.test(s)) {
    const err = new Error(`Capy 拒绝了当前出口地区（仅限 US/CA/GB/AU/NZ/IE），请切换六国代理节点后重试（线程：${CAPY_ORIGIN}/thread/${jamId}）`)
    err.code = 'CAPY_REGION_REFUSED'
    throw err
  }
}

export function extractTextContent(content, { allowImages = false } = {}) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (typeof part === 'string') parts.push(part)
    else if (part?.type === 'text' && typeof part.text === 'string') parts.push(part.text)
    else if (part?.type === 'image' || part?.type === 'image_url') {
      if (allowImages) {
        parts.push('[image]')
      } else {
        const err = new Error('Capy 免费文本渠道不支持图片输入')
        err.statusCode = 400
        throw err
      }
    }
  }
  return parts.join('\n')
}

export function buildToolProtocolPrompt(tools, { requestId, nonce }) {
  if (!Array.isArray(tools) || tools.length === 0) return ''
  const serialized = JSON.stringify(tools.map(t => ({
    name: t.name,
    description: t.description ?? '',
    parameters: t.parameters ?? t.inputSchema ?? {},
  })))
  if (serialized.length > CAPY_LIMITS.maxToolSchemaChars) {
    throw new Error(`工具定义总长度 (${serialized.length}) 超过上限 (${CAPY_LIMITS.maxToolSchemaChars})，请精简工具集`)
  }
  return [
    '=== TOOL CALL PROTOCOL ===',
    `If and only if you need to invoke a tool, reply with ONLY a JSON object matching:`,
    `{"protocol":"${TOOL_PROTOCOL_VERSION}","request_id":"${requestId}","nonce":"${nonce}","tool_calls":[{"name":"<tool_name>","arguments":{...}}]}`,
    'Otherwise answer normally in plain text. Never mix normal prose with tool_calls.',
    `Available tools: ${serialized}`,
    '=== END TOOL CALL PROTOCOL ===',
  ].join('\n')
}

export function parseAndValidateToolCalls(rawText, { requestId, nonce, allowedNames }) {
  const trimmed = String(rawText ?? '').trim()
  if (!trimmed) return null
  let candidate = trimmed
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenced) candidate = fenced[1].trim()
  if (!candidate.startsWith('{') || !candidate.endsWith('}')) return null
  let parsed
  try { parsed = JSON.parse(candidate) } catch { return null }
  if (!parsed || typeof parsed !== 'object') return null
  if (parsed.protocol !== TOOL_PROTOCOL_VERSION) return null
  if (parsed.request_id !== requestId || parsed.nonce !== nonce) return null
  if (!Array.isArray(parsed.tool_calls) || parsed.tool_calls.length === 0) return null
  const valid = []
  for (const call of parsed.tool_calls) {
    const name = String(call?.name ?? '').trim()
    if (!name || !allowedNames.has(name)) return null
    if (!call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) return null
    valid.push({
      id: `call_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name,
      arguments: call.arguments,
    })
  }
  return valid
}

export function buildSinglePrompt({ system, messages, toolBlock = '', maxChars = CAPY_LIMITS.maxPromptChars, allowImages = false }) {
  const sysText = system ? `[System]\n${system}\n\n` : ''
  const toolSuffix = toolBlock ? `\n\n${toolBlock}` : ''
  const rendered = (Array.isArray(messages) ? messages : []).map(m => {
    const role = String(m?.role ?? 'user')
    const text = extractTextContent(m?.content, { allowImages })
    return `[${role}]\n${text}`
  })
  const kept = []
  let budget = maxChars - sysText.length - toolSuffix.length
  for (let i = rendered.length - 1; i >= 0; i--) {
    const chunk = rendered[i]
    const cost = chunk.length + 2
    if (kept.length === 0 || budget >= cost) {
      kept.unshift(chunk.slice(0, Math.max(256, budget)))
      budget -= cost
    } else {
      break
    }
  }
  return `${sysText}${kept.join('\n\n')}${toolSuffix}`.trim()
}

export function extractAssistantTextFromEvents(events) {
  let finalText = ''
  let usage = null
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'cloud_tool_call' || ev.type === 'tool_execution') {
      throw new Error('Capy 上游触发了非预期云工具事件，已中止输出')
    }
    if (ev.usage && typeof ev.usage === 'object') usage = ev.usage
    if (ev.type === 'message_user' && ev.status === 'final' && typeof ev.text === 'string') {
      finalText = ev.text
    } else if (ev.role === 'assistant' && ev.committed !== false && typeof ev.text === 'string') {
      finalText = ev.text
    }
  }
  return { text: finalText, usage }
}

export async function runCapyTurn({
  session,
  modelId,
  reasoningMode,
  system,
  messages,
  tools = [],
  signal,
  onDelta,
  turnMaxMs = CAPY_TIMEOUTS.turnMaxMs,
  sleepImpl = ms => new Promise(r => setTimeout(r, ms)),
}) {
  const { orgId, projectId } = await session.resolveOrgAndProject({ signal })
  const jamId = randomUUID()
  const requestId = randomUUID()
  const nonce = randomUUID().slice(0, 12)
  const toolBlock = buildToolProtocolPrompt(tools, { requestId, nonce })
  const prompt = buildSinglePrompt({ system, messages, toolBlock, allowImages: isCapyVisionModel(modelId) })
  const mappedReasoning = normalizeCapyReasoningMode(modelId, reasoningMode)

  const basePath = `/app/orgs/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/jams`
  const createRes = await session.appFetch(basePath, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jamId,
      requestId,
      title: 'DSH Turn',
      message: prompt,
      model: { modelId },
      ...(mappedReasoning ? { reasoningMode: mappedReasoning } : {}),
    }),
    signal,
  })
  if (!createRes.ok) {
    const detail = await createRes.text().catch(() => '')
    checkAdOrRegionRefusal(detail, jamId)
    const err = new Error(`创建 Capy 线程失败 (${createRes.status})`)
    err.statusCode = createRes.status
    throw err
  }
  const createBodyText = await createRes.text?.().catch(() => '') ?? ''
  if (createBodyText) checkAdOrRegionRefusal(createBodyText, jamId)

  let emittedLen = 0
  let finalText = ''
  let usage = null
  let completed = false
  const deadline = Date.now() + turnMaxMs
  let pollMs = CAPY_TIMEOUTS.turnPollInitialMs

  try {
    while (Date.now() < deadline) {
      if (signal?.aborted) throw abortError()
      await sleepImpl(pollMs)
      pollMs = Math.min(CAPY_TIMEOUTS.turnPollMaxMs, pollMs + 100)

      const jamRes = await session.appFetch(`${basePath}/${encodeURIComponent(jamId)}`, { method: 'GET', signal })
      if (!jamRes.ok) {
        const err = new Error(`查询 Capy 线程状态失败 (${jamRes.status})`)
        err.statusCode = jamRes.status
        throw err
      }
      const jam = await jamRes.json()
      const returnedModel = jam?.model?.modelId ?? jam?.modelId
      if (returnedModel && returnedModel !== modelId) {
        throw new Error(`模型不一致：请求 ${modelId}，返回 ${returnedModel}`)
      }

      const events = []
      let cursor = ''
      for (let page = 0; page < 50; page += 1) {
        const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
        const evRes = await session.appFetch(`${basePath}/${encodeURIComponent(jamId)}/events${q}`, { method: 'GET', signal })
        if (!evRes.ok) {
          const err = new Error(`拉取 Capy 事件失败 (${evRes.status})`)
          err.statusCode = evRes.status
          throw err
        }
        const evPayload = await evRes.json()
        const batch = Array.isArray(evPayload) ? evPayload : (Array.isArray(evPayload?.events) ? evPayload.events : [])
        events.push(...batch)
        const nextCursor = String(evPayload?.nextCursor ?? evPayload?.cursor ?? '')
        if (!nextCursor || nextCursor === cursor) break
        cursor = nextCursor
      }
      const parsed = extractAssistantTextFromEvents(events)
      if (parsed.text) checkAdOrRegionRefusal(parsed.text, jamId)
      if (parsed.usage) usage = parsed.usage
      if (parsed.text.length > emittedLen) {
        const delta = parsed.text.slice(emittedLen)
        emittedLen = parsed.text.length
        finalText = parsed.text
        if (tools.length === 0) onDelta?.(delta)
      }
      const runState = jam?.runStatus ?? jam?.status
      if (runState === 'idle' || runState === 'completed' || runState === 'failed' || jam?.status === 'idle' || jam?.status === 'completed' || jam?.status === 'failed') {
        if (runState === 'failed' || jam?.status === 'failed') {
          const errMsg = String(jam?.error ?? 'Capy 推理失败')
          checkAdOrRegionRefusal(errMsg, jamId)
          throw new Error(errMsg)
        }
        completed = true
        break
      }
    }
    if (!completed) {
      const err = new Error(`Capy 推理超时（超过 ${Math.max(1, Math.round(turnMaxMs / 1000))} 秒未完成）`)
      err.code = 'CAPY_TURN_TIMEOUT'
      throw err
    }
  } finally {
    const cleanupSignal = AbortSignal.timeout(CAPY_TIMEOUTS.cleanupMs)
    await session.appFetch(`${basePath}/${encodeURIComponent(jamId)}/interrupt`, { method: 'POST', signal: cleanupSignal }).catch(() => {})
    await session.appFetch(`${basePath}/${encodeURIComponent(jamId)}`, { method: 'DELETE', signal: cleanupSignal }).catch(() => {})
  }

  if (tools.length > 0) {
    const allowedNames = new Set(tools.map(t => t.name))
    const toolCalls = parseAndValidateToolCalls(finalText, { requestId, nonce, allowedNames })
    if (toolCalls) return { text: '', toolCalls, usage }
    if (finalText) onDelta?.(finalText)
  }
  return { text: finalText, toolCalls: [], usage }
}
