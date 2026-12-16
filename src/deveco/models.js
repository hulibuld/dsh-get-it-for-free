// DevEco 的模型目录：带 token 问 modelConfig，映射成我们的条目形状；
// 拉不到就退到上次成功落盘的目录，再退到静态兜底表。

import {
  CLIENT_VERSION,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  ENDPOINTS,
  FALLBACK_MODELS,
  VISION_FALLBACK_MODEL,
} from './config.js'
import { readModelCache, writeModelCache } from './store.js'

const FETCH_TIMEOUT_MS = 6_000

function parseEfforts(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { levels: [], defaultEffort: '' }
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const levels = parsed.filter(item => typeof item === 'string' && item !== '')
      return { levels, defaultEffort: levels.length > 0 ? levels[0] : '' }
    }
    if (parsed !== null && typeof parsed === 'object') {
      const levels = Array.isArray(parsed.level)
        ? parsed.level.filter(item => typeof item === 'string' && item !== '')
        : []
      return {
        levels,
        defaultEffort: typeof parsed.default === 'string' && levels.includes(parsed.default) ? parsed.default : '',
      }
    }
  } catch {
    /* 上游这个字段是自由格式的字符串，解不开就当没声明 */
  }
  return { levels: [], defaultEffort: '' }
}

function inputModalitiesOf(config) {
  const raw = Array.isArray(config.input_modalities) ? config.input_modalities : []
  return raw.filter(item => typeof item === 'string' && item !== '')
}

function mapOne(config) {
  if (config === null || typeof config !== 'object') return null
  const id = typeof config.model_id === 'string' ? config.model_id.trim() : ''
  if (id === '') return null
  const modalities = inputModalitiesOf(config)
  const reasoning = config.thinking_mode === 'on'
  const { levels, defaultEffort } = parseEfforts(config.reasoning_effort)
  const rawOutput = Number.parseInt(String(config.output ?? ''), 10)
  return {
    id,
    name: id,
    contextWindow: Number(config.context_window) > 0 ? Number(config.context_window) : DEFAULT_CONTEXT_WINDOW,
    maxTokens: Number.isFinite(rawOutput) && rawOutput > 0 ? rawOutput : DEFAULT_MAX_TOKENS,
    vision: modalities.includes('image'),
    reasoning,
    efforts: reasoning ? levels : [],
    defaultEffort: reasoning ? defaultEffort : '',
    toolCall: config.tool_call_mode === 'tool_calls',
  }
}

// 上游返回的是分组结构：每组一段 model_configs，另有一张「任务→默认模型」表，
// 表里的 blacklist 点名的是只给内部看图用的模型，不该出现在选择器里。
export function mapModelConfig(raw) {
  const body = raw?.body
  const groups = Array.isArray(body?.inner_models) ? body.inner_models : []
  let blacklist = []
  const models = []
  const seen = new Set()
  for (const group of groups) {
    const table = group?.task_default_model_map
    if (table !== null && typeof table === 'object' && typeof table.blacklist === 'string' && table.blacklist !== '') {
      blacklist = table.blacklist.split(',').map(item => item.trim()).filter(Boolean)
    }
    for (const config of Array.isArray(group?.model_configs) ? group.model_configs : []) {
      const entry = mapOne(config)
      if (entry === null || seen.has(entry.id)) continue
      seen.add(entry.id)
      models.push(entry)
    }
  }
  const kept = models.filter(entry => !blacklist.includes(entry.id))
  return { models: kept, blacklist }
}

export function textOnlyOf(entry) {
  if (entry === null || entry === undefined) return false
  return entry.vision !== true
}

export async function fetchRemoteModels(accessToken) {
  const url = new URL(ENDPOINTS.modelConfig)
  url.searchParams.set('localVersion', '0')
  url.searchParams.set('pluginVersion', `CLI.${CLIENT_VERSION}`)
  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`模型目录接口返回 HTTP ${response.status}`)
  const raw = await response.json().catch(() => null)
  if (raw === null || typeof raw !== 'object') throw new Error('模型目录接口的响应不是 JSON')
  if (raw.code !== 200) throw new Error(`模型目录接口返回 code=${String(raw.code)}`)
  const mapped = mapModelConfig(raw)
  if (mapped.models.length === 0) throw new Error('模型目录接口没给出任何模型')
  return mapped
}

/**
 * 目录来源的优先级：远端 → 落盘缓存 → 静态兜底。兜底时 source 会写明是谁。
 */
export function fallbackCatalog() {
  const cached = readModelCache()
  if (cached !== null) return { models: cached.models, source: 'cache', fetchedAt: cached.fetchedAt }
  return { models: FALLBACK_MODELS.map(entry => ({ ...entry })), source: 'builtin', fetchedAt: 0 }
}

export function rememberCatalog(models) {
  writeModelCache(models)
}
