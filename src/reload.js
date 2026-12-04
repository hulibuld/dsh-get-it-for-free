import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire, registerHooks } from 'node:module'

let inFlight = null
const hooksKey = Symbol.for('get-it-for-free.reload-hooks')
const reloadHooks = globalThis[hooksKey] ??= new Map()

function enableFreshDependencies(packageUrl) {
  if (reloadHooks.has(packageUrl)) return
  const packagePath = fs.realpathSync(fileURLToPath(packageUrl))
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      const parentPath = context.parentURL?.startsWith('file:')
        ? fs.realpathSync(fileURLToPath(new URL(context.parentURL)))
        : null
      const resolvedPath = resolved.url.startsWith('file:')
        ? fs.realpathSync(fileURLToPath(new URL(resolved.url)))
        : null
      if (parentPath === null || resolvedPath === null
        || !parentPath.startsWith(packagePath) || !resolvedPath.startsWith(packagePath)) return resolved
      const generation = new URL(context.parentURL).searchParams.get('ofm-reload')
      if (generation === null) return resolved
      const target = new URL(resolved.url)
      target.searchParams.set('ofm-reload', generation)
      return { ...resolved, url: target.href }
    },
  })
  reloadHooks.set(packageUrl, hook)
}

export function isReloading() {
  return inFlight !== null
}

export function packageUrlOf(entryModuleUrl) {
  return new URL('../', entryModuleUrl).href
}

export function entryUrlOf(entryModuleUrl) {
  return new URL('../index.js', entryModuleUrl).href
}

export function packageCacheKeys(loadCache, packageUrl) {
  const base = decodeURIComponent(packageUrl).replace(/\/+$/, '').toLowerCase() + '/'
  const keys = []
  for (const key of loadCache.keys()) {
    if (typeof key !== 'string') continue
    let normalized
    try { normalized = decodeURIComponent(key).toLowerCase() } catch { normalized = key.toLowerCase() }
    if (normalized.startsWith(base)) keys.push(key)
  }
  return keys
}

export function purgeCaches(internal, packageUrl) {
  const backup = { esm: new Map(), cjs: new Map() }
  const cache = internal?.loadCache
  if (cache !== null && cache !== undefined && typeof cache.keys === 'function'
    && typeof cache.get === 'function' && typeof cache.delete === 'function') {
    const read = key => {
      try { return Map.prototype.get.call(cache, key) } catch { try { return cache.get(key) } catch { return undefined } }
    }
    const drop = key => {
      try { Map.prototype.delete.call(cache, key); return } catch { /* not a real Map — fall through */ }
      try { cache.delete(key) } catch { /* best effort */ }
    }
    for (const key of packageCacheKeys(cache, packageUrl)) {
      backup.esm.set(key, read(key))
      drop(key)
    }
  }
  const require = createRequire(import.meta.url)
  for (const key of backup.esm.keys()) {
    try {
      const filePath = fileURLToPath(key)
      if (require.cache[filePath] !== undefined) {
        backup.cjs.set(filePath, require.cache[filePath])
        delete require.cache[filePath]
      }
    } catch {
    }
  }
  return backup
}

export function restoreCaches(internal, backup) {
  const cache = internal?.loadCache
  for (const [key, job] of backup.esm) {
    try { Map.prototype.set.call(cache, key, job) } catch { try { cache.set(key, job) } catch { /* best effort */ } }
  }
  const require = createRequire(import.meta.url)
  for (const [filePath, module] of backup.cjs) require.cache[filePath] = module
}

