import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REGISTRY_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'registry.json')

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  for (const child of Object.values(value)) deepFreeze(child)
  return Object.freeze(value)
}

export const PROVIDERS = deepFreeze(JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')))

const BY_ID = new Map(PROVIDERS.map(provider => [provider.id, provider]))

const SEARCH_TEXT = new Map(PROVIDERS.map(provider => [provider.id, [
  provider.id,
  provider.name,
  provider.website,
  provider.notes,
  provider.auth.env ?? '',
  ...provider.models.map(model => `${model.id} ${model.name}`),
].join(' ').toLowerCase()]))

function resolve(provider) {
  if (typeof provider === 'string') return BY_ID.get(provider.trim()) ?? null
  if (provider !== null && typeof provider === 'object' && typeof provider.id === 'string') {
    return BY_ID.get(provider.id) ?? null
  }
  return null
}

export function getProvider(id) {
  return typeof id === 'string' ? BY_ID.get(id.trim()) ?? null : null
}

export function listProviders({ category, format, authKind, search } = {}) {
  const needle = typeof search === 'string' ? search.trim().toLowerCase() : ''
  return PROVIDERS.filter(provider => {
    if (category !== undefined && provider.category !== category) return false
    if (format !== undefined && provider.format !== format) return false
    if (authKind !== undefined && provider.auth.kind !== authKind) return false
    if (needle === '') return true
    return SEARCH_TEXT.get(provider.id).includes(needle)
  })
}

export function providerModelId(providerId, modelId) {
  const provider = typeof providerId === 'string' ? BY_ID.get(providerId.trim()) : undefined
  const model = typeof modelId === 'string' ? modelId.trim() : ''
  if (provider === undefined || model === '') return null
  return `${provider.id}/${model}`
}

export function defaultHeaders(provider, apiKey) {
  const record = resolve(provider)
  if (record === null) return {}
  const headers = {}
  for (const [name, value] of Object.entries(record.headers ?? {})) headers[name.toLowerCase()] = value
  if (record.format === 'anthropic-messages') headers['anthropic-version'] = '2023-06-01'
  headers['content-type'] = 'application/json'
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (key !== '' && record.auth.kind === 'apiKey') {
    if (record.format === 'anthropic-messages') headers['x-api-key'] = key
    else headers.authorization = `Bearer ${key}`
  }
  return headers
}

const CHAT_PATHS = Object.freeze({
  'openai-chat': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/messages',
})

export function chatEndpoint(provider, modelId) {
  const record = resolve(provider)
  if (record === null) return null
  const base = typeof record.baseUrl === 'string' ? record.baseUrl.trim().replace(/\/+$/, '') : ''
  const suffix = CHAT_PATHS[record.format]
  if (base === '' || suffix === undefined) return null
  return `${base}${suffix}`
}

export function modelsEndpoint(provider) {
  const record = resolve(provider)
  if (record === null || typeof record.modelsUrl !== 'string') return null
  const url = record.modelsUrl.trim()
  return url === '' ? null : url
}