import path from 'node:path'
import { readJsonObjectSync, resolveDataDir, writeJsonAtomicSync } from '../sdk/store.js'
import { createBingEngine } from './engines/bing.js'
import { createDdgEngine } from './engines/ddg.js'
import { createDeepSeekWebSearchEngine } from './engines/deepseek-web.js'
import { createSearxngEngine, normalizeSearxngUrl } from './engines/searxng.js'
import { createSearchRouter } from './router.js'

export const SEARCH_PROVIDER_ID = 'get-it-for-free-search'
const DEFAULT_ORDER = ['ddg', 'bing', 'searxng', 'deepseek-web']

export function searchSettingsPath(env = process.env) {
  return path.join(resolveDataDir(env), 'search-settings.json')
}

export function readSearchSettings(env = process.env) {
  const raw = readJsonObjectSync(searchSettingsPath(env)) ?? {}
  return {
    enabled: raw.enabled === true,
    order: Array.isArray(raw.order) && raw.order.length > 0 ? raw.order : DEFAULT_ORDER,
    disabledEngines: Array.isArray(raw.disabledEngines) ? raw.disabledEngines.filter(x => typeof x === 'string') : ['deepseek-web'],
    searxngUrl: typeof raw.searxngUrl === 'string' ? raw.searxngUrl : '',
  }
}

export function writeSearchSettings(patch, env = process.env) {
  const next = { ...readSearchSettings(env), ...patch }
  writeJsonAtomicSync(searchSettingsPath(env), next, { mode: 0o600 })
  return next
}

export function createBuiltinSearch({ ctx, env = process.env, getDeepSeekWeb, fetchImpl = fetch, logger = console } = {}) {
  const router = createSearchRouter({
    engines: [
      createDdgEngine({ fetchImpl }),
      createBingEngine({ fetchImpl }),
      createSearxngEngine({ getBaseUrl: () => readSearchSettings(env).searxngUrl, fetchImpl }),
      createDeepSeekWebSearchEngine({ getDeepSeekWeb }),
    ],
  })

  let hostRegistration = null
  const webService = () => (typeof ctx?.get === 'function' ? ctx.get('web') : ctx?.web)
  const hostSupported = () => typeof webService()?.registerSearchProvider === 'function'

  const syncRegistration = () => {
    const cfg = readSearchSettings(env)
    if (!cfg.enabled) {
      try { hostRegistration?.() } catch { /* ignore */ }
      hostRegistration = null
      return
    }
    if (hostRegistration !== null || !hostSupported()) return
    try {
      hostRegistration = webService().registerSearchProvider({
        id: SEARCH_PROVIDER_ID,
        name: 'Get It For Free · 免 Key 搜索',
        search: async (query, opts = {}) => {
          const current = readSearchSettings(env)
          const res = await router.search(query, {
            order: current.order,
            disabled: new Set(current.disabledEngines),
            limit: Number(opts?.limit ?? 8),
            signal: opts?.signal,
          })
          return { sources: res.sources, engine: res.engine }
        },
      })
    } catch (error) {
      logger.warn?.(`get-it-for-free: registerSearchProvider skipped (${error?.message ?? error})`)
    }
  }

  // Non-preemptive: only registers if user explicitly enabled it before
  syncRegistration()

  return {
    status() {
      const cfg = readSearchSettings(env)
      const disabled = new Set(cfg.disabledEngines)
      return {
        providerId: SEARCH_PROVIDER_ID,
        enabled: cfg.enabled,
        hostSupported: hostSupported(),
        registered: hostRegistration !== null,
        order: cfg.order,
        searxngUrl: cfg.searxngUrl,
        engines: router.engineStatuses().map(e => ({ ...e, enabled: !disabled.has(e.id) })),
      }
    },
    updateConfig(patch) {
      const searxngUrl = typeof patch?.searxngUrl === 'string' ? normalizeSearxngUrl(patch.searxngUrl) : undefined
      const next = writeSearchSettings({
        ...(typeof patch?.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
        ...(Array.isArray(patch?.order) ? { order: patch.order } : {}),
        ...(Array.isArray(patch?.disabledEngines) ? { disabledEngines: patch.disabledEngines } : {}),
        ...(searxngUrl !== undefined ? { searxngUrl } : {}),
      }, env)
      router.clearCache()
      syncRegistration()
      return { ok: true, config: next, status: this.status() }
    },
    testEngine: (id, query) => router.testEngine(id, query),
    search: (query, opts = {}) => {
      const cfg = readSearchSettings(env)
      return router.search(query, {
        order: cfg.order,
        disabled: new Set(cfg.disabledEngines),
        ...opts,
      })
    },
    dispose() {
      try { hostRegistration?.() } catch { /* ignore */ }
      hostRegistration = null
    },
  }
}