export function selfReload(ctx, options = {}) {
  if (inFlight !== null) return inFlight
  inFlight = (async () => {
    const logger = options.logger ?? console
    const packageUrl = options.packageUrl ?? packageUrlOf(import.meta.url)
    const entryUrl = options.entryUrl ?? entryUrlOf(import.meta.url)
    const loader = ctx.loader
    const registry = ctx.registry
    if (loader === undefined || registry === undefined) {
      return { ok: false, error: 'no loader/registry on this context', restored: false }
    }
    const previous = ctx.fiber?.runtime?.callback
    if (previous === undefined || previous === null) {
      return { ok: false, error: 'no runtime to reload (plugin was not registered the ordinary way)', restored: false }
    }
    const runtime = registry.get(previous)
    const fibers = [...(runtime?.fibers ?? [])].map(fiber => {
      const entry = fiber.entry?.fiber?.uid === fiber.uid ? fiber.entry : undefined
      const plugin = typeof previous === 'function'
        ? { apply: previous, inject: { ...fiber.inject }, Config: runtime.Config, name: runtime.name }
        : previous
      return { fiber, entry, plugin, config: entry === undefined ? fiber._config : entry.options.config }
    })
    if (fibers.length === 0) {
      return { ok: false, error: 'runtime has no live fibers', restored: false }
    }
    const internal = loader.internal
    const backup = purgeCaches(internal, packageUrl)
    logger.info?.(`get-it-for-free: hot reload purging ${backup.esm.size} cached module(s)`)
    if (backup.esm.size === 0 && internal?.loadCache instanceof Map) {
      const sample = [...internal.loadCache.keys()].slice(0, 6).map(key => String(key).slice(-70))
      globalThis[Symbol.for('get-it-for-free.purge-sample')] = { packageUrl: packageUrl.slice(-70), sample }
    }
    const importFresh = async url => loader.unwrapExports(await loader.import(url, () => []))
    let replacement
    let busted = false
    try {
      replacement = await importFresh(entryUrl)
      if (replacement === undefined || typeof replacement.apply !== 'function') {
        throw new Error('reloaded module does not export apply()')
      }
      if (backup.esm.size === 0 || replacement === previous || replacement.apply === previous
        || (typeof previous.apply === 'function' && replacement.apply === previous.apply)) {
        enableFreshDependencies(packageUrl)
        const freshUrl = new URL(entryUrl)
        freshUrl.searchParams.set('ofm-reload', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        replacement = await importFresh(freshUrl.href)
        busted = true
        if (replacement === undefined || typeof replacement.apply !== 'function') {
          throw new Error('reloaded module does not export apply()')
        }
        if (replacement === previous || replacement.apply === previous
          || (typeof previous.apply === 'function' && replacement.apply === previous.apply)) {
          throw new Error('replacement is still the previous plugin after cache invalidation')
        }
      }
      if (options.expectedVersion !== undefined && replacement.version !== options.expectedVersion) {
        throw new Error(`activation version mismatch: expected ${options.expectedVersion}, got ${String(replacement.version ?? '(missing)')}`)
      }
    } catch (error) {
      restoreCaches(internal, backup)
      return { ok: false, error: `re-import failed, old code still running (${error?.message ?? error})`, restored: true }
    }
    globalThis[Symbol.for('get-it-for-free.last-reload')] = { at: Date.now(), purged: backup.esm.size, busted }
    try {
      registry.delete(previous)
      await Promise.all(fibers.map(({ fiber }) => fiber.await()))
    } catch (error) {
      logger.warn?.(`get-it-for-free: hot reload dispose reported ${error?.message ?? error}`)
    }
    try {
      const created = []
      for (const { fiber, entry, config } of fibers) {
        const registered = fiber.parent.registry.plugin(replacement, config)
        const fresh = registered.ctx.fiber
        if (entry !== undefined) {
          fresh.entry = entry
          entry.fiber = fresh
        }
        created.push(fresh)
      }
      await Promise.all(created.map(fiber => fiber.await()))
      logger.info?.(`get-it-for-free: hot reload complete, ${created.length} fiber(s) re-registered`)
      return { ok: true, version: String(replacement.version ?? ''), fibers: created.length }
    } catch (error) {
      restoreCaches(internal, backup)
      try {
        registry.delete(replacement)
      } catch { /* may never have started */ }
      try {
        const restored = []
        for (const { fiber, entry, plugin, config } of fibers) {
          const registered = fiber.parent.registry.plugin(plugin, config)
          const fresh = registered.ctx.fiber
          if (entry !== undefined) {
            fresh.entry = entry
            entry.fiber = fresh
          }
          restored.push(fresh)
        }
        await Promise.all(restored.map(fiber => fiber.await()))
        return { ok: false, error: `new code failed to start, previous version restored (${error?.message ?? error})`, restored: true }
      } catch (restoreError) {
        return {
          ok: false,
          error: `new code failed to start (${error?.message ?? error}); runtime restore failed too (${restoreError?.message ?? restoreError})`,
          restored: false,
        }
      }
    }
  })()
  return inFlight.finally(() => { inFlight = null })
}

export function watchPackage(packageDir, { onChange, logger = console, debounceMs = 600 } = {}) {
  let timer
  let paused = false
  let watcher
  try {
    watcher = fs.watch(packageDir, { recursive: true })
  } catch (error) {
    logger.warn?.(`get-it-for-free: could not watch ${packageDir} (${error?.message ?? error})`)
    return () => {}
  }
  const schedule = () => {
    if (paused) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      if (paused) return
      onChange?.()
    }, debounceMs)
    timer.unref?.()
  }
  watcher.on('change', schedule)
  watcher.on('error', error => logger.warn?.(`get-it-for-free: watcher error (${error?.message ?? error})`))
  return () => {
    paused = true
    clearTimeout(timer)
    try { watcher.close() } catch { /* already closed */ }
  }
}