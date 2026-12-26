import { CAPY_CACHE_TTL } from './config.js'

export function isQualifiedAdFreeModel(item) {
  if (!item || typeof item !== 'object') return false
  if (item.ads !== true) return false
  if (item.auth !== 'capy') return false
  if (item.byok !== false) return false
  if (item.unavailable != null) return false
  if (item.route?.kind !== 'capy') return false
  if (item.route?.locked !== false) return false
  if (item.route?.skipped != null) return false
  const p = item.pricing
  if (!p || typeof p !== 'object') return false
  return p.input === 0 && p.output === 0 && p.cacheRead === 0
}

export function normalizeCapyModel(item) {
  const id = String(item.id ?? item.modelId ?? '').trim()
  const name = String(item.name ?? item.displayName ?? id).trim()
  const contextWindow = Number(item.limits?.contextWindow ?? item.limits?.context ?? item.contextWindow ?? 128_000)
  const maxOutputTokens = Number(item.limits?.maxOutputTokens ?? item.limits?.output ?? item.maxOutputTokens ?? 8_192)
  const efforts = Array.isArray(item.efforts) ? item.efforts.filter(x => typeof x === 'string') : []
  const defaultEffort = typeof item.defaultEffort === 'string' ? item.defaultEffort : (efforts[0] ?? '')
  return {
    id,
    name,
    contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 128_000,
    maxOutputTokens: Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 8_192,
    efforts,
    defaultEffort,
  }
}

export function filterFreeAdModels(rawList) {
  const list = Array.isArray(rawList) ? rawList : []
  return list
    .filter(isQualifiedAdFreeModel)
    .map(normalizeCapyModel)
    .filter(m => m.id !== '')
}

export function createCapyCatalog({ session, proxy } = {}) {
  let models = []
  let fetchedAt = 0
  let lastError = ''

  const refresh = async ({ force = false } = {}) => {
    if (!session.isSignedIn() || !proxy.isQualified()) {
      models = []
      fetchedAt = 0
      lastError = !proxy.isQualified() ? '出口地区不合格或未配置' : '尚未登录'
      return { ok: false, models: [], error: lastError }
    }
    const now = Date.now()
    if (!force && fetchedAt > 0 && (now - fetchedAt) < CAPY_CACHE_TTL.catalogMs) {
      return { ok: true, models, cached: true }
    }
    try {
      const { orgId } = await session.resolveOrgAndProject({ force })
      const res = await session.appFetch(`/app/models?orgId=${encodeURIComponent(orgId)}`, { method: 'GET' })
      if (!res.ok) throw new Error(`拉取 Capy 模型目录失败 (${res.status})`)
      const data = await res.json()
      const rawList = Array.isArray(data) ? data : (Array.isArray(data?.models) ? data.models : [])
      models = filterFreeAdModels(rawList)
      fetchedAt = Date.now()
      lastError = models.length === 0 ? '当前账号暂无可用的广告零价模型' : ''
      return { ok: true, models, error: lastError }
    } catch (error) {
      models = []
      fetchedAt = 0
      lastError = String(error?.message ?? error)
      return { ok: false, models: [], error: lastError }
    }
  }

  return {
    refresh,
    getModels: () => models,
    getLastError: () => lastError,
    clear() {
      models = []
      fetchedAt = 0
      lastError = ''
    },
  }
}
