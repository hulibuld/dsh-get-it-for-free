import fs from 'node:fs'
import path from 'node:path'
import { resolveAttributionUserAgent } from './adapter/kernel.js'
import { ROUTE_LABELS, ROUTE_MAIN, ROUTE_REGION } from './src/adapter.js'
import { mountOptionalChannels } from './src/app/channels.js'
import {
  ANNOUNCEMENT_VERSION,
  ENTRY_URL,
  MANAGED_MESSAGE,
  PKG_DIR,
  PKG_URL,
  distributionOf,
  sweepAppleDoubleFiles,
  version,
} from './src/app/constants.js'
import { createEacController, createEgressController, createForwardController } from './src/app/controllers.js'
import {
  OPTIMIZATION_KINDS,
  admissionMessage,
  clientSnippets,
  httpError,
  imageResolver,
  positiveOr,
  publicLocalOptimize,
  publicTokenSaver,
} from './src/app/helpers.js'
import { createModelRefreshController } from './src/app/model-refresh.js'
import { createCodeArtsSweep, createQoderCheckinSweep, loadCliAccounts } from './src/app/sweeps.js'
import { createModelRuntime, createRuntimeStores } from './src/core/runtime.js'
import { buildStats } from './src/core/stats.js'
import { egressActive, egressFetch } from './src/egress.js'
import { AnnouncementFeed } from './src/feed.js'
import { tokenMatches } from './src/launch-token.js'
import { createPushHub } from './src/push.js'
import { isReloading, selfReload, watchPackage } from './src/reload.js'
import { createApiRoutes } from './src/routes/index.js'
import { DATA_DIR_NAME, LEGACY_DATA_DIR_NAME, resolveDshHome } from './src/sdk/store.js'
import { configureSessionMaintenance, createSessionMaintenance } from './src/session-maintenance.js'
import { CAVEMAN_LEVELS, PONYTAIL_LEVELS } from './src/token-saver/prompts.js'
import { connectionAdmissionView, presentedToken, rejectionFor } from './src/trust.js'
import { unlockSealedLane } from './src/vault.js'

export { fromOpenAiMessages } from './src/core/completion.js'
export { buildStats }
export { version, ANNOUNCEMENT_VERSION, createApiRoutes }

export const name = 'get-it-for-free'
export const inject = ['llm']

