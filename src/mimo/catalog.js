// That inference was tested against a real signed-in credential on 2026-10-12

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MIMO_SERVER } from './session.js'

export const MIMO_PROVIDER = 'mimo'

export const MIMO_DISPLAY_NAME = 'MiMo'

const DEFAULT_CONTEXT_WINDOW = 262144

const DEFAULT_MAX_TOKENS = 65536

// over it is an open question that must be measured rather than assumed; see
export const FALLBACK_MIMO_MODELS = [
  {
    id: 'mimo-v2.6-flash',
    name: 'MiMo V2.6 Flash',
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
    supportsImages: true,
    displayRatio: 0.4,
  },
  {
    id: 'mimo-v2.6-pro',
    name: 'MiMo V2.6 Pro',
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
    supportsImages: true,
    displayRatio: 1,
  },
]

const BUILTIN_BY_ID = new Map(FALLBACK_MIMO_MODELS.map(entry => [entry.id, entry]))

export function desktopCatalogCandidates(env = process.env) {
  const out = []
  const override = env.MIMO_CATALOG_JSON
  if (typeof override === 'string' && override.trim().length > 0) out.push(override.trim())
  const home = env.HOME ?? env.USERPROFILE
  if (typeof home === 'string' && home.length > 0) {
    out.push(join(home, 'Library', 'Application Support', 'Xiaomi MiMo', 'model-catalog.json'))
    out.push(join(home, '.config', 'Xiaomi MiMo', 'model-catalog.json'))
  }
  const appData = env.APPDATA
  if (typeof appData === 'string' && appData.length > 0) {
    out.push(join(appData, 'Xiaomi MiMo', 'model-catalog.json'))
  }
  return [...new Set(out)]
}

export function readDesktopCatalog(env = process.env) {
  for (const path of desktopCatalogCandidates(env)) {
    if (!existsSync(path)) continue
    let parsed
    try {
      parsed = JSON.parse(readFileSync(path, 'utf-8'))
    } catch {
      continue
    }
    const array = Array.isArray(parsed?.models) ? parsed.models : undefined
    if (array === undefined) continue
    const models = array
      .filter(isChatModel)
      .map(normalizeGatewayModel)
      .filter(entry => entry !== undefined)
    if (models.length === 0) continue
    return {
      models,
      accountId: typeof parsed?.account === 'string' ? parsed.account : undefined,
      path,
    }
  }
  return undefined
}

export function describeModel(id) {
  return (
    BUILTIN_BY_ID.get(id) ?? {
      id,
      name: id,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAX_TOKENS,
      supportsImages: true,
      displayRatio: undefined,
    }
  )
}

export function displayNameOf(info) {
  const ratio = info.displayRatio
  if (typeof ratio !== 'number') return info.name
  return `${info.name} · x${ratio.toFixed(2)}`
}

