const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000
const ERROR_COOLDOWN_MS = 60_000

export function normalizeResultUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim())
    parsed.hash = ''
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'spm']) {
      parsed.searchParams.delete(key)
    }
    return parsed.href.replace(/\/+$/, '')
  } catch {
    return String(rawUrl ?? '').trim()
  }
}

export function dedupeSources(items, limit = 8) {
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(items) ? items : []) {
    const rawUrl = String(item?.url ?? '').trim()
    const title = String(item?.title ?? rawUrl).trim()
    const snippet = String(item?.snippet ?? '').trim()
    const key = rawUrl ? normalizeResultUrl(rawUrl) : (item?.summaryOnly && snippet ? `summary:${title}:${snippet.slice(0, 64)}` : '')
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      title,
      url: rawUrl,
      snippet,
      ...(item.engine ? { engine: item.engine } : {}),
      ...(item.summaryOnly ? { summaryOnly: true } : {}),
    })
    if (out.length >= limit) break
  }
  return out
}

const DEFAULT_MAX_CACHE_ENTRIES = 100

export function createSearchRouter({ engines = [], cacheTtlMs = DEFAULT_CACHE_TTL_MS, maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES } = {}) {
  const engineMap = new Map(engines.map(e => [e.id, e]))
  const cooldownUntil = new Map()
  const lastErrors = new Map()
  const cache = new Map()
  const inFlight = new Map()

  const isCooling = (id, now = Date.now()) => {
    const until = cooldownUntil.get(id) ?? 0
    if (until <= now) {
      cooldownUntil.delete(id)
      return false
    }
    return true
  }

  const writeCache = (key, value) => {
    if (cache.has(key)) cache.delete(key)
    else if (cache.size >= maxCacheEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
    cache.set(key, { at: Date.now(), value })
  }

  const executeSearch = async (cleanQuery, activeIds, cacheKey, limit, signal) => {
    const now = Date.now()
    const errors = []
    for (const id of activeIds) {
      const engine = engineMap.get(id)
      if (typeof engine.isConfigured === 'function' && !engine.isConfigured()) continue
      if (isCooling(id, now)) {
        errors.push({ engine: id, error: 'cooling_down' })
        continue
      }
      try {
        const raw = await engine.search(cleanQuery, { limit, signal })
        const sources = dedupeSources(raw.map(r => ({ ...r, engine: id })), limit)
        if (sources.length > 0) {
          lastErrors.delete(id)
          const value = { sources, engine: id, cached: false, errors }
          writeCache(cacheKey, value)
          return value
        }
        errors.push({ engine: id, error: 'empty_results' })
      } catch (error) {
        const msg = String(error?.message ?? error)
        lastErrors.set(id, msg)
        if (error?.code !== 'COOLDOWN') {
          const cd = error?.code === 'RATE_LIMIT' ? RATE_LIMIT_COOLDOWN_MS : ERROR_COOLDOWN_MS
          cooldownUntil.set(id, Date.now() + cd)
        }
        errors.push({ engine: id, error: msg })
      }
    }
    return { sources: [], engine: '', cached: false, errors }
  }

  const search = async (query, { order, disabled = new Set(), limit = 8, signal, bypassCache = false } = {}) => {
    const cleanQuery = String(query ?? '').trim()
    if (!cleanQuery) return { sources: [], engine: '', cached: false, errors: [] }
    const ids = Array.isArray(order) && order.length > 0 ? order : [...engineMap.keys()]
    const activeIds = ids.filter(id => !disabled.has(id) && engineMap.has(id))
    const cacheKey = `${cleanQuery.toLowerCase()}::${limit}::${activeIds.join(',')}`
    const now = Date.now()
    if (!bypassCache) {
      const hit = cache.get(cacheKey)
      if (hit && (now - hit.at) < cacheTtlMs) {
        cache.delete(cacheKey)
        cache.set(cacheKey, hit)
        return { ...hit.value, cached: true }
      }
      if (hit) cache.delete(cacheKey)
      const pending = inFlight.get(cacheKey)
      if (pending) return pending
    }
    const run = executeSearch(cleanQuery, activeIds, cacheKey, limit, signal)
    if (!bypassCache) {
      inFlight.set(cacheKey, run)
      run.finally(() => { if (inFlight.get(cacheKey) === run) inFlight.delete(cacheKey) })
    }
    return run
  }

  return {
    search,
    testEngine: async (id, query = 'DeepSeek') => {
      const engine = engineMap.get(id)
      if (!engine) throw new Error(`未知的搜索引擎: ${id}`)
      const startedAt = Date.now()
      const raw = await engine.search(query, { limit: 3 })
      const sources = dedupeSources(raw, 3)
      lastErrors.delete(id)
      cooldownUntil.delete(id)
      return { ok: sources.length > 0, engine: id, count: sources.length, elapsedMs: Date.now() - startedAt, sources }
    },
    engineStatuses: (now = Date.now()) => [...engineMap.values()].map(e => ({
      id: e.id,
      name: e.name,
      auth: e.auth ?? 'none',
      configured: typeof e.isConfigured === 'function' ? e.isConfigured() : true,
      cooling: isCooling(e.id, now),
      cooldownUntil: cooldownUntil.get(e.id) ?? 0,
      lastError: lastErrors.get(e.id) ?? '',
    })),
    clearCache: () => cache.clear(),
  }
}