export function apply(ctx, config) {
  const logger = ctx.logger ?? console
  try {
    const swept = sweepAppleDoubleFiles(PKG_DIR)
    if (swept > 0) logger.warn?.(`[get-it-for-free] cleaned ${swept} macOS AppleDouble file(s) that break plugin metadata`)
  } catch {
  }
  const home = resolveDshHome()
  const dataDir = path.resolve(home, DATA_DIR_NAME)
  const legacyDataDir = path.resolve(home, LEGACY_DATA_DIR_NAME)
  if (!fs.existsSync(dataDir) && fs.existsSync(legacyDataDir)) {
    try {
      fs.cpSync(legacyDataDir, dataDir, { recursive: true, preserveTimestamps: true })
    } catch {
    }
  }
  fs.mkdirSync(dataDir, { recursive: true })
  const packageVersion = version
  const generation = (globalThis[Symbol.for('get-it-for-free.generation')] ?? 0) + 1
  globalThis[Symbol.for('get-it-for-free.generation')] = generation
  const stores = createRuntimeStores({ dataDir, logger })
  const { settings, stats, availability } = stores
  if (generation > 1) {
    settings.update({ reloadedAt: Date.now(), reloadCount: generation - 1 })
    settings.flush()
  }
  const distribution = distributionOf(config, settings)
  const managed = distribution === 'managed'
  const profileNameOf = () => {
    const context = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
    return typeof context?.name === 'string' ? context.name : undefined
  }
  const sealedCredentialOf = () => unlockSealedLane({ profileName: profileNameOf() })
  const eac = createEacController({ sealedCredentialOf })
  const push = createPushHub({ logger })
  const ackedIds = () => new Set(Array.isArray(settings.get().announcementsAcked) ? settings.get().announcementsAcked : [])
  const feed = new AnnouncementFeed({
    settings: () => settings.get(),
    cacheFile: path.join(dataDir, 'feed.json'),
    onArrival: items => push.emit('announcements', { items, unread: feedView().unread }),
    log: message => logger.info?.(message),
  })
  feed.load()
  const MANAGED_FEED_VIEW = { items: [], unread: 0, fetchedAt: 0, source: 'managed', error: '', lastError: '' }
  const feedView = () => managed ? MANAGED_FEED_VIEW : feed.view({ ackedIds: ackedIds() })

  let disposed = false
  const modelRuntime = createModelRuntime({
    ...stores,
    logger,
    attributionUserAgent: '',
    resolveImage: imageResolver(ctx, logger),
    sealedCredential: sealedCredentialOf,
    onSealedUnavailable: () => logger.warn?.('get-it-for-free: the sealed lane is not available in this composition (no recognized host profile); its models stay hidden'),
    onTopology: () => emitTopology(),
  })
  const { state, adapter, refreshCatalog, refreshAvailability, watchEgress, publicModelRows } = modelRuntime
  const routes = () => Object.keys(state().membership)
  const registration = ctx.llm.registerAdapter([ROUTE_MAIN, ROUTE_REGION], adapter)
  ctx.llm.registerConfigurableProviders?.([
    { provider: ROUTE_MAIN, displayName: ROUTE_LABELS[ROUTE_MAIN], settingsNs: ctx.fiber?.entry?.options?.id ?? name, settingsPath: [] },
  ])
  ctx.llm.registerModelDiscovery?.(ctx.fiber?.entry?.options?.id ?? name, async () => {
    await refreshCatalog({ probe: true, force: true })
    const advertised = new Set(Object.values(state().membership).flat())
    return modelRuntime.catalog
      .filter(entry => advertised.has(entry.id))
      .map(entry => ({
        id: entry.id,
        name: entry.name,
        contextWindow: entry.contextWindow,
        maxTokens: entry.maxOutput,
        inputModalities: entry.vision ? ['text', 'image'] : ['text'],
      }))
  })
  ctx.on?.('loader/volatile-update', () => registration.replace(routes()))

  const forwardCtl = createForwardController({ settings, logger, runForwarded: modelRuntime.complete, publicModelRows, modelRuntime })
  const egressCtl = createEgressController({ settings, dataDir, logger, watchEgress, modelRuntime, isDisposed: () => disposed })

  let credentialsService
  let credentialRefOf
  const getCredentialRef = async () => {
    if (credentialRefOf === undefined) {
      try {
        credentialRefOf = (await import('@deepseek-ai/dsh-credentials')).credentialRef
      } catch {
        credentialRefOf = null
      }
    }
    return credentialRefOf
  }
  const refOfCodeArts = async refName => {
    const refOf = await getCredentialRef()
    return refOf === null ? refName : refOf(refName)
  }

  let codeArtsSweep = async () => ({ checked: 0, skipped: true, reason: 'channel pack 未挂载' })
  let codeArtsLastSweep = null
  let qoderCheckinSweep = async () => ({ checked: 0, skipped: true, reason: '凭据服务未就绪' })
  let qoderCheckinLast = null
  let channelPack = { state: 'pending', error: '' }
  let channelPackModule
  let channelPackRuntime = null

  const channels = mountOptionalChannels({
    ctx,
    logger,
    settings,
    emitTopology: () => emitTopology(),
    loadCliAccounts: () => loadCliAccounts(() => credentialsService, getCredentialRef),
  })

  async function reloadFromDisk() {
    const result = await selfReload(ctx, { logger, packageUrl: PKG_URL.href, entryUrl: ENTRY_URL })
    if (result.ok) return result
    throw new Error(result.error)
  }
  let watcher
  function syncWatcher() {
    const wanted = settings.get().autoReloadWatch === true
    if (wanted && watcher === undefined) {
      watcher = watchPackage(PKG_DIR, {
        logger,
        onChange: () => {
          if (isReloading()) return
          logger.info?.('get-it-for-free: watched files changed; hot-reloading')
          void reloadFromDisk().catch(error => logger.warn?.(`get-it-for-free: hot reload failed (${error?.message ?? error})`))
        },
      })
    } else if (!wanted && watcher !== undefined) {
      watcher()
      watcher = undefined
    }
  }

  const optional = service => (typeof ctx.get === 'function' ? ctx.get(service) : undefined)
  const fenceConnection = connectionAdmissionView(() => optional('connection'))
  const connectionRpcCall = () => {
    const rpc = optional('connection')?.rpc
    return typeof rpc?.call === 'function' ? rpc.call.bind(rpc) : undefined
  }
  const logAdmissionRejection = surface => ({ status, source, reason }) => {
    logger.warn?.(`get-it-for-free: ${surface} admission rejected status=${status} source=${source} reason=${reason}`)
  }

  ctx.inject(['credentials', 'commands', 'llm'], scoped => {
    let stopped = false
    credentialsService = scoped.credentials
    scoped.effect(() => () => { stopped = true; credentialsService = undefined }, 'get-it-for-free: channel pack')
    codeArtsSweep = createCodeArtsSweep({
      getCredentialsService: () => credentialsService,
      refOfCodeArts,
      isStopped: () => stopped,
      getPool: () => channelPackRuntime?.pool,
      emitTopology: () => emitTopology(),
      logger,
      onResult: result => { codeArtsLastSweep = result },
    })
    const codeArtsTimer = setInterval(() => { void codeArtsSweep() }, 20 * 60 * 1000)
    codeArtsTimer.unref?.()
    const codeArtsWarm = setTimeout(() => { void codeArtsSweep() }, 10 * 1000)
    codeArtsWarm.unref?.()
    scoped.effect(() => () => { clearInterval(codeArtsTimer); clearTimeout(codeArtsWarm) }, 'get-it-for-free: codearts token refresh')

    qoderCheckinSweep = createQoderCheckinSweep({
      getCredentialsService: () => credentialsService,
      refOfCodeArts,
      logger,
      onResult: result => { qoderCheckinLast = result },
    })
    const qoderCheckinTimer = setInterval(() => { void qoderCheckinSweep() }, 30 * 60 * 1000)
    qoderCheckinTimer.unref?.()
    const qoderCheckinWarm = setTimeout(() => { void qoderCheckinSweep() }, 20 * 1000)
    qoderCheckinWarm.unref?.()
    scoped.effect(() => () => { clearInterval(qoderCheckinTimer); clearTimeout(qoderCheckinWarm) }, 'get-it-for-free: qoder daily checkin')

    void import('./vendor/channel-pack/pack.js').then(pack => {
      if (stopped) return
      channelPackModule = pack
      channelPackRuntime = pack.apply(scoped, {
        disableOpencode: true,
        outlet: { active: egressActive, fetch: egressFetch, fetchSigned: (input, init, send) => egressFetch(input, init, send) },
      }) ?? null
      if (stopped) { channelPackRuntime = null; return }
      channelPack = { state: 'ready', error: '' }
      logger.info?.('get-it-for-free: free-channel pack mounted (CodeArts, CodeBuddy, and 11 more)')
    }).catch(error => {
      if (stopped) return
      channelPack = { state: 'failed', error: String(error?.message ?? error).slice(0, 300) }
      logger.warn?.(`get-it-for-free: free-channel pack unavailable (${channelPack.error})`)
    })
  })

  const modelRefresh = createModelRefreshController({
    ctx,
    logger,
    settings,
    routes,
    getChannelPackModule: () => channelPackModule,
    getDeveco: channels.getDeveco,
    connectionRpcCall,
    emitTopology: () => emitTopology(),
    isDisposed: () => disposed,
  })
  const { modelSync } = modelRefresh

  import('@deepseek-ai/dsh-llm').then(mod => {
    if (typeof mod.createUserMessage === 'function') configureSessionMaintenance({ createUserMessage: mod.createUserMessage })
  }).catch(() => {})

  const api = createApiRoutes({
    settings, stats, availability, catalog: () => modelRuntime.catalog, state,
    refreshCatalog, refreshAvailability,
    syncForward: forwardCtl.syncForward,
    syncRelay: forwardCtl.syncRelay,
    syncEgress: egressCtl.syncEgress,
    onVisibilityChanged: () => emitTopology(),
    pool: eac.fetchPoolSnapshot,
    eacAuth: eac.eacAuth,
    mimo: channels.mimo,
    qwenwork: channels.qwenwork,
    deveco: channels.deveco,
    meooWeb: channels.meooWeb,
    cliLane: channels.cliLane,
    refreshCliLane: channels.refreshCliLane,
    modelSync,
    doubao: channels.doubao,
    tokenSaver: {
      get: () => ({ ...publicTokenSaver(settings.get().tokenSaver), savings: buildStats(stats.get(), state().catalog).savings }),
      set: async patch => {
        if (patch === null || typeof patch !== 'object') throw httpError(400, 'the request body must be a JSON object')
        const current = settings.get().tokenSaver ?? {}
        const prompts = { ...(current.prompts ?? {}) }
        if (patch.prompts !== null && typeof patch.prompts === 'object') {
          if (patch.prompts.caveman !== undefined) {
            const level = String(patch.prompts.caveman)
            if (!CAVEMAN_LEVELS.includes(level)) throw httpError(400, `caveman level must be one of ${CAVEMAN_LEVELS.join(', ')}`)
            prompts.caveman = level
          }
          if (patch.prompts.ponytail !== undefined) {
            const level = String(patch.prompts.ponytail)
            if (!PONYTAIL_LEVELS.includes(level)) throw httpError(400, `ponytail level must be one of ${PONYTAIL_LEVELS.join(', ')}`)
            prompts.ponytail = level
          }
        }
        settings.update({ tokenSaver: {
          ...current, prompts,
          ...patch.enabled === undefined ? {} : { enabled: patch.enabled === true },
          ...patch.rtk === undefined ? {} : { rtk: patch.rtk === true },
        } })
        settings.flush()
        return publicTokenSaver(settings.get().tokenSaver)
      },
    },
    localOptimize: {
      get: () => publicLocalOptimize(settings.get().localOptimize),
      set: async patch => {
        if (patch === null || typeof patch !== 'object') throw httpError(400, 'the request body must be a JSON object')
        const current = settings.get().localOptimize ?? {}
        const next = { ...current }
        if (patch.enabled !== undefined) next.enabled = patch.enabled === true
        for (const kind of OPTIMIZATION_KINDS) if (patch[kind] !== undefined) next[kind] = patch[kind] === true
        settings.update({ localOptimize: next })
        settings.flush()
        return publicLocalOptimize(settings.get().localOptimize)
      },
    },
    clients: () => {
      const f = forwardCtl.state()
      return clientSnippets({
        forward: { running: f.forwardRunning, port: f.forwardPort, lan: { running: f.relayRunning, port: f.relayPort, addresses: forwardCtl.lanAddresses() } },
        key: settings.get().forwardKey ?? '',
        lanKey: settings.get().forwardLanKey ?? '',
        models: publicModelRows().map(row => row.id),
      })
    },
    channels: () => channelPack,
    codeArtsRefresh: async options => codeArtsSweep(options),
    codeArtsRefreshLast: () => codeArtsLastSweep,
    qoderCheckin: async options => qoderCheckinSweep(options),
    qoderCheckinLast: () => qoderCheckinLast,
    laneAvailable: () => sealedCredentialOf() !== null,
    forwardInfo: forwardCtl.info,
    egressInfo: egressCtl.info,
    outletStatus: egressCtl.readOutletStatus,
    rotateKey: forwardCtl.rotateKey,
    rotateLanKey: forwardCtl.rotateLanKey,
    testModel: (id, effort, options) => modelRuntime.testModel(id, effort, options),
    meta: () => ({
      version: packageVersion, distribution, generation,
      reloadedAt: settings.get().reloadedAt ?? 0,
      reloadCount: settings.get().reloadCount ?? 0,
      dataDir,
      autoReloadWatch: settings.get().autoReloadWatch === true,
      lastReload: globalThis[Symbol.for('get-it-for-free.last-reload')] ?? undefined,
      purgeSample: globalThis[Symbol.for('get-it-for-free.purge-sample')] ?? undefined,
    }),
    announcements: {
      view: feedView,
      ack: ids => { settings.update({ announcementsAcked: [...ids] }); settings.flush(); return feedView() },
      refresh: () => feed.poll(),
    },
    hotReload: () => { if (managed) throw httpError(409, MANAGED_MESSAGE); return reloadFromDisk() },
    managedDistribution: managed,
    push,
    connection: fenceConnection,
    rpcCall: connectionRpcCall,
    inProcessCatalog: provider => typeof channelPackModule?.channelPackCatalog === 'function' ? channelPackModule.channelPackCatalog(provider) : undefined,
    inProcessRpc: () => typeof channelPackModule?.channelPackRpc === 'function' ? channelPackModule.channelPackRpc() : undefined,
    onAdmissionRejection: logAdmissionRejection('settings API'),
    sessionMaintenance: createSessionMaintenance({
      getSession: id => (typeof ctx.get === 'function' ? ctx.get('sessions')?.get?.(id) : undefined),
      getAgent: id => (typeof ctx.get === 'function' ? ctx.get('agents')?.get?.(id) : undefined),
    }),
    lanAddresses: forwardCtl.lanAddresses,
    logger,
  })

  const helloPayload = () => ({
    version: packageVersion,
    announcements: { unread: feedView().unread, fetchedAt: feedView().fetchedAt },
    reloadedAt: settings.get().reloadedAt ?? 0,
  })
  function eventsRoute(req, res) {
    const rejection = rejectionFor(req, undefined, logAdmissionRejection('events'))
    if (rejection !== undefined) {
      res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(admissionMessage(rejection))
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!tokenMatches(presentedToken(req, url))) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('unauthorized')
      return
    }
    push.attach(req, res, helloPayload())
  }
  ctx.inject(['webServer'], scoped => {
    const server = scoped.webServer
    scoped.effect(() => server.register({ kind: 'prefix', path: '/api/get-it-for-free', auth: 'anonymous', handler: api }), 'get-it-for-free: api routes')
    scoped.effect(() => server.register({ kind: 'exact', path: '/api/get-it-for-free/events', auth: 'anonymous', handler: eventsRoute }), 'get-it-for-free: events stream')
    logger.info?.('get-it-for-free: settings API mounted at /api/get-it-for-free')
  })

  ctx.effect(() => () => { modelRuntime.dispose(); stores.dispose() }, 'get-it-for-free: stores')
  ctx.effect(() => () => { forwardCtl.close(); egressCtl.close() }, 'get-it-for-free: forward listener')
  ctx.effect(() => () => { registration() }, 'get-it-for-free: adapter routes')
  ctx.effect(() => () => { disposed = true; eac.reset(); modelRuntime.dispose(); push.dispose(); watcher?.() }, 'get-it-for-free: push + watcher')
  ctx.effect(() => {
    void (async () => {
      modelRuntime.setAttributionUserAgent(await resolveAttributionUserAgent(logger))
      if (disposed) return
      await egressCtl.syncEgress()
      if (disposed) return
      await forwardCtl.syncForward()
      if (disposed) return
      await forwardCtl.syncRelay()
      if (disposed) return
      try { await refreshCatalog({ probe: true, force: true }) } catch (error) { logger.warn?.(`get-it-for-free: startup refresh failed (${error?.message ?? error})`) }
      if (disposed) return
      syncWatcher()
      emitTopology()
      push.emit('hello', helloPayload())
    })().catch(error => logger.warn?.(`get-it-for-free: startup refresh failed (${error?.message ?? error})`))
  }, 'get-it-for-free: boot refresh')
  ctx.effect(() => {
    if (managed) return
    const first = setTimeout(() => { void feed.poll() }, 12_000)
    first.unref?.()
    return () => clearTimeout(first)
  }, 'get-it-for-free: first feed poll')

  function every(task, ms) {
    const period = () => typeof ms === 'function' ? ms() : ms
    let handle = setTimeout(function tick() {
      if (disposed) return
      task()
      handle = setTimeout(tick, period())
      handle.unref?.()
    }, period())
    handle.unref?.()
    ctx.effect(() => () => clearTimeout(handle), 'get-it-for-free: interval')
  }
  if (!managed) every(() => { void feed.poll() }, () => positiveOr(settings.get().feedPollMinutes, 30, 5) * 60_000)
  every(() => {
    void (async () => { await watchEgress(); await refreshCatalog({ probe: true }) })()
      .catch(error => logger.warn?.(`get-it-for-free: periodic refresh failed (${error?.message ?? error})`))
  }, () => positiveOr(settings.get().probeIntervalMinutes, 15, 1) * 60_000)

  modelRefresh.arm()
  ctx.effect(() => () => modelRefresh.dispose(), 'get-it-for-free: model refresh')
  let egressWarned = false
  every(() => {
    void watchEgress()
      .then(() => { egressWarned = false; void egressCtl.readOutletStatus().catch(() => {}) })
      .catch(error => { if (!egressWarned) logger.warn?.(`get-it-for-free: egress watch failed (${error?.message ?? error})`); egressWarned = true })
  }, 120_000)
  function emitTopology() {
    try { ctx.emit?.('llm/adapters-updated') } catch { /* no listener surface */ }
    registration.replace(routes())
  }
}