function idOf(entry) {
  if (typeof entry === 'string') return entry.length > 0 ? entry : undefined
  if (entry === null || typeof entry !== 'object') return undefined
  for (const key of ['id', 'model', 'modelId', 'name']) {
    const value = entry[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

export function findModelArray(parsed) {
  if (parsed === null || parsed === undefined) return undefined
  if (Array.isArray(parsed)) return parsed
  if (typeof parsed !== 'object') return undefined
  const candidates = [
    parsed.data,
    parsed.data?.models,
    parsed.data?.list,
    parsed.models,
    parsed.list,
  ]
  for (const c of candidates) {
    if (Array.isArray(c)) return c
  }
  return undefined
}

const RETIRED_MIMO_MODEL_RE = /^mimo-v2\.5(?:[.-]|$)/i

export function isRetiredModel(id) {
  return typeof id === 'string' && RETIRED_MIMO_MODEL_RE.test(id.trim())
}

export function normalizeGatewayModel(entry) {
  const id = idOf(entry)
  if (id === undefined || isRetiredModel(id)) return undefined
  const source = entry !== null && typeof entry === 'object' ? entry : {}
  const builtin = BUILTIN_BY_ID.get(id)
  const num = (...keys) => {
    for (const k of keys) {
      const v = source[k]
      if (typeof v === 'number' && Number.isFinite(v)) return v
    }
    return undefined
  }
  const str = (...keys) => {
    for (const k of keys) {
      const v = source[k]
      if (typeof v === 'string' && v.length > 0) return v
    }
    return undefined
  }
  const contextWindow =
    num('contextWindow', 'context_length', 'contextLength', 'maxContextTokens') ??
    builtin?.contextWindow ??
    DEFAULT_CONTEXT_WINDOW
  const maxTokens =
    num('maxTokens', 'max_tokens', 'maxOutputTokens') ?? builtin?.maxTokens ?? DEFAULT_MAX_TOKENS
  let supportsImages
  if (typeof source.supportsImages === 'boolean') supportsImages = source.supportsImages
  else if (Array.isArray(source.input)) supportsImages = source.input.includes('image')
  else if (Array.isArray(source.modalities)) supportsImages = source.modalities.includes('image')
  else if (builtin !== undefined) supportsImages = builtin.supportsImages
  return {
    id,
    name: str('displayName', 'label', 'title') ?? builtin?.name ?? id,
    contextWindow,
    maxTokens,
    supportsImages,
    displayRatio: num('displayRatio', 'ratio') ?? builtin?.displayRatio,
  }
}

export function isChatModel(entry) {
  const id = idOf(entry)
  if (id !== undefined && isRetiredModel(id)) return false
  if (entry === null || typeof entry !== 'object') return typeof entry === 'string'
  const modelType = entry.modelType
  if (typeof modelType === 'string' && modelType.length > 0) {
    return modelType.toLowerCase() === 'text'
  }
  const kind = entry.type ?? entry.kind ?? entry.category ?? entry.modality
  if (typeof kind !== 'string') return true
  const k = kind.toLowerCase()
  if (/asr|tts|speech|audio|image|vision-only|embedding|rerank/.test(k)) return false
  return true
}

export class MiMoCatalog {
  #models
  #source
  constructor(models = FALLBACK_MIMO_MODELS, source = 'builtin') {
    const initial = Array.isArray(models)
      ? models.filter(e => e !== undefined && !isRetiredModel(e?.id))
      : []
    this.#models = initial.length > 0 ? [...initial] : [...FALLBACK_MIMO_MODELS]
    this.#source = source
  }
  current() {
    return [...this.#models]
  }
  source() {
    return this.#source
  }
  has(id) {
    return this.#models.some(entry => entry.id === id)
  }
  find(id) {
    return this.#models.find(entry => entry.id === id)
  }
  adoptGatewayModels(entries) {
    return this.#adopt(entries, 'gateway')
  }
  adoptDesktopModels(entries) {
    return this.#adopt(entries, 'desktop')
  }
  #adopt(entries, source) {
    const usable = Array.isArray(entries)
      ? entries.filter(e => e !== undefined && !isRetiredModel(e?.id))
      : []
    // Preserve last valid catalog on empty/failed refresh rather than overwriting with stale/empty entries.
    if (usable.length === 0) return false
    this.#models = [...usable]
    this.#source = source
    return true
  }
  async refreshFromGateway(
    session,
    { signal, paths = GATEWAY_MODEL_PATHS, baseUrl = session?.serverUrl ?? MIMO_SERVER } = {},
  ) {
    if (session === undefined || session === null) return false
    for (const path of paths) {
      let parsed
      try {
        const response = await session.request(`${baseUrl}${path}`, {
          headers: { Accept: 'application/json' },
          signal,
        })
        if (!response.ok) {
          try {
            await response.arrayBuffer()
          } catch {}
          if (response.status === 401 || response.status === 403) return false
          continue
        }
        const text = await response.text()
        if (!text.trimStart().startsWith('{') && !text.trimStart().startsWith('[')) continue
        parsed = JSON.parse(text)
      } catch {
        continue
      }
      const array = findModelArray(parsed)
      if (array === undefined) continue
      const normalized = array
        .filter(isChatModel)
        .map(normalizeGatewayModel)
        .filter(e => e !== undefined)
      if (this.adoptGatewayModels(normalized)) return true
    }
    return false
  }
}

// **Measured on 2026-10-12 with a valid signed-in credential: every one of these
export const GATEWAY_MODEL_PATHS = ['/api/route/models', '/api/route/model/list', '/api/models']