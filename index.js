/**
 * Get It For Free — plugin entry (Host half).
 *
 * Wiring: one adapter instance, two provider routes (usable now / region-limited
 * on this egress), a live-catalog + availability-probe loop behind them, the
 * browser-facing JSON API the settings page reads, and the OpenAI-compatible
 * forward listener.
 *
 * On top of the model lane the plugin owns a small distribution channel of its
 * own: a remote announcement feed the repository owner publishes by pushing a
 * JSON document, an in-app self-updater that verifies and installs new releases
 * from the same repository, and a self hot-reload that swaps the running plugin
 * for the code now on disk. All three report to the browser over one
 * Server-Sent-Events route, because the kernel has no notification service and
 * the settings page should not have to poll.
 *
 * Every harness facility is reached through `ctx`, and only the one the plugin
 * cannot exist without is declared in `inject`, so a composition that omits the
 * rest degrades a feature rather than failing the plugin: no web server means no
 * in-app dashboard, no attachments means image blocks fall back to the text
 * projection the runtime already performs. See `inject` below.
 *
 * @module index.js
 */

import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { externalUrl, openExternal } from './src/open-external.js'
import { ROUTE_LABELS, ROUTE_MAIN, ROUTE_REGION } from './src/adapter.js'
import { DATA_DIR_NAME, LEGACY_DATA_DIR_NAME, resolveDshHome, publicModelVisibility, validateModelVisibility, isModelHidden } from './src/store.js'
import { isEacEntry } from './src/catalog.js'
import { generateKey, rankLanAddresses, startForwardServer, startLanRelay } from './src/forward.js'
import { CODE, UpstreamError } from './src/http.js'
import { egressActive, egressFetch, outletLabel, readOutletSelection, startEgressRelay } from './src/egress.js'
import { directFetch } from './src/eac.js'
import { clearEacUser, readEacUser, writeEacUser } from './src/eac-user.js'
import { createEacLoginPoller } from './src/eac-login.js'
import { unlockSealedLane } from './src/vault.js'
import { budgetLadder } from './src/effort.js'
import { modelAvailability } from './src/model-test.js'
import { AnnouncementFeed } from './src/feed.js'
import { createPickStats } from './src/picks.js'
import { PluginUpdater } from './src/updater.js'
import { selfReload, watchPackage, isReloading } from './src/reload.js'
import { createPushHub } from './src/push.js'
import { rejectionFor, isLoopbackHost, connectionAdmissionView } from './src/trust.js'
import { resolveAttributionUserAgent } from './adapter/kernel.js'
import { fetchProviderModels, isAggregateEntry, testProvider } from './src/aggregate.js'
import { buildComboCatalog, isComboEntry, normalizeCombos } from './src/combos.js'
import { getProvider, listProviders } from './src/providers/index.js'
import { saverConfig } from './src/token-saver/index.js'
import { CAVEMAN_LEVELS, PONYTAIL_LEVELS } from './src/token-saver/prompts.js'
import { OPTIMIZATIONS } from './src/local-optimize.js'
import { createModelRuntime, createRuntimeStores } from './src/core/runtime.js'
import { createMiMo, MIMO_PROVIDER } from './src/mimo/provider.js'
import { createQwenWork, QWENWORK_PROVIDER } from './src/qwenwork/provider.js'
import { createMeoo } from './src/meoo/index.js'
import { createMeooWeb, MEEO_WEB_PROVIDER } from './src/meoo-web/provider.js'
import { CLI_HEADERS, apiKeyPath, clearApiKey, createAgentClient, readApiKey, writeApiKey } from './src/meoo-web/agent.js'
import { resolveSecret } from './src/meoo-web/session.js'
import { createCliLane, CLI_ROUTE } from './src/cli-lane.js'
import { createModelSync } from './src/model-sync.js'
import { createDoubao } from './src/doubao/index.js'
import { DOUBAO_PROVIDER, createDoubaoAdapter } from './src/doubao/adapter.js'
import { readBiliCompat, setBiliPassthrough } from './src/bili-config.js'
import { sweepCodeArts } from './src/codearts-refresh.js'
import { sweepQoderCheckin, QODER_CHECKIN_SCHEMA } from './src/qoder-checkin.js'
import { uninstallPlugin, spawnDetachedRemoval } from './src/uninstall.js'

export { fromOpenAiMessages } from './src/core/completion.js'
import { buildStats } from './src/core/stats.js'
export { buildStats }

export const name = 'get-it-for-free'

/** The installed package directory — the self-updater and hot reload operate here. */
const PKG_URL = new URL('./', import.meta.url)
const PKG_DIR = fileURLToPath(PKG_URL)
const ENTRY_URL = new URL('index.js', import.meta.url).href

/**
 * macOS 复制目录时会顺手生成 AppleDouble 影子文件（`._xxx`）。DSH 读取插件元信息时
 * 把 `locale/` 下每个 .json 都当作一个语言包，遇到 `._en.json` 就抛
 * `must use a language id as its filename`，插件信息整个读不出来。
 * 这些文件对本插件没有任何用处，启动时扫一遍清掉，下次启动就不会再报。
 */
function sweepAppleDoubleFiles(root) {
  let removed = 0
  const walk = (dir, depth) => {
    if (depth > 6) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.name === '.DS_Store' || entry.name.startsWith('._')) {
        try {
          fs.rmSync(full, { recursive: true, force: true })
          removed += 1
        } catch {
          /* 删不掉就算了，不能影响启动 */
        }
        continue
      }
      if (entry.isDirectory() && entry.name !== 'node_modules') walk(full, depth + 1)
    }
  }
  walk(root, 0)
  return removed
}

/** Published version of the installed package, read once at load. */
function readPackageVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version ?? '')
  } catch {
    return ''
  }
}

// Bind the version to this module generation. Re-registering cached old exports
// after a failed reload must not pick up the new package.json still on disk.
export const version = readPackageVersion()

/**
 * `llm` is what the plugin exists for, so it is the only hard requirement of the
 * plugin itself.
 *
 * Cordis withholds from a context any service its fiber does not name in
 * `inject`, and keeps that fiber PENDING while a named one is absent — which is
 * how v1.2.1 stayed permanently inactive on a composition with no HTTP server,
 * the surface issue #4 reported. So nothing else may be named here: a headless
 * composition would rather serve models without a settings page than serve
 * nothing.
 *
 * What that costs and what still works:
 * - `webServer` — the in-app dashboard and the SSE push channel. Reached through
 *   a nested `ctx.inject` fiber (see the browser-facing API section), which pends
 *   on its own and never blocks the lane above.
 * - `timer` (`ctx.interval`) — nothing. The background loops are plain unref'd
 *   timers (see `every`), because reading a mixin off an undeclared service
 *   throws rather than answering `undefined`.
 * - `connection`, `attachments` — one feature each: the fence falls back to its
 *   structural replica, image blocks to the text projection. Both are read with
 *   `ctx.get()`, which is the opportunistic lookup that answers `undefined`.
 */
export const inject = ['llm']

/** Where the plugin's own announcement copy lives; bump it to re-announce. */
export const ANNOUNCEMENT_VERSION = '2026-10-17.3'

/**
 * Who owns the plugin's bytes — the distribution mode:
 *
 * - `self` (default): the plugin updates itself from its repository, publishes
 *   its announcement feed, and hot-reloads, exactly as before.
 * - `managed`: the plugin arrived through a distribution pack (an EAC
 *   integration pack, a Mojobox install). The pack manager owns the bytes now,
 *   so the in-app updater, the announcement channel and the hot reload stand
 *   down — two writers to one installed directory is a corrupted install. The
 *   model lane is untouched; this is about who ships the code, not what it does.
 *
 * `config.distribution` (what a pack's bundle patch passes) outranks the
 * settings file, and the settings API never accepts the field back, so an
 * install that shipped managed stays managed.
 */
const MANAGED_MESSAGE = 'this installation is managed; updates are handled by the pack that installed it'

/** Effective distribution mode: config override first, then the settings file. */
function distributionOf(config, settings) {
  if (config?.distribution === 'managed' || settings.get().distribution === 'managed') return 'managed'
  return 'self'
}

export function apply(ctx, config) {
  const logger = ctx.logger ?? console
  // 先清掉 macOS 影子文件：它们会让 DSH 的插件元信息读取失败（见函数注释）。
  try {
    const swept = sweepAppleDoubleFiles(PKG_DIR)
    if (swept > 0) logger.warn?.(`[get-it-for-free] cleaned ${swept} macOS AppleDouble file(s) that break plugin metadata`)
  } catch {
    /* 清理失败不影响启动 */
  }
  const home = resolveDshHome()
  const dataDir = path.resolve(home, DATA_DIR_NAME)
  // 从旧版目录迁移一次：账号登录态、可用性缓存、设置都留在那里。
  const legacyDataDir = path.resolve(home, LEGACY_DATA_DIR_NAME)
  if (!fs.existsSync(dataDir) && fs.existsSync(legacyDataDir)) {
    try {
      fs.cpSync(legacyDataDir, dataDir, { recursive: true, preserveTimestamps: true })
    } catch {
      // 迁移失败不阻塞启动：插件会按空目录重新初始化。
    }
  }
  fs.mkdirSync(dataDir, { recursive: true })
  const packageVersion = version

  // A hot reload re-enters apply with fresh stores; the generation counter lives
  // on globalThis so the new instance knows it replaced a predecessor, and does
  // the post-swap bookkeeping itself (the old closure must not touch stores
  // after its own dispose — that would race the new instance's writes).
  const generation = (globalThis[Symbol.for('get-it-for-free.generation')] ?? 0) + 1
  globalThis[Symbol.for('get-it-for-free.generation')] = generation

  const stores = createRuntimeStores({ dataDir, logger })
  const { settings, stats, availability } = stores

  if (generation > 1) {
    settings.update({ reloadedAt: Date.now(), reloadCount: generation - 1 })
    settings.flush()
  }

  /** `managed` stands down everything that would rewrite the installed bytes. */
  const distribution = distributionOf(config, settings)
  const managed = distribution === 'managed'

  let forward = null
  let forwardError = ''
  // Non-fatal: the listener is up, but not where the settings asked for it.
  let forwardNotice = ''
  /** The optional LAN relay: a second door, with a key of its own. */
  let relay = null
  let relayError = ''
  /** The optional egress outlet (subscription or single client), off by
   *  default. Named `outlet*` so the `egress` IP/country snapshot stays clear. */
  let outletRelay = null
  let outletError = ''
  /** Last reading of the outlet's own view of itself, cached for `/summary`. */
  let outletNode = { node: '', delayMs: 0, at: 0 }

  // ── the co-paid lane ────────────────────────────────────────────────────────
  /**
   * The sealed lane is invisible until the host gate passes and the seal opens,
   * both re-checked per use. Its roster persists under `sealIds` in the catalog
   * store so a desktop restart offline still shows what it served last. A host
   * the gate refuses never exposes that list through the runtime, and no
   * entry or request of the lane is observable — but the
   * persisted list survives the refusal, and the refusal itself is logged, so
   * an empty EAC group has a reason in the log instead of silence.
   */
  const profileNameOf = () => {
    const context = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
    return typeof context?.name === 'string' ? context.name : undefined
  }
  const sealedCredentialOf = () => unlockSealedLane({ profileName: profileNameOf() })

  // ── the pool snapshot (settings-page gauge) ─────────────────────────────────
  // The co-paid gateway publishes aggregate, non-sensitive numbers (provisioned
  // capacity, live traffic) at `{mount}/pool`; this proxy exists so the browser
  // never needs the gateway URL — the seal stays server-side. Thirty seconds
  // of server-side cache keeps a settings page that re-mounts often from
  // turning into a request flood, while staying fresh enough for the load
  // verdict to mean something. A host without the lane — or a gateway that
  // does not answer — throws a tagged reason, and the route answers 404 with
  // that reason, which the client shows as a muted diagnostic line. The
  // outbound hop rides directFetch, the lane's own node:http(s) transport: if
  // global fetch is wrapped or broken in this composition, the lane still is.
  const poolError = reason => Object.assign(new Error(`pool: ${reason}`), { code: 'POOL_UNAVAILABLE', reason })
  // A snapshot this young still describes the same day; under load the panel
  // shows it rather than blanking while the gateway is slow to answer.
  const POOL_STALE_MS = 10 * 60_000
  let poolCache = { at: 0, data: null }
  async function fetchPoolSnapshot() {
    if (poolCache.data !== null && Date.now() - poolCache.at < 30_000) return poolCache.data
    const credential = sealedCredentialOf()
    if (credential === null || credential.mode !== 'worker') throw poolError('no-lane')
    const gatewayRoot = credential.base.replace(/\/v1\/?$/, '')
    const controller = new AbortController()
    // The gateway may be genuinely slow when it is saturated (that is what the
    // verdict is about); twenty seconds is the patience this hop gets.
    const timer = setTimeout(() => controller.abort(), 20_000)
    timer.unref?.()
    try {
      const response = await directFetch(`${gatewayRoot}/pool`, { headers: { accept: 'application/json' }, signal: controller.signal })
      if (!response.ok) throw poolError('gateway-status')
      const data = await response.json()
      // The gateway may answer a degraded snapshot: stars unreachable means
      // pool/poolSource come back null/'unavailable' while the live counters
      // stay real. That is still a valid snapshot — only the in-flight core
      // is required, and the panel renders the rest as it finds it.
      if (data?.ok !== true || !Number.isFinite(data.inflight)) throw poolError('malformed')
      poolCache = { at: Date.now(), data }
      return data
    } catch (error) {
      if (poolCache.data !== null && Date.now() - poolCache.at < POOL_STALE_MS) return poolCache.data
      throw error?.code === 'POOL_UNAVAILABLE' ? error : poolError('unreachable')
    } finally {
      clearTimeout(timer)
    }
  }

  // ── the GitHub authorization gate on the co-paid lane ───────────────────────
  // One per-user token (src/eac-user.js) is what the gateway's GitHub gate
  // mints after login + star, and these four hops are the settings page's whole
  // relationship with that gate. The token never reaches the browser: the page
  // sees a login name and a verdict, the file and the signed wire keep the
  // credential. `cached` is the sync bit /summary can carry.
  const eacAuthCache = { data: { available: false, authorized: false, login: '' } }
  const eacAuthRootOf = credential => credential.base.replace(/\/v1\/?$/, '')
  async function eacAuthStatus() {
    const credential = sealedCredentialOf()
    if (credential === null || credential.mode !== 'worker') {
      return { available: false, authorized: false, login: '', mode: credential?.mode ?? null }
    }
    const local = readEacUser()
    const base = {
      available: true,
      mode: 'worker',
      local: local !== null,
      login: local?.login ?? '',
      avatar: local?.avatar ?? '',
      savedAt: local?.savedAt ?? 0,
    }
    try {
      const response = await directFetch(`${eacAuthRootOf(credential)}/auth/status`, {
        headers: { accept: 'application/json', ...(local === null ? {} : { 'x-ofm-user': local.token }) },
        signal: AbortSignal.timeout(15_000),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || data === null) throw new Error('bad answer')
      const result = {
        ...base,
        configured: data.configured === true,
        required: data.required === true,
        authorized: data.authorized === true,
        login: typeof data.login === 'string' && data.login !== '' ? data.login : base.login,
        avatar: typeof data.avatar === 'string' && data.avatar !== '' ? data.avatar : base.avatar,
        starred: data.starred === true,
        lastCheck: Number.isFinite(data.lastCheck) ? data.lastCheck : 0,
        reason: typeof data.reason === 'string' ? data.reason : null,
        repo: typeof data.repo === 'string' ? data.repo : '',
        checkedAt: Date.now(),
      }
      eacAuthCache.data = result
      return result
    } catch {
      // The gateway did not answer: report what this machine holds, marked
      // unverified, rather than claiming an authorization nobody confirmed.
      const fallback = { ...base, authorized: local !== null, unverified: true, checkedAt: Date.now() }
      eacAuthCache.data = fallback
      return fallback
    }
  }
  const eacLoginPoller = createEacLoginPoller({
    credentialOf: sealedCredentialOf, fetch: directFetch,
    readUser: readEacUser, writeUser: writeEacUser,
    onSaved: saved => {
      eacAuthCache.data = { ...eacAuthCache.data, available: true, local: true, authorized: true, login: saved.login, avatar: saved.avatar, savedAt: saved.savedAt }
    },
  })
  const eacAuth = {
    /** Fresh read; the settings page calls this on mount and after actions. */
    status: eacAuthStatus,
    /** The last verdict, for the sync /summary document. */
    cached: () => eacAuthCache.data,
    /** Begin a login: mint the link code, hand the URL to the system browser. */
    async start() {
      const credential = sealedCredentialOf()
      if (credential === null || credential.mode !== 'worker') return { error: 'no-lane' }
      const link = crypto.randomBytes(24).toString('base64url')
      const url = `${eacAuthRootOf(credential)}/auth/github/start?link=${link}`
      const prepared = await eacLoginPoller.prepare(link)
      if (prepared.error !== undefined) return prepared
      return { url, link, opened: await openExternal(url) }
    },
    /** Collect the token the browser flow just produced. */
    poll: link => eacLoginPoller.poll(link),
    cancel: link => eacLoginPoller.cancel(link),
    /** Revoke server-side, then forget locally. Local removal is the part that
     * must always happen — a gateway that cannot be reached must not leave the
     * user logged in on this machine. */
    async logout() {
      eacLoginPoller.reset()
      const credential = sealedCredentialOf()
      const local = readEacUser()
      if (local !== null && credential !== null && credential.mode === 'worker') {
        try {
          await directFetch(`${eacAuthRootOf(credential)}/auth/logout`, {
            method: 'POST',
            headers: { accept: 'application/json', 'x-ofm-user': local.token },
            signal: AbortSignal.timeout(8000),
          })
        } catch { /* local removal below is what the user asked for */ }
      }
      const cleared = clearEacUser()
      eacAuthCache.data = { available: credential !== null && credential.mode === 'worker', authorized: false, login: '', local: false }
      return { ok: cleared }
    },
  }

  // ── push channel ────────────────────────────────────────────────────────────
  const push = createPushHub({ logger })

  /** Set of announcement ids the user has acknowledged. */
  const ackedIds = () => new Set(Array.isArray(settings.get().announcementsAcked) ? settings.get().announcementsAcked : [])

  const feed = new AnnouncementFeed({
    settings: () => settings.get(),
    cacheFile: path.join(dataDir, 'feed.json'),
    onArrival: items => {
      push.emit('announcements', { items, unread: feedView().unread })
      refreshUpdatePush?.()
    },
    log: message => logger.info?.(message),
  })
  feed.load()

  // The recommendation page's star counts. Not part of the feed: the feed is
  // the owner's channel to the user, this is a read of GitHub's public numbers,
  // and a failure here only ever costs the page its figures.
  const picks = createPickStats({
    cacheFile: path.join(dataDir, 'picks.json'),
    log: message => logger.info?.(message),
  })

  /**
   * The announcement view the settings page reads. A managed install polls no
   * feed and caches no copy — the pack speaks for the plugin — so its view is a
   * fixed empty one that names its source honestly.
   */
  const MANAGED_FEED_VIEW = { items: [], unread: 0, fetchedAt: 0, source: 'managed', error: '', lastError: '' }
  function feedView() {
    return managed ? MANAGED_FEED_VIEW : feed.view({ ackedIds: ackedIds() })
  }

  const updater = new PluginUpdater({
    pkgDir: PKG_DIR,
    dataDir,
    settings: () => settings.get(),
    log: message => logger.info?.(message),
    runningVersion: packageVersion,
  })
  /** Update versions we have already pushed a notification for. */
  let updateNotifiedFor = typeof settings.get().updateNotifiedFor === 'string' ? settings.get().updateNotifiedFor : ''

  /** Push an `update` event once per version (manual checks force a re-push). */
  function pushUpdate(force = false) {
    if (disposed || managed) return
    const status = updater.status()
    if (status.available !== true || status.latest === '') return
    if (!force && status.latest === updateNotifiedFor) return
    updateNotifiedFor = status.latest
    settings.update({ updateNotifiedFor: status.latest })
    push.emit('update', { current: status.current, latest: status.latest, notes: status.notes })
  }
  let refreshUpdatePush = undefined
  /** Set when this generation is disposed; late async callbacks must stand down. */
  let disposed = false

  // The successor offers a notification callback, but only the caller that
  // confirmed selfReload() and committed the outcome may invoke it. Booting a
  // replacement is not yet evidence that every fiber started successfully.
  const pendingUpgrade = globalThis[Symbol.for('get-it-for-free.pending-upgrade')]
  if (pendingUpgrade?.version === packageVersion) {
    pendingUpgrade.notify = () => {
      if (disposed) return
      settings.update({ installedVersion: packageVersion })
      settings.flush()
      push.emit('upgraded', { version: packageVersion, clientChanged: true })
    }
  }

  const modelRuntime = createModelRuntime({
    ...stores,
    logger,
    attributionUserAgent: '',
    resolveImage: imageResolver(ctx, logger),
    sealedCredential: sealedCredentialOf,
    onSealedUnavailable: () => logger.warn?.('get-it-for-free: the sealed lane is not available in this composition (no recognized host profile); its models stay hidden'),
    onTopology: () => emitTopology(),
  })
  const { state, adapter, refreshCatalog, refreshAvailability, watchEgress, publicModelRows, syncAggregateCatalog } = modelRuntime
  const runForwarded = modelRuntime.complete

  // ── registration ────────────────────────────────────────────────────────────
  const routes = () => Object.keys(state().membership)
  const registration = ctx.llm.registerAdapter([ROUTE_MAIN, ROUTE_REGION], adapter)
  ctx.llm.registerConfigurableProviders?.([
    { provider: ROUTE_MAIN, displayName: ROUTE_LABELS[ROUTE_MAIN], settingsNs: ctx.fiber?.entry?.options?.id ?? name, settingsPath: [] },
  ])

  // Advertise a probe endpoint for the in-app "detect models" button. It offers
  // what the picker itself advertises — a model the gateway refuses to route at
  // all must not be addable to a profile just because it still appears in the
  // upstream listing.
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

  ctx.on?.('loader/volatile-update', () => {
    registration.replace(routes())
  })

  // ── MiMo（小米桌面端额度）───────────────────────────────────────────────────
  // 凭证来自小米 MiMo 桌面端已登录的 cookie（只读），所以这里不需要账号池：
  // 有桌面端登录就出现 MiMo 分组，没有就一条模型都不投放。
  // MiMo 是可选通道：任何装配异常都只让它自己缺席，绝不能把整个插件带下水
  // （免费车道与各渠道适配器都在它之后挂载）。
  let mimoBridge = {
    status: async () => ({ signedIn: false, provider: MIMO_PROVIDER, reason: 'MiMo 通道未挂载' }),
  }
  try {
    const mimo = createMiMo({ logger, onTopology: () => emitTopology() })
    ctx.llm.registerAdapter([MIMO_PROVIDER], mimo.adapter)
    ctx.effect(() => () => { mimo.dispose() }, 'get-it-for-free: mimo channel')
    mimoBridge = { status: patch => mimo.status(patch ?? {}) }
  } catch (error) {
    logger.warn?.(`get-it-for-free: MiMo 通道未挂载（${error?.message ?? error}）`)
  }

  // ── 千问办公（QwenWork）─────────────────────────────────────────────────────
  // 凭据两条路：本地 device flow 落盘的明文凭据（跨平台），或上游读 Windows
  // 桌面端加密凭据的那条路。都没有就一条模型都不投放，选择器里看不到它，
  // 不影响其它渠道。
  // 跟 MiMo 一样的规矩：任何装配异常只让它自己缺席。
  let qwenworkBridge = {
    status: async () => ({ signedIn: false, provider: QWENWORK_PROVIDER, reason: '千问办公通道未挂载' }),
    login: () => ({ url: '', pending: false }),
    logout: async () => ({ signedIn: false }),
    reload: async () => ({ signedIn: false }),
    quota: async () => ({ signedIn: false, error: '千问办公通道未挂载' }),
    renew: async () => ({ ok: false, error: '千问办公通道未挂载' }),
    setModelDisabled: () => ({ disabledModels: [] }),
    setAllModelsDisabled: () => ({ disabledModels: [] }),
    degrade: async modelId => ({ ok: false, modelId: String(modelId ?? ''), message: '千问办公通道未挂载' }),
    test: async () => ({ ok: false, ms: 0, message: '千问办公通道未挂载' }),
  }
  try {
    // 图片：宿主的附件服务把 attachment 读成字节，provider 再拼成 data URL 交给
    // shim。没有这个读者时模型只声明纯文本 —— 不会出现「目录说能看图、请求时
    // 却读不出字节」的半截状态。
    const qwenAttachments = ctx.get('attachments')
    const readQwenImage = typeof qwenAttachments?.readImage === 'function'
      ? async attachment => {
          const stored = await qwenAttachments.readImage(attachment)
          return { data: stored.data, mediaType: stored.ref?.mediaType }
        }
      : undefined
    const qwenwork = createQwenWork({ logger, onTopology: () => emitTopology(), readImage: readQwenImage })
    ctx.llm.registerAdapter([QWENWORK_PROVIDER], qwenwork.adapter)
    ctx.llm.registerConfigurableProviders?.([
      { provider: QWENWORK_PROVIDER, displayName: '千问办公', settingsNs: 'qwenwork', settingsPath: [], declared: true },
    ])
    ctx.effect(() => () => { qwenwork.dispose() }, 'get-it-for-free: qwenwork channel')
    qwenworkBridge = {
      status: () => qwenwork.status(),
      login: () => qwenwork.login(),
      logout: () => qwenwork.logout(),
      reload: () => qwenwork.reload(),
      // 额度 / 续期 / 测活都要按账号传参：多账号之后「没有 accountId」
      // 只表示「用当前那条」，不能当成「只有一条」。
      quota: accountId => qwenwork.quota(accountId),
      renew: accountId => qwenwork.renew(accountId),
      setModelDisabled: (modelId, disabled) => qwenwork.setModelDisabled(modelId, disabled),
      setAllModelsDisabled: disabled => qwenwork.setAllModelsDisabled(disabled),
      degrade: modelId => qwenwork.degrade(modelId),
      test: accountId => qwenwork.test(accountId),
      accounts: () => qwenwork.accounts(),
      accountCreate: () => qwenwork.accountCreate(),
      accountUse: body => qwenwork.accountUse(body),
      accountUpdate: body => qwenwork.accountUpdate(body),
      accountDelete: body => qwenwork.accountDelete(body),
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: 千问办公通道未挂载（${error?.message ?? error}）`)
  }

  // ── 秒悟（meoo）─────────────────────────────────────────────────────────────
  // 这条不提供模型，只提供「一键上线」的算力与部署额度，所以它没有适配器、
  // 不往选择器里投放任何东西 —— 一张卡，把用户自己的积分和用量摆出来就够。
  // 数据一律走官方 CLI：额度真源在它那儿；而且 oauth 的 401 自动刷新是 CLI 的
  // 责任，插件抢着刷会把用户的 refreshToken 用废。装配失败只让这张卡缺席。
  let meooBridge = {
    status: async () => ({
      cli: { installed: false, path: '', version: '', minRequired: '0.5.8', outdated: false },
      auth: { loggedIn: false, credentialType: '', edition: '', username: '', reason: '秒悟通道未挂载', code: 'NOT_MOUNTED', hint: '' },
      plan: null,
      points: null,
      deployQuota: null,
      team: null,
      skill: { installed: false, target: '', fileCount: 0 },
      partial: true,
      warnings: [],
      fetchedAt: new Date().toISOString(),
      cached: false,
    }),
    login: () => ({ pending: true, command: 'meoo login', hint: '在终端跑一次 meoo login。' }),
  }
  try {
    const meoo = createMeoo({ logger })
    ctx.effect(() => () => { meoo.dispose() }, 'get-it-for-free: meoo channel')
    meooBridge = {
      status: options => meoo.status(options),
      login: () => meoo.login(),
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: 秒悟通道未挂载（${error?.message ?? error}）`)
  }

  // ── 秒悟 · 开放平台 API Key（A 路的凭据）─────────────────────────────────
  // 读写一律走 src/meoo-web/agent.js 已经导出的那一套（readApiKey / writeApiKey /
  // clearApiKey / apiKeyPath），插件里不再另存一份 —— 同一份凭据存两处，迟早
  // 有一处先过期。这里只做三件事：报状态（只给前缀，明文不出宿主）、验一次再落盘、
  // 用网页 cookie 现建一把。
  const MEOO_AK_PREFIX = 'meoo_ak_'
  /** 建 key 时要的权限：跟 scripts/_mw-apikey.mjs 逐项一致。 */
  const MEOO_API_KEY_SCOPES = [
    'user.read', 'project.read', 'project.write', 'credit.read', 'entitlement.read',
    'cloud.read', 'cloud.write', 'cloud.credentials.read',
    'cloud.database.read', 'cloud.database.write', 'cloud.storage.read', 'cloud.storage.write',
    'cloud.function.read', 'cloud.function.write', 'cloud.secret.read', 'cloud.secret.write',
    'agent.read', 'agent.run', 'source.read', 'source.write', 'release.read', 'release.write',
    'cli.compat',
  ]

  /** 当前这把 key 的状态：只回前缀与长度，明文不出宿主。 */
  function meooApiKeyState() {
    const key = readApiKey()
    return { has: key !== '', prefix: key === '' ? '' : key.slice(0, 14), length: key.length, path: apiKeyPath() }
  }

  /**
   * A 路要一个项目 id 才能问 capabilities。
   *
   * 优先环境变量（`MEOO_PROJECT`，探针用的 `MEOO_T27_PROJECT` 也认），没有就拿
   * 这把 key 去控制面列一次项目，取第一个 active 的 `url_id` —— 数字 id 传过去
   * 一律 403（t22 实测），只有 url_id 能用。
   */
  async function meooApiKeyProjectId(apiKey) {
    const fromEnv = String(process.env.MEOO_PROJECT ?? process.env.MEOO_T27_PROJECT ?? '').trim()
    if (fromEnv !== '') return fromEnv
    let response
    try {
      response = await fetch('https://meoo.com/open/v1/cli-compat/projects', {
        headers: { ...CLI_HEADERS, authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      })
    } catch (error) {
      throw new Error(`连不上秒悟控制面：${String(error?.message ?? error).slice(0, 160)}`)
    }
    const text = await response.text()
    let payload
    try { payload = JSON.parse(text) } catch { payload = undefined }
    if (response.ok !== true) {
      const detail = payload?.detail ?? payload?.message ?? text.slice(0, 160)
      throw new Error(`秒悟开放平台 HTTP ${response.status}：${detail}`)
    }
    if (payload?.success === false) {
      throw new Error(`秒悟开放平台：${payload?.errCode ?? ''} ${payload?.message ?? '请求失败'}`)
    }
    const list = payload?.data?.list ?? payload?.data?.items ?? payload?.items
    if (!Array.isArray(list) || list.length === 0) throw new Error('这个 key 名下没有项目：先去 meoo.com 建一个，A 路才有地方跑')
    const row = list.find(item => item?.status === 'active') ?? list[0]
    const id = String(row?.url_id ?? row?.urlId ?? '').trim()
    if (id === '') throw new Error('秒悟项目列表里没有 url_id，控制面的形状变了')
    return id
  }

  /**
   * 手输的 key：**先验后写**。
   *
   * 写进去再回滚，中间那一小段时间里别人可能已经读到一把废 key；所以拿它先问
   * 一次 capabilities，200 且带回模型才落盘。验不过原文件一个字都不动。
   * 任何失败都翻译成一句人能读的话回来，不往外抛。
   */
  async function meooApiKeySet(text) {
    const key = String(text ?? '').trim()
    if (key === '') return { ok: false, error: 'API Key 是空的：把 meoo_ak_ 开头那一串贴进来' }
    if (!key.startsWith(MEOO_AK_PREFIX)) return { ok: false, error: 'API Key 应该以 meoo_ak_ 开头（这是控制面 key，不是项目服务 AK）' }
    let models
    try {
      const projectId = await meooApiKeyProjectId(key)
      const caps = await createAgentClient({ apiKey: key }).capabilities(projectId)
      const rows = Array.isArray(caps?.models) ? caps.models : []
      models = rows
        .map(row => ({ id: String(row?.id ?? ''), name: String(row?.name ?? row?.id ?? '') }))
        .filter(row => row.id !== '')
      if (models.length === 0) return { ok: false, error: '这个 key 能过鉴权，但 capabilities 里一个模型都没有：确认它是控制面 API Key' }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
    }
    try { writeApiKey(key) } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
    }
    return { ok: true, models, ...meooApiKeyState() }
  }

  /**
   * 用现有网页登录态现建一把控制面 key。
   *
   * 网页侧 `POST /api/v1/user/api-keys` 认 cookie（控制面 `/open/v1/*` 不认，
   * 回 401 invalid_token —— t22 实测），所以这条路就是 cookie → 建 key → 落盘。
   * 照 scripts/_mw-apikey.mjs 搬：同一个端点、同一组 scopes、同样不打印明文。
   */
  async function meooApiKeyAuto() {
    let secret
    try { secret = resolveSecret() } catch (error) {
      return { ok: false, error: `读不到秒悟登录态：${String(error?.message ?? error).slice(0, 160)}` }
    }
    if (secret === null) return { ok: false, error: '还没有秒悟登录态：先在卡片里登录一次，或点「开登录窗」登一次' }
    if (secret.kind !== 'cookie') return { ok: false, error: '当前凭据是 CLI 令牌，不是网页 cookie；这条路只认 cookie，请在卡片里用登录窗登一次' }
    let key = ''
    try {
      const response = await fetch('https://meoo.com/api/v1/user/api-keys', {
        method: 'POST',
        headers: {
          cookie: secret.value,
          'content-type': 'application/json',
          origin: 'https://meoo.com',
          referer: 'https://meoo.com/',
        },
        body: JSON.stringify({ name: 'get-it-for-free', description: 'DSH 插件用的开放平台 key', scopes: MEOO_API_KEY_SCOPES }),
      })
      const text = await response.text()
      if (response.ok !== true) {
        return { ok: false, error: `建 key 失败 HTTP ${response.status}：${text.slice(0, 200)}（登录态过期就重新登录一次）` }
      }
      let payload
      try { payload = JSON.parse(text) } catch { payload = undefined }
      const value = payload?.data?.key ?? payload?.data?.api_key ?? payload?.data?.apiKey ?? payload?.key ?? ''
      key = typeof value === 'string' ? value.trim() : ''
      if (!key.startsWith(MEOO_AK_PREFIX)) return { ok: false, error: `响应里没有 meoo_ak_ 开头的 key：${text.slice(0, 200)}` }
    } catch (error) {
      return { ok: false, error: `连不上秒悟：${String(error?.message ?? error).slice(0, 200)}` }
    }
    try { writeApiKey(key) } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
    }
    return { ok: true, ...meooApiKeyState() }
  }

  /** 清掉那把 key；返回清完的状态。 */
  function meooApiKeyClear() {
    clearApiKey()
    return { ok: true, ...meooApiKeyState() }
  }

  // ── 秒悟 · 每日登录积分 ─────────────────────────────────────────────────
  // provider 那边（t4）的接口：`dailyLogin()` 打一次 `/me` 并回
  // `{ ok, granted, amount, balance, alreadyGranted, error }`（不抛）；
  // 状态由 `status().dailyLogin` 带出来 —— `{ auto, last: { day, result, at } }`，
  // result 只认 granted / alreadyGranted / failed 三种；开关写 `setDailyLoginAuto`。
  // 这里三处都先确认方法真的存在：老宿主没有这件事时回 supported:false，
  // 卡片据此把那一行整块不渲染，而不是挂一条红色的「操作失败」。
  /** 秒悟每天给的那笔（服务端没报数量时用它显示）。 */
  const MEOO_DAILY_AMOUNT = 2000
  /** 卡片的四态，把 provider 的三种结果加上「今天还没打过」。 */
  const MEOO_DAILY_RESULTS = new Set(['granted', 'alreadyGranted', 'failed'])

  /**
   * 秒悟的「今天」，一律按 **UTC+8（北京时间）** 划日，不看本机时区。
   *
   * 服务端是按北京时间判定「今天是否已经发过每日登录」的，provider 侧也把
   * `lastDailyLogin.day` 按同一个口径写进状态文件。这里若用本机时区，在非
   * Asia/Shanghai 的机器上跨日那一小时两边就对不上：卡片说「今天没领」、
   * 自动那条已经记了「今天已领」，用户只会反复点。
   */
  function meooDayKey(when) {
    const pad = value => String(value).padStart(2, '0')
    return `${when.getUTCFullYear()}-${pad(when.getUTCMonth() + 1)}-${pad(when.getUTCDate())}`
  }

  /** 北京时间现在几号，YYYY-MM-DD。 */
  function meooToday() {
    return meooDayKey(new Date(Date.now() + 8 * 3600_000))
  }

  /** 时间戳 → 北京时间日期；认不出来就空串（空串在卡片上按「今天」处理）。 */
  function meooDayOf(stamp) {
    const text = typeof stamp === 'string' ? stamp.trim() : ''
    if (text === '') return ''
    const when = new Date(text)
    if (!Number.isFinite(when.getTime())) return ''
    return meooDayKey(new Date(when.getTime() + 8 * 3600_000))
  }

  /**
   * 把 provider 的一笔记录归一成 `{ day, result, at, error }`。
   *
   * provider 落盘的只有 `{ day, result, at }` 三样（不存 cookie、不存原始响应），
   * 失败时 day 是空串 —— 照着它的规矩来，别在这边补字段。
   */
  function meooDailyRecord(raw) {
    if (raw === null || typeof raw !== 'object') return null
    // 跟 provider 的 sanitizeLastDailyLogin 一个口径：不认的结果当作「没打过」，
    // 不要硬译成 failed —— 那会让一张旧卡片凭空报一次失败。
    if (typeof raw.result !== 'string' || !MEOO_DAILY_RESULTS.has(raw.result)) return null
    const result = raw.result
    const day = typeof raw.day === 'string' ? raw.day.trim() : ''
    return {
      day: result === 'failed' ? '' : day,
      result,
      at: typeof raw.at === 'string' ? raw.at : '',
      error: typeof raw.error === 'string' ? raw.error.trim().slice(0, 200) : '',
    }
  }

  /**
   * 今天的记录 + 自动开关 + 这一档给多少分。
   *
   * 没有 `dailyLogin` 的宿主直接回 supported:false —— 卡片把整行收起。
   */
  async function meooDailyLoginState(meooWeb) {
    const today = meooToday()
    if (typeof meooWeb?.dailyLogin !== 'function') return { supported: false, auto: false, last: null, today }
    let status = {}
    try { status = (await meooWeb.status()) ?? {} } catch { status = {} }
    const daily = status?.dailyLogin !== null && typeof status?.dailyLogin === 'object' ? status.dailyLogin : {}
    const amount = Number(daily?.amount)
    return {
      supported: true,
      auto: daily?.auto === true,
      // 开关能不能写，取决于 provider 有没有留那个入口 —— 没有就不摆一个点了没用的开关。
      autoWritable: typeof meooWeb?.setDailyLoginAuto === 'function',
      amount: Number.isFinite(amount) && amount > 0 ? amount : MEOO_DAILY_AMOUNT,
      last: meooDailyRecord(daily?.last ?? null),
      today,
    }
  }

  /**
   * 领今天的（provider 的 `dailyLogin()`，它自己不会抛）。
   *
   * 回 `{ ok, result, amount, error, last, today }`：卡片拿 last 就地更新那一行，
   * 不重拉整页。`granted=false 且 alreadyGranted=false` 也是 ok —— 服务端没说发没发，
   * 这时按「今天已经领过」显示，不吓唬人。
   */
  async function meooDailyLoginRun(meooWeb) {
    if (typeof meooWeb?.dailyLogin !== 'function') return { ok: false, unsupported: true }
    const today = meooToday()
    let raw
    try {
      raw = (await meooWeb.dailyLogin()) ?? {}
    } catch (error) {
      // 它本身不抛，但万一换了实现：失败也翻成人话回来。
      const reason = String(error?.message ?? error).slice(0, 200)
      return { ok: false, result: 'failed', error: reason, last: { day: '', result: 'failed', at: '', error: reason }, today, amount: MEOO_DAILY_AMOUNT }
    }
    const ok = raw.ok !== false
    const result = !ok ? 'failed' : raw.granted === true ? 'granted' : 'alreadyGranted'
    const granted = Number(raw.amount)
    const amount = Number.isFinite(granted) && granted > 0 ? granted : MEOO_DAILY_AMOUNT
    const error = !ok ? String(raw.error ?? '').trim().slice(0, 200) || '秒悟没说原因' : ''
    return {
      ok,
      result,
      amount,
      error,
      // 跟 provider 落盘的口径一致：失败不写日期。
      last: { day: result === 'failed' ? '' : (meooDayOf(raw.at) || today), result, at: typeof raw.at === 'string' ? raw.at : '', error },
      today,
    }
  }

  /** 写自动领取开关（provider 的 setDailyLoginAuto）。没入口时回 unsupported。 */
  async function meooDailyLoginAuto(meooWeb, enabled) {
    if (typeof meooWeb?.setDailyLoginAuto !== 'function') return { ok: false, unsupported: true }
    try {
      const value = await meooWeb.setDailyLoginAuto(enabled === true)
      return { ok: true, auto: value?.dailyLoginAuto === true, last: meooDailyRecord(value?.last ?? null) }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 200) }
    }
  }

  // ── 秒悟 · 网页版（meoo.com）模型通道 ───────────────────────────────────────
  // 跟上面那张卡不同：这条走网页自己的 agent 接口，把额度变成能选的模型。凭据优先
  // 用 CLI 登录态里的 accessToken，没有就让用户贴一份 Cookie —— 401 一律报
  // NEED_LOGIN，不在插件里偷偷刷令牌。装配失败只让自己缺席，别的渠道照旧。
  let meooWebBridge = {
    status: async () => ({
      provider: MEEO_WEB_PROVIDER,
      displayName: '秒悟 · 网页版',
      signedIn: false,
      account: null,
      accounts: [],
      activeAccountId: '',
      models: 0,
      modelNames: [],
      modelList: [],
      disabledModels: [],
      secret: null,
      login: { mode: 'paste' },
      error: '秒悟网页通道未挂载',
    }),
    login: async () => ({ ok: false, stored: false, error: '秒悟网页通道未挂载' }),
    logout: async () => ({ signedIn: false, removed: false }),
    accounts: async () => ({ accounts: [], activeAccountId: '' }),
    // 通道没挂载时没有额度可查：回空表，别让卡底冒一条「余额没读到」。
    credits: async () => ({ accounts: [], activeAccountId: '' }),
    accountCreate: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    accountUse: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    accountUpdate: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    accountRemove: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    models: async () => ({ models: [] }),
    refresh: async () => [],
    test: async () => ({ ok: false, ms: 0, message: '秒悟网页通道未挂载', models: 0 }),
    setModelDisabled: () => ({ disabledModels: [] }),
    setAllModelsDisabled: () => ({ disabledModels: [] }),
    loginWindow: async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    loginWindowAvailable: () => ({ available: false, staging: '' }),
    // A 路的凭据面。没挂载时回一份「没有 key」的干净状态：卡片照样能把输入框
    // 摆出来，点下去只会得到一句「未挂载」，而不是一片红色报错。
    'apikey.status': async () => ({ has: false, prefix: '', length: 0, path: '', error: '秒悟网页通道未挂载' }),
    'apikey.set': async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    'apikey.clear': async () => ({ ok: false, has: false, prefix: '', length: 0, path: '', error: '秒悟网页通道未挂载' }),
    'apikey.auto': async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    // 每日登录积分。没挂载 = 这个宿主还没有这件事：回 supported:false，
    // 卡片把那一行整块收起来，不显示成错误。
    'dailyLogin.state': async () => ({ supported: false, auto: false, last: null, today: meooToday() }),
    'dailyLogin.run': async () => ({ ok: false, unsupported: true }),
    'dailyLogin.auto': async () => ({ ok: false, unsupported: true }),
  }
  try {
    const meooWeb = createMeooWeb({ logger, onTopology: () => emitTopology() })
    ctx.llm.registerAdapter([MEEO_WEB_PROVIDER], meooWeb.adapter)
    ctx.llm.registerConfigurableProviders?.([{
      provider: MEEO_WEB_PROVIDER,
      displayName: '秒悟 · 网页版',
      settingsNs: 'meoo-web',
      settingsPath: [],
      declared: true,
    }])
    ctx.effect(() => () => { meooWeb.dispose() }, 'get-it-for-free: meoo-web channel')
    meooWebBridge = {
      status: () => meooWeb.status(),
      login: text => meooWeb.login(text),
      logout: () => meooWeb.logout(),
      accounts: () => meooWeb.accounts(),
      credits: () => meooWeb.credits(),
      accountCreate: text => meooWeb.accountCreate(text),
      accountUse: accountId => meooWeb.accountUse(accountId),
      accountUpdate: (accountId, patch) => meooWeb.accountUpdate(accountId, patch),
      accountRemove: accountId => meooWeb.accountRemove(accountId),
      models: () => meooWeb.models(),
      refresh: () => meooWeb.refresh(),
      test: () => meooWeb.test(),
      setModelDisabled: (id, disabled) => meooWeb.setModelDisabled(id, disabled),
      setAllModelsDisabled: disabled => meooWeb.setAllModelsDisabled(disabled),
      // 登录窗：不传 accountId 是「添加新账号」（先清 staging 分区再开），
      // 传 accountId 是「重登这个账号」（开它自己的分区，不清）。
      loginWindow: options => meooWeb.loginWindow(options),
      loginWindowAvailable: () => meooWeb.loginWindowAvailable(),
      // A 路的凭据面（写在 agent.js 那一份文件里，这里只做接口）。
      'apikey.status': () => meooApiKeyState(),
      'apikey.set': text => meooApiKeySet(text),
      'apikey.clear': () => meooApiKeyClear(),
      'apikey.auto': () => meooApiKeyAuto(),
      // 每日登录积分（t4 在 provider 里挂的 dailyLogin / setDailyLoginAuto）。
      'dailyLogin.state': () => meooDailyLoginState(meooWeb),
      'dailyLogin.run': () => meooDailyLoginRun(meooWeb),
      'dailyLogin.auto': enabled => meooDailyLoginAuto(meooWeb, enabled),
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: 秒悟网页通道未挂载（${error?.message ?? error}）`)
  }

  // ── CodeBuddy CLI 通道 ──────────────────────────────────────────────────────
  // 同一家厂商的第二条路：不在插件里手搓 HTTP（那种流量迟早被当成滥用），
  // 而是驱动用户自己装好、自己登录的官方 CLI。官方客户端发什么它就发什么。
  // 没装 CLI 时这条路由一条模型都不投放，选择器里直接看不到，不影响现有渠道。
  // 一个 CLI 可以替几个腾讯账号干活：每个账号一份独立额度，用户说的是「我所有
  // 账号」，不是「CLI 碰巧登着的那个」。这些令牌本来就由渠道包持有并会自动续期，
  // 所以这里只读它的凭据，不另存一份 —— 两处各存一份迟早会有一处过期。
  let credentialsService
  let credentialRefOf
  /** CodeArts 令牌续期：面板按钮与后台定时器都走这一个函数。 */
  let codeArtsSweep = async () => ({ checked: 0, skipped: true, reason: 'channel pack 未挂载' })
  let codeArtsLastSweep = null
  /**
   * Qoder 每日签到：刷一次账号池里的中国版账号，能领的领掉。
   *
   * 为什么不等渠道包的自动签到：那边按「今天跑过没有」记日子，而 Qoder 的活动
   * UTC+8 10:00 才刷新 —— 早上开机那一轮把今天记成跑过了，10:00 之后就不会再签，
   * 面板上只留一句「N 个未开启」，用户只能自己去点。这里按活动本身判断签没签
   * （见 src/qoder-checkin.js 顶部注释），签过就跳过。
   */
  let qoderCheckinSweep = async () => ({ checked: 0, skipped: true, reason: '凭据服务未就绪' })
  let qoderCheckinLast = null
  /**
   * 把后台轮询函数包成「绝不可能抛」的版本。
   *
   * 2026-12-04 崩溃复盘：`dsh: fatal load failure: TypeError: fetch failed
   * [cause] ENOTFOUND openapi.qoder.com.cn`，整机断网时 App 直接退出。
   *
   * 各 sweep 内部其实都围了 try/catch，但它们围的是「逐个账号」那一层；
   * `read()` 解析凭据、`products` 取值、`log()` 写盘、以及以后有人往里面
   * 加的新调用，都不在保护范围内。定时器里的 `void fn()` 一旦漏出一个 rejection
   * 就是一个进程级致命错误，代价是「用户关个网，应用没了」。
   *
   * 所以在**接线处**统一兜一层：任何异常降级成一条 warn + 一个 skipped 结果。
   * 它只保证「不崩」，不掩盖失败 —— 每条都会写日志，面板上的 lastSweep 也照旧可见。
   */
  function backgroundSweep(name, fn, fallback) {
    return async (options) => {
      try {
        return await fn(options)
      } catch (error) {
        const reason = String(error?.message ?? error)
        logger.warn?.(`get-it-for-free: ${name} 本轮失败（不终止宿主）：${reason}`)
        try { logger.info?.(`get-it-for-free: ${name} 失败原文：${String(error?.stack ?? error).slice(0, 800)}`) } catch { /* 日志失败只影响可观测性 */ }
        return typeof fallback === 'function' ? fallback(reason) : { checked: 0, skipped: true, reason }
      }
    }
  }
  async function loadCliAccounts() {
    const service = credentialsService
    if (service === undefined) return []
    if (credentialRefOf === undefined) {
      try {
        credentialRefOf = (await import('@deepseek-ai/dsh-credentials')).credentialRef
      } catch {
        credentialRefOf = null
      }
    }
    if (credentialRefOf === null) return []
    const statePath = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json')
    let state
    try {
      state = JSON.parse(await fs.promises.readFile(statePath, 'utf8'))
    } catch {
      return []
    }
    const rows = Array.isArray(state?.accounts) ? state.accounts : []
    const out = []
    for (const row of rows) {
      if (row === null || typeof row !== 'object') continue
      if (row.provider !== 'buddy' || row.enabled === false) continue
      if (typeof row.credentialRef !== 'string' || row.credentialRef === '') continue
      try {
        const resolved = await service.resolve(credentialRefOf(row.credentialRef))
        if (resolved === undefined || resolved === null) continue
        const parsed = JSON.parse(resolved.value)
        if (parsed === null || typeof parsed !== 'object') continue
        if (typeof parsed.access_token !== 'string' || parsed.access_token === '') continue
        const expiresAt = Number(parsed.expires_at ?? 0)
        out.push({
          id: String(row.id),
          nickname: String(row.nickname ?? parsed.nickname ?? row.id),
          token: parsed.access_token,
          expiresAt: expiresAt > 1e12 ? expiresAt : expiresAt * 1000,
        })
      } catch {
        // 单个账号读不出来只是它自己缺席，不能拖垮整条通道。
      }
    }
    return out
  }

  let cliLane = {
    status: async () => ({ provider: CLI_ROUTE, installed: false, path: '', version: '', accounts: [], models: [] }),
    selfTest: async () => ({ ok: false, code: 'CLI_NOT_FOUND', message: 'CodeBuddy CLI 通道没有挂载', durationMs: 0 }),
  }
  try {
    const lane = createCliLane({ logger, loadAccounts: loadCliAccounts, enabled: () => settings.get().cliLaneEnabled !== false })
    ctx.llm.registerAdapter([CLI_ROUTE], lane.adapter)
    ctx.effect(() => () => { lane.dispose() }, 'get-it-for-free: codebuddy cli lane')
    cliLane = {
      status: patch => lane.status(patch ?? {}),
      selfTest: patch => lane.selfTest(patch ?? {}),
    }
  } catch (error) {
    // The settings card cannot tell "no CLI" apart from "lane failed to mount",
    // and this one is silent in a packaged app, so leave it on disk.
    try {
      const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
      fs.mkdirSync(dir, { recursive: true })
      fs.appendFileSync(path.join(dir, 'cli-probe.log'), `${new Date().toISOString()} | lane mount failed: ${error?.message ?? error}\n`)
    } catch { /* diagnostics only */ }
    logger.warn?.(`get-it-for-free: CodeBuddy CLI 通道未挂载（${error?.message ?? error}）`)
  }

  /**
   * A freshly started outlet needs a moment before its nodes carry traffic: the
   * first read comes back empty, and a re-probe fired on that cold path would
   * record "unavailable" for models the new exit would have unlocked. Retry a
   * few times and let the re-probe run only once the exit answers.
   */
  async function settleOutletWatch() {
    let lastError
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 2500 : 5000))
      if (disposed) return
      try {
        if (await watchEgress()) {
          // The exit answers, but url-test may not have ranked a node yet: read
          // the selection now, and once more a beat later so the settings page
          // does not sit on an empty node until the next periodic tick.
          await readOutletStatus().catch(() => {})
          const later = setTimeout(() => {
            if (!disposed) void readOutletStatus().catch(() => {})
          }, 5000)
          later.unref?.()
          return
        }
      } catch (error) {
        lastError = error
      }
    }
    logger.warn?.(
      `get-it-for-free: egress changed but the new exit never answered; leaving verdicts alone`
      + (lastError ? ` (${lastError?.message ?? lastError})` : ''),
    )
  }

  // ── forward listener ────────────────────────────────────────────────────────
  // Both reconciles get a serialisation gate: two callers (the boot refresh and
  // every settings POST) used to overlap, and whichever bind finished last wrote
  // its entry-time snapshot of the settings back over the other one - rolling
  // the user's just-saved `enabled` edits back, or leaving an orphan listener
  // behind. The waiter re-runs after the first settles; the early-exit below
  // makes that rerun free when nothing changed.
  let forwardSyncInFlight = null
  async function syncForward() {
    while (forwardSyncInFlight !== null) await forwardSyncInFlight.catch(() => {})
    const run = syncForwardOnce()
    forwardSyncInFlight = run
    try { await run } finally { if (forwardSyncInFlight === run) forwardSyncInFlight = null }
  }
  async function syncForwardOnce() {
    const desired = settings.get().forward ?? {}
    const wanted = desired.enabled === true
    // An already-bound listener is left alone: closing and re-binding resets
    // whatever request is in flight on the old socket.
    if (forward !== null && wanted
      && forward.host === (desired.host || '127.0.0.1')
      && forward.requestedPort === (Number.isFinite(Number(desired.port)) ? Math.trunc(Number(desired.port)) : 0)) return
    if (forward === null && !wanted) return
    if (forward !== null) {
      const closing = forward
      forward = null
      await closing.close().catch(() => {})
    }
    if (!wanted) {
      forwardError = ''
      forwardNotice = ''
      return
    }
    // Checked again here, not only where the settings page posts: a headless
    // composition has no page to click, and `settings.json` is the way in. A
    // routable bind would spend this machine's free lane on the whole subnet.
    if (!isLoopbackHost(desired.host || '127.0.0.1')) {
      forwardError = 'the forward listener binds a loopback address only'
      logger.warn?.(`get-it-for-free: forward listener not started (${forwardError})`)
      return
    }
    try {
      forward = await startForwardServer({
        config: () => {
          const current = settings.get().forward ?? {}
          return { host: current.host || '127.0.0.1', port: current.port ?? 0, enabled: current.enabled === true, key: forwardKey() }
        },
        complete: (request, onChunk) => runForwarded(request, onChunk),
        modelRows: () => publicModelRows(),
        // Read per request, not captured: the settings page can flip a switch
        // while the listener is up, and a captured snapshot would keep answering
        // a disabled optimization until the next restart.
        optimize: () => optimizeConfig(settings.get().localOptimize),
        log: message => logger.warn?.(`get-it-for-free forward: ${message}`),
        onTrace: event => logger.info?.(`get-it-for-free request: ${JSON.stringify(event)}`),
      })
      forwardError = ''
      // Keep the requested configuration; the bound port belongs to runtime state.
      forwardNotice = forward.fellBack === true && forward.bindError !== null
        ? `port ${forward.requestedPort} is not available on this machine (${forward.bindError.code}); the listener is on port ${forward.port} instead`
        : ''
      if (forwardNotice !== '') logger.warn?.(`get-it-for-free forward: ${forwardNotice}`)
    } catch (error) {
      forwardError = String(error?.message ?? error)
      logger.warn?.(`get-it-for-free: forward listener could not start (${forwardError})`)
    }
  }

  function forwardKey() {
    const current = settings.get()
    if (typeof current.forwardKey === 'string' && current.forwardKey !== '') return current.forwardKey
    const minted = generateKey()
    settings.update({ forwardKey: minted })
    settings.flush()
    return minted
  }

  /**
   * The relay's own key. Never the local one: a key that has to travel to other
   * devices on a network is a key that will eventually leak, and a leak must
   * cost a rotation here rather than every tool already wired to the local port.
   */
  function relayKey() {
    const current = settings.get()
    if (typeof current.forwardLanKey === 'string' && current.forwardLanKey !== '') return current.forwardLanKey
    const minted = generateKey()
    settings.update({ forwardLanKey: minted })
    settings.flush()
    return minted
  }

  /**
   * IPv4 addresses another machine on this network could dial, best first.
   *
   * Read fresh on every ask — the panel polls it while the relay is on — because
   * the answer is a property of the machine's interfaces and they change under a
   * laptop that switched networks. The ordering lives in `rankLanAddresses`
   * (`src/forward.js`), next to the relay it describes.
   */
  function lanAddresses() {
    return rankLanAddresses(os.networkInterfaces())
  }

  /**
   * Reconcile the optional LAN relay.
   *
   * Deliberately not folded into `syncForward`: the two doors have separate
   * lives, and toggling the relay must not close and re-bind the local port
   * under a request that is already in flight on it.
   */
  let relaySyncInFlight = null
  async function syncRelay() {
    while (relaySyncInFlight !== null) await relaySyncInFlight.catch(() => {})
    const run = syncRelayOnce()
    relaySyncInFlight = run
    try { await run } finally { if (relaySyncInFlight === run) relaySyncInFlight = null }
  }
  async function syncRelayOnce() {
    const desired = settings.get().forward ?? {}
    const lan = desired.lan ?? {}
    const wanted = lan.enabled === true
    const host = String(lan.host ?? '').trim() || '0.0.0.0'
    const port = Number.isFinite(Number(lan.port)) && Number(lan.port) > 0 ? Math.trunc(Number(lan.port)) : 0
    if (relay !== null && wanted && forward !== null && relay.host === host && relay.port === port) return
    if (relay === null && !wanted) return
    if (relay !== null) {
      const closing = relay
      relay = null
      await closing.close().catch(() => {})
    }
    if (!wanted) {
      relayError = ''
      return
    }
    // Without the local listener there is nothing to relay to, and a relay on
    // the local port would dial itself. Both are settings mistakes worth naming
    // here rather than surfacing as a socket error later.
    if (desired.enabled !== true || forward === null) {
      relayError = 'the local forward listener is not running'
      return
    }
    if (port !== 0 && port === forward.port) {
      relayError = 'the LAN relay needs a port of its own'
      logger.warn?.(`get-it-for-free: LAN relay not started (${relayError})`)
      return
    }
    try {
      relay = await startLanRelay({
        config: () => {
          const current = settings.get().forward ?? {}
          const currentLan = current.lan ?? {}
          return {
            enabled: currentLan.enabled === true,
            host: String(currentLan.host ?? '').trim() || '0.0.0.0',
            port: currentLan.port ?? 0,
            lanKey: relayKey(),
            localKey: forwardKey(),
            targetPort: forward?.port ?? 0,
          }
        },
        log: message => logger.warn?.(`get-it-for-free lan relay: ${message}`),
        onTrace: event => logger.info?.(`get-it-for-free request: ${JSON.stringify(event)}`),
      })
      relayError = ''
      // The port that was actually bound goes back into the settings, so the
      // address the page shows is the address that answers. Out of the CURRENT
      // settings — not the entry-time snapshot: an overlapped save during the
      // bind would otherwise be rolled back to the values this run started with.
      const settledForward = settings.get().forward ?? {}
      settings.update({ forward: { ...settledForward, lan: { ...(settledForward.lan ?? {}), port: relay.port } } })
      settings.flush()
    } catch (error) {
      relayError = String(error?.message ?? error)
      logger.warn?.(`get-it-for-free: LAN relay could not start (${relayError})`)
    }
  }

  // ── egress outlet ───────────────────────────────────────────────────────────
  /**
   * Which node the outlet is carrying traffic on, and what it costs to reach the
   * gateway through it. Purely informational: every failure is a missing reading,
   * never an error, because the outlet itself may be perfectly healthy while the
   * controller call that describes it is not.
   */
  async function readOutletStatus() {
    const relay = outletRelay
    if (relay === null) {
      outletNode = { node: '', delayMs: 0, at: 0 }
      return { node: '', nodeDelayMs: 0, nodeAt: 0, latencyMs: 0, latencyAt: 0 }
    }
    const selection = await readOutletSelection(relay).catch(() => null)
    // A settled read is cached for `/summary`, which cannot await a round trip.
    if (outletRelay === relay) {
      outletNode = { node: selection?.node ?? '', delayMs: selection?.delayMs ?? 0, at: Date.now() }
    }
    return {
      node: selection?.node ?? '',
      nodeDelayMs: selection?.delayMs ?? 0,
      nodeAt: Date.now(),
      latencyMs: modelRuntime.gatewayLatency.ms,
      latencyAt: modelRuntime.gatewayLatency.at,
    }
  }
  // Same serialisation gate as the two listeners above: the boot chain and every
  // settings POST call this, and overlapping runs would leak a spawned mihomo
  // (the loser overwrites `outletRelay` while the winner's child still runs).
  let outletSyncInFlight = null
  /** What the currently running outlet was started with — restart on change. */
  let outletFingerprint = ''
  async function syncEgress() {
    while (outletSyncInFlight !== null) await outletSyncInFlight.catch(() => {})
    const run = syncEgressOnce()
    outletSyncInFlight = run
    try { await run } finally { if (outletSyncInFlight === run) outletSyncInFlight = null }
  }
  async function syncEgressOnce() {
    const desired = settings.get().egress ?? {}
    const wanted = desired.enabled === true
    const mode = desired.mode === 'client' ? 'client' : 'subscription'
    const url = String(desired.url ?? '').trim()
    const mihomoPath = String(desired.mihomoPath ?? '').trim()
    const fingerprint = `${mode}\n${url}\n${mihomoPath}`
    if (outletRelay !== null && wanted && outletFingerprint === fingerprint && !outletRelay.dead) return
    if (outletRelay === null && !wanted) return
    if (outletRelay !== null) {
      const closing = outletRelay
      outletRelay = null
      outletFingerprint = ''
      await closing.close().catch(() => {})
      // The way out changed under every fetch: re-detect the exit so the pill and
      // the model verdicts describe the path the next request actually takes.
      void settleOutletWatch().catch(() => {})
    }
    if (!wanted) {
      outletError = ''
      return
    }
    if (url === '') {
      outletError = 'the outlet needs a subscription or proxy URL'
      logger.warn?.(`get-it-for-free: egress outlet not started (${outletError})`)
      return
    }
    try {
      outletRelay = await startEgressRelay({
        config: () => {
          const current = settings.get().egress ?? {}
          return {
            mode: current.mode === 'client' ? 'client' : 'subscription',
            url: String(current.url ?? '').trim(),
            mihomoPath: String(current.mihomoPath ?? '').trim(),
          }
        },
        dataDir,
        log: message => logger.info?.(`get-it-for-free egress: ${message}`),
        onDead: scheduleOutletRestart,
      })
      outletFingerprint = fingerprint
      outletError = ''
      outletUpSince = Date.now()
      logger.info?.(`get-it-for-free: egress outlet up (${outletLabel(url)} via ${mode})`)
      // Same as the close path: the exit IP, its country and the region-gated
      // verdicts all moved with the outlet, so settle them now instead of at the
      // next periodic watch.
      void settleOutletWatch().catch(() => {})
    } catch (error) {
      outletError = String(error?.message ?? error)
      logger.warn?.(`get-it-for-free: egress outlet could not start (${outletError})`)
    }
  }

  // A managed mihomo that dies mid-run used to leave the outlet bricked until
  // the user touched the settings page: the relay stays up but its dial port is
  // gone, so every upstream turn fails. syncEgressOnce already restarts a dead
  // relay with an unchanged fingerprint — this only calls it, with a backoff so
  // a mihomo that dies at boot cannot spin into a start/exit loop. A run that
  // lasted two minutes counts as healthy and resets the ladder.
  const OUTLET_STABLE_MS = 120_000
  let outletUpSince = 0
  let outletRestartAttempts = 0
  let outletRestartTimer = null
  function scheduleOutletRestart() {
    if (outletRestartTimer !== null) return
    if (Date.now() - outletUpSince >= OUTLET_STABLE_MS) outletRestartAttempts = 0
    const delay = Math.min(15_000 * 2 ** outletRestartAttempts, 600_000)
    outletRestartAttempts += 1
    logger.warn?.(`get-it-for-free: egress outlet went down; restarting in ${Math.round(delay / 1000)}s (attempt ${outletRestartAttempts})`)
    outletRestartTimer = setTimeout(() => {
      outletRestartTimer = null
      void syncEgress().catch(() => {})
    }, delay)
    outletRestartTimer.unref?.()
  }

  // ── hot reload + in-app upgrade ─────────────────────────────────────────────
  /**
   * Swap the running plugin for the code on disk. Called for explicit reloads
   * for development. A failed ordinary reload only restores runtime state;
   * it must never overwrite current edits with an unrelated upgrade backup.
   */
  async function reloadFromDisk() {
    const status = updater.status()
    if (status.applying) throw new Error('an upgrade is already running')
    if (status.recoveryRequired) throw new Error('restore the retained upgrade backup before reloading')
    const result = await selfReload(ctx, { logger, packageUrl: PKG_URL.href, entryUrl: ENTRY_URL })
    if (result.ok) return result
    throw new Error(result.error)
  }

  async function applyUpgrade(version) {
    if (managed) throw httpError(409, MANAGED_MESSAGE)
    if (isReloading()) throw new Error('a reload is already in progress')
    const pendingKey = Symbol.for('get-it-for-free.pending-upgrade')
    let pending
    try {
      const result = await updater.apply({
        version,
        activate: async installed => {
          pending = { version: installed.version }
          globalThis[pendingKey] = pending
          return selfReload(ctx, { logger, packageUrl: PKG_URL.href, entryUrl: ENTRY_URL, expectedVersion: installed.version })
        },
      })
      // Notification uses the successor's stores and hub. The predecessor's
      // effects have already been disposed by the swap.
      try { pending?.notify?.() } catch (error) { logger.warn?.(`get-it-for-free: upgrade notification failed (${error?.message ?? error})`) }
      return { ...result, reloaded: true }
    } finally {
      if (globalThis[pendingKey] === pending) globalThis[pendingKey] = undefined
    }
  }

  /**
   * Watch the installed package and hot-reload when its files change.
   * Off by default; the settings page flips it for development and demos.
   */
  let watcher = undefined
  function syncWatcher() {
    const wanted = settings.get().autoReloadWatch === true
    if (wanted && watcher === undefined) {
      watcher = watchPackage(PKG_DIR, {
        logger,
        onChange: () => {
          const status = updater.status()
          if (isReloading() || status.applying || status.recoveryRequired) return
          logger.info?.('get-it-for-free: watched files changed; hot-reloading')
          void reloadFromDisk().catch(error => logger.warn?.(`get-it-for-free: hot reload failed (${error?.message ?? error})`))
        },
      })
    } else if (!wanted && watcher !== undefined) {
      watcher()
      watcher = undefined
    }
  }

  // ── browser-facing API ──────────────────────────────────────────────────────
  /**
   * Read a service the composition may or may not mount.
   *
   * `ctx.get` is cordis' opportunistic lookup: it answers `undefined` instead of
   * throwing when the service is absent — and also while it is merely not
   * provided yet, which matters because plugins load before the browser half has
   * published anything. So a service read this way is a snapshot: `connection` is
   * therefore resolved per request below, and `webServer` gets its own fiber (see
   * the `ctx.inject` at the end of this section).
   */
  const optional = service => (typeof ctx.get === 'function' ? ctx.get(service) : undefined)
  /**
   * The trust fence's view of the connection service, looked up per request.
   *
   * The browser half publishes `connection` after plugins have loaded, so reading
   * it once here would freeze in "absent" and leave every request on the replica
   * fence for the life of the process. The view takes the service *thunk* rather
   * than the service, and its `admit` answers `undefined` — not a no-op function
   * — while the service is missing, which is what makes the fence fall through to
   * its own structural check instead of reading as "admitted".
   */
  const fenceConnection = connectionAdmissionView(() => optional('connection'))
  /**
   * The real RPC entry point on the connection service, looked up per call.
   *
   * `fenceConnection` above is only the *admission* view — it exposes `admit` and
   * nothing else. Reading `fenceConnection.rpc.call` therefore yields `undefined`
   * forever, which silently broke the host-side `/rpc` bridge (every call paid a
   * failed round trip before the browser lane took over). Use this accessor.
   */
  const connectionRpcCall = () => {
    const rpc = optional('connection')?.rpc
    return typeof rpc?.call === 'function' ? rpc.call.bind(rpc) : undefined
  }
  // ── the absorbed free-channel pack ──────────────────────────────────────────
  /**
   * The 免费 channels — CodeArts (华为云), CodeBuddy / WorkBuddy (腾讯), LobsterAI
   * (有道), Qoder / Qoder CN (阿里系), TRAE (字节), Cline, Loomy (讯飞), Raccoon
   * (商汤), MiniMax Code, ZCode (智谱) and Gemini (Google) — are
   * carried with local integration adaptations from the plugin that shipped them, vendored under
   * `vendor/channel-pack` (provenance in `vendor/channel-pack/NOTICE.md`). Mounting the
   * pack keeps every login flow, account pool, credit claim, model blacklist
   * and its local OpenAI gateway working as they were validated upstream,
   * instead of being re-implemented here and drifting.
   *
   * The pack runs on a fiber of its own, after `credentials`, `commands` and
   * `llm` exist. A composition without them — a headless TUI, the offline test
   * harness — keeps the free lane and loses only the channels, the same trade
   * this plugin makes for every optional service. `channelPack` is the state
   * bit `/summary` reports so the page can say *why* the channel list is empty
   * instead of showing nothing.
   */
  let channelPack = { state: 'pending', error: '' }
  /** 动态 import 进来的 channel-pack 模块——每日刷新模型目录时直接用它，比绕宿主 RPC 可靠。 */
  let channelPackModule
  ctx.inject(['credentials', 'commands', 'llm'], scoped => {
    let stopped = false
    // CLI 通道要读同一批令牌：凭据服务在宿主里，这里把作用域里的那份留给它用。
    credentialsService = scoped.credentials
    scoped.effect(() => () => { stopped = true; credentialsService = undefined }, 'get-it-for-free: channel pack')

    // ── CodeArts 令牌自动续期 ────────────────────────────────────────────────
    // 渠道包只在 401 时才去续期，而华为这边令牌过期回的是
    // `400 APIG.0602 the security token has expired`，那条路永远走不到：
    // 账号在面板上还是「已启用」，但每次调用模型都"操作失败"。
    // 这里按 expires_at 提前 30 分钟换新，20 分钟扫一轮。
    const refOfCodeArts = async name => {
      if (credentialRefOf === undefined) {
        try {
          credentialRefOf = (await import('@deepseek-ai/dsh-credentials')).credentialRef
        } catch {
          credentialRefOf = null
        }
      }
      return credentialRefOf === null ? name : credentialRefOf(name)
    }
    codeArtsSweep = async ({ force = false } = {}) => {
      const service = credentialsService
      if (service === undefined) return { checked: 0, skipped: true, reason: '凭据服务未就绪' }
      const result = await sweepCodeArts({
        accounts: async () => {
          const statePath = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json')
          let state
          try {
            state = JSON.parse(await fs.promises.readFile(statePath, 'utf8'))
          } catch {
            return []
          }
          const rows = Array.isArray(state?.accounts) ? state.accounts : []
          return rows
            .filter(row => row !== null && typeof row === 'object' && row.provider === 'codearts')
            .filter(row => typeof row.credentialRef === 'string' && row.credentialRef !== '')
            .map(row => ({ id: String(row.id), credentialRef: String(row.credentialRef), nickname: row.nickname }))
        },
        read: async ref => {
          const resolved = await service.resolve(await refOfCodeArts(ref))
          return resolved === undefined || resolved === null ? undefined : { value: resolved.value }
        },
        write: async (ref, value) => {
          await service.set(await refOfCodeArts(ref), value)
        },
        log: line => {
          logger.info?.(`get-it-for-free: ${line}`)
          // 打包后的 App 里控制台看不见，留一份在盘上。
          try {
            const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
            fs.mkdirSync(dir, { recursive: true })
            fs.appendFileSync(path.join(dir, 'codearts-refresh.log'), `${new Date().toISOString()} | ${line}\n`)
          } catch { /* 日志写不进去不影响续期本身 */ }
        },
        force,
      })
      codeArtsLastSweep = result
      if (result.refreshed > 0) emitTopology()
      return result
    }
    // 接线处兜底：见 backgroundSweep 的注释（2026-12-04 ENOTFOUND 崩溃）。
    codeArtsSweep = backgroundSweep('CodeArts 令牌续期', codeArtsSweep, reason => ({ checked: 0, refreshed: 0, skipped: true, reason }))
    const codeArtsTimer = setInterval(() => { void codeArtsSweep() }, 20 * 60 * 1000)
    codeArtsTimer.unref?.()
    const codeArtsWarm = setTimeout(() => { void codeArtsSweep() }, 10 * 1000)
    codeArtsWarm.unref?.()
    scoped.effect(() => () => {
      clearInterval(codeArtsTimer)
      clearTimeout(codeArtsWarm)
    }, 'get-it-for-free: codearts token refresh')

    // ── Qoder 每日签到 ────────────────────────────────────────────────────────
    // 渠道包的自动签到只跑「启动那一轮 + 每天 10:05 一轮」，而 Qoder 的每日活动
    // 10:00 才刷新：早上 7 点开机那轮看到的是昨天那一轮，`lastDate` 却已经记成今天。
    // 那台机器要是 10:05 没开着（或者 10:05 之后才开机、又被 `lastDate` 挡住），
    // 这一天就再没人签，面板上只剩「N 个未开启」，用户只能自己去点按钮。
    // 这里按「活动列表里有没有 CLAIMED」判断今天到底签没签，签过的账号落盘跳过，
    // 每半小时再看一次没签成的，跨过 10:00 自然就补上了。
    qoderCheckinSweep = async ({ force = false } = {}) => {
      const service = credentialsService
      if (service === undefined) return { checked: 0, skipped: true, reason: '凭据服务未就绪' }
      const cachePath = path.join(os.homedir(), '.dsh', 'get-it-for-free', 'qoder-checkin.json')
      let cache = null
      try {
        cache = JSON.parse(await fs.promises.readFile(cachePath, 'utf8'))
      } catch { cache = null }
      const result = await sweepQoderCheckin({
        accounts: async () => {
          const statePath = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json')
          let state
          try {
            state = JSON.parse(await fs.promises.readFile(statePath, 'utf8'))
          } catch {
            return []
          }
          const rows = Array.isArray(state?.accounts) ? state.accounts : []
          return rows
            .filter(row => row !== null && typeof row === 'object')
            .filter(row => row.provider === 'qodercn' && row.enabled !== false)
            .filter(row => typeof row.credentialRef === 'string' && row.credentialRef !== '')
            .map(row => ({ id: String(row.id), provider: 'qodercn', credentialRef: String(row.credentialRef), nickname: row.nickname }))
        },
        read: async ref => {
          const resolved = await service.resolve(await refOfCodeArts(ref))
          return resolved === undefined || resolved === null ? undefined : { value: resolved.value }
        },
        state: cache,
        force,
        log: line => {
          logger.info?.(`get-it-for-free: ${line}`)
          try {
            const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
            fs.mkdirSync(dir, { recursive: true })
            fs.appendFileSync(path.join(dir, 'qoder-checkin.log'), `${new Date().toISOString()} | ${line}\n`)
          } catch { /* 日志写不进去不影响签到本身 */ }
        },
      })
      qoderCheckinLast = result
      if (result.schema !== QODER_CHECKIN_SCHEMA && result.state?.schema !== QODER_CHECKIN_SCHEMA) return result
      try {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true })
        fs.writeFileSync(cachePath, JSON.stringify(result.state, null, 2))
      } catch { /* 缓存写不进去只意味着下一轮会重复查一次 */ }
      return result
    }
    // 接线处兜底：见 backgroundSweep 的注释（2026-12-04 ENOTFOUND 崩溃）。
    qoderCheckinSweep = backgroundSweep('Qoder 每日签到', qoderCheckinSweep, reason => ({ checked: 0, claimed: 0, skipped: true, reason }))
    const qoderCheckinTimer = setInterval(() => { void qoderCheckinSweep() }, 30 * 60 * 1000)
    qoderCheckinTimer.unref?.()
    const qoderCheckinWarm = setTimeout(() => { void qoderCheckinSweep() }, 20 * 1000)
    qoderCheckinWarm.unref?.()
    scoped.effect(() => () => {
      clearInterval(qoderCheckinTimer)
      clearTimeout(qoderCheckinWarm)
    }, 'get-it-for-free: qoder daily checkin')
    // Dynamic import: the pack's own imports (the kernel's llm and credential
    // modules) are host-provided, and a composition that lacks them must still
    // load this plugin's free lane. `pack.js` is the bundled form of the
    // vendored tree (see scripts/build-channel-pack.mjs) — one file, so the
    // release manifest stays inside its file cap.
    void import('./vendor/channel-pack/pack.js').then(pack => {
      if (stopped) return
      channelPackModule = pack
      pack.apply(scoped, {
        disableOpencode: true,
        outlet: { active: egressActive, fetch: egressFetch, fetchSigned: (input, init, send) => egressFetch(input, init, send) },
      })
      channelPack = { state: 'ready', error: '' }
      logger.info?.('get-it-for-free: free-channel pack mounted (CodeArts, CodeBuddy, and 11 more)')
    }).catch(error => {
      if (stopped) return
      channelPack = { state: 'failed', error: String(error?.message ?? error).slice(0, 300) }
      logger.warn?.(`get-it-for-free: free-channel pack unavailable (${channelPack.error})`)
    })
  })

  const logAdmissionRejection = surface => ({ status, source, reason }) => {
    // Fixed fields only: headers, request URLs and admission errors may contain
    // credentials. JSON API and SSE must report the same admission boundary.
    logger.warn?.(`get-it-for-free: ${surface} admission rejected status=${status} source=${source} reason=${reason}`)
  }

  // ── 模型目录同步 ────────────────────────────────────────────────────────────
  // 每日 12:00、开机补刷、面板上的「立即同步」共用这一条路径：先清各渠道的
  // 进程内目录缓存，再主动拉一遍，跟上一份快照比出新增/下线/变更并落盘。
  // 不另起一套定时器 —— 「从提供商那边自动更新模型列表」在整份插件里只有
  // 一个入口、一份时间戳，否则两套调度迟早互相覆盖。
  const modelSync = createModelSync({
    /**
     * 要同步哪些渠道。
     *
     * `scope === 'logged-in'`（启动时那一次）只取**已接账号**的渠道：
     * 没接账号的卡片本来收在「＋ 添加渠道」里，刷了也没人看，还会多打十几个上游请求。
     * 账号池由 pack 提供（`ctx.get('accountPool')`），它本来就在做同一件事的门控
     * （`hasLoggedInAccount`），复用它就能保证「卡片上看得到的」和「刷新到的」是同一批。
     */
    listProviders: async scope => {
      const all = routes()
      if (scope !== 'logged-in') return all
      const pool = ctx.get?.('accountPool')
      // 用 `hasLoggedInAccount` 而不是 `listAccountsByProvider`：后者把**已停用**的
      // 账号也算进来（它的注释写明「含已停用」），而这里要的是「这个渠道真的能用」。
      const probe = typeof pool?.hasLoggedInAccount === 'function'
        ? pool.hasLoggedInAccount.bind(pool)
        : undefined
      if (probe === undefined) return all
      const live = []
      for (const id of all) {
        try {
          if (await probe(id)) live.push(id)
        } catch { /* 单个渠道读不出来就跳过它，不影响其它渠道 */ }
      }
      return live
    },
    listModels: provider => ctx.llm?.listModels?.(provider),
    refresh: (reason, scope) => refreshChannelModels(reason, scope),
    logger,
  })

  // ── 豆包工作 ────────────────────────────────────────────────────────────────
  // 账号存在 ~/.dsh/get-it-for-free/doubao.json，一个账号一条 cookie；额度、
  // 模型目录、每日签到都走同一个客户端身份。放在我们自己这一层而不是 pack.js
  // 里，是因为这份协议还在频繁试错，改坏不该拖累整个渠道层。
  // 把豆包那 12 个模型真正挂给宿主的 LLM 层 —— 面板上的卡只管「看」，这里才让
  // 它们出现在右下角的模型选择器里。和 MiMo 一样是可选通道：挂不上就只让它自己
  // 缺席，绝不把整份插件带下水。
  // `llm/adapters-updated` 不是随便 emit 的：它在 `LlmRuntime` 里由路由集合的
  // 唯一变更点 `commitRoutes()` 广播，对外能触发它的只有 `registerAdapter` 与
  // `handle.replace()`。所以先拿句柄，再把「重播一次」做成闭包喂给适配器 ——
  // 目录换一版（补拉完成、加账号、点刷新）就用同名路由 replace 一次，
  // 选择器才会重读 `modelCatalog()`。只注册不重播，等于后面拿到的模型
  // 「只有插件自己知道」。
  //
  // 节流 3 秒：豆包的 notify 会被额度查询、签到这类与目录无关的动作触发，
  // 每次都重播会让 UI 反复重拉目录；真正换目录的动作本来也不会密集到毫秒级。
  let doubaoRegistration = null
  let doubaoReannouncedAt = 0
  const reannounceDoubao = () => {
    if (!doubaoRegistration) return
    const now = Date.now()
    if (now - doubaoReannouncedAt < 3_000) return
    doubaoReannouncedAt = now
    try {
      doubaoRegistration.replace([DOUBAO_PROVIDER])
    } catch (error) {
      logger.warn?.(`get-it-for-free: 豆包目录重播失败（${error?.message ?? error}）`)
    }
  }
  const doubao = createDoubao({
    logger,
    onChange: () => {
      emitTopology()
      reannounceDoubao()
    },
  })
  try {
    doubaoRegistration = ctx.llm.registerAdapter(
      [DOUBAO_PROVIDER],
      createDoubaoAdapter({ doubao, logger, onRoster: reannounceDoubao }),
    )
  } catch (error) {
    logger.warn?.(`get-it-for-free: 豆包模型未注册（${error?.message ?? error}）`)
  }

  // ── 豆包不再有签到 ──────────────────────────────────────────────────────────
  // 2026-11-20（D11/T7）：豆包卡片已去掉一键签到/一键领取入口，后端也就不该背着
  // 用户每半小时去打一次上游。定时器、预热与 POST /doubao/checkin 路由都已删除；
  // src/doubao 里的 checkin/checkinAll 函数体保留（现役无入口），要恢复签到只需
  // 重新接一条路由 + 一个定时器，别再从零写一遍。
  // ── 与 bili 的默认校正 ──────────────────────────────────────────────────────
  // 这条链路和 billion-context 唯一稳定的组合是「原样放行」。bili 的默认判断是
  // 「有凭据就自己重签」，而它重签出来的请求华为云必拒 —— 用户装了 bili 之后
  // 华为云渠道整条不可用，报错还指向上游，看不出是 bili 动的手。所以启动时做
  // 一次幂等校正：只在「bili 现在打算重签」这一种状态下改它，改前自动备份，
  // 已经有别的状态就不去覆盖用户的选择。
  try {
    const compat = readBiliCompat()
    // 只有 bili 的配置里确实写了这条签名方案（说明它真想管这个 scheme）才动它。
    // 没写就等于 bili 压根不管这类请求，我们不去替它新建一段配置。
    if (compat.present === true && compat.mode === 'resign' && compat.scheme !== null) {
      const after = setBiliPassthrough({ enabled: true })
      logger.info?.(`get-it-for-free: bili 原本会对华为云请求重签（上游不接受），已改成原样放行${after.backup === '' ? '' : `（备份 ${after.backup}）`}`)
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: 校正 bili 配置失败（${error?.message ?? error}）`)
  }


  const api = createApiRoutes({
    settings, stats, availability, catalog: () => modelRuntime.catalog, state,
    refreshCatalog, refreshAvailability, syncForward, syncRelay, syncEgress,
    onVisibilityChanged: emitTopology,
    pool: fetchPoolSnapshot,
    eacAuth,
    picks,
    // MiMo 没有账号池，卡片只需要一个只读状态：是否已从桌面端拿到凭证 + 剩余额度。
    mimo: mimoBridge,
    // 千问办公：只读状态 + 登录/退出/重读目录三个动作。
    qwenwork: qwenworkBridge,
    meoo: meooBridge,
    // 秒悟 · 网页版：贴 Cookie / 贴 token、列模型、开关模型。
    meooWeb: meooWebBridge,
    // CLI 通道的状态：是否装了官方 CLI、什么版本、能出哪些模型。
    cliLane,
    // 关掉/打开 CLI 车道之后，选择器里的那一组要立刻跟着变：adapter 只会在
    // listModels 被问到时才知道开关改了，所以这里主动问一次。
    refreshCliLane: async () => { try { await ctx.llm?.listModels?.(CLI_ROUTE) } catch { /* 选择器下次自己会问 */ } },
    // 模型目录同步：上次同步时间、各渠道模型数、新增/下线 diff 历史。
    modelSync,
    // 豆包工作：多账号凭据、额度、模型目录、每日签到。
    doubao,
    // ── the aggregate lane's settings surface ────────────────────────────────
    // The registry is static data; the configured half is the settings file with
    // every key masked. Writing one provider rebuilds the catalog and re-emits
    // the topology, because a provider the picker cannot see is a provider the
    // user cannot use, and the picker is driven by `llm/adapters-updated`.
    providers: {
      registry: publicProviderRegistry,
      configured: () => publicAggregate(settings.get().aggregate),
      save: async patch => {
        if (patch === null || typeof patch !== 'object') throw httpError(400, 'the request body must be a JSON object')
        const id = String(patch.providerId ?? '').trim()
        const provider = getProvider(id)
        if (provider === null) throw httpError(400, `unknown provider "${id}"`)
        const section = settings.get().aggregate ?? {}
        const providers = { ...(section.providers ?? {}) }
        const previous = providers[id] ?? {}
        const next = { ...previous, addedAt: Number.isFinite(previous.addedAt) && previous.addedAt > 0 ? previous.addedAt : Date.now() }
        if (patch.enabled !== undefined) next.enabled = patch.enabled === true
        // An absent field keeps the stored value; an empty string clears it. That
        // is the difference between "the page did not touch the key" and "the user
        // emptied the box", and conflating them silently kept a key the user
        // believed they had removed.
        if (typeof patch.apiKey === 'string') next.apiKey = patch.apiKey.trim().slice(0, 512)
        if (typeof patch.baseUrl === 'string') {
          const url = patch.baseUrl.trim()
          if (url !== '' && !/^https?:\/\//i.test(url)) throw httpError(400, 'baseUrl must be an http(s) URL')
          next.baseUrl = url.slice(0, 512)
        }
        if (Array.isArray(patch.models)) next.models = patch.models.map(value => String(value ?? '').trim()).filter(value => value !== '').slice(0, 300)
        providers[id] = next
        settings.update({ aggregate: { ...section, providers } })
        settings.flush()
        syncAggregateCatalog()
        return publicAggregate(settings.get().aggregate)
      },
      remove: async id => {
        const section = settings.get().aggregate ?? {}
        const providers = { ...(section.providers ?? {}) }
        delete providers[String(id ?? '').trim()]
        settings.update({ aggregate: { ...section, providers } })
        settings.flush()
        syncAggregateCatalog()
        return publicAggregate(settings.get().aggregate)
      },
      test: async id => {
        const providerId = String(id ?? '').trim()
        if (getProvider(providerId) === null) throw httpError(400, `unknown provider "${providerId}"`)
        const result = await testProvider(settings.get().aggregate ?? {}, providerId)
        // The verdict is persisted so the page can show "verified 3 minutes ago"
        // without spending a probe on every mount. It is a reading, not a
        // credential, so it rides the public section as-is.
        const section = settings.get().aggregate ?? {}
        const providers = { ...(section.providers ?? {}) }
        if (providers[providerId] !== undefined) {
          providers[providerId] = { ...providers[providerId], lastTest: { at: Date.now(), ok: result.ok === true, status: result.status ?? 0, message: String(result.message ?? '').slice(0, 300) } }
          settings.update({ aggregate: { ...section, providers } })
          settings.flush()
        }
        return result
      },
      discover: async id => {
        const providerId = String(id ?? '').trim()
        if (getProvider(providerId) === null) throw httpError(400, `unknown provider "${providerId}"`)
        const ids = await fetchProviderModels(settings.get().aggregate ?? {}, providerId)
        if (ids === null) return { models: null, note: 'this provider declares no model listing' }
        const section = settings.get().aggregate ?? {}
        const providers = { ...(section.providers ?? {}) }
        if (providers[providerId] !== undefined) {
          providers[providerId] = { ...providers[providerId], discovered: ids.slice(0, 300) }
          settings.update({ aggregate: { ...section, providers } })
          settings.flush()
          syncAggregateCatalog()
        }
        return { models: ids }
      },
    },
    // ── fallback chains ─────────────────────────────────────────────────────
    combos: {
      list: () => ({
        combos: normalizeCombos(settings.get().combos),
        // Every id a chain may reference, with the display name the picker uses —
        // the editor offers a searchable list instead of a free-text field, so a
        // typo cannot become a chain link that silently never resolves.
        models: state().catalog.map(entry => ({
          id: entry.id, name: entry.name, channel: entry.channel ?? 'free', vision: entry.vision === true,
          contextWindow: entry.contextWindow, maxOutput: entry.maxOutput,
        })),
        usable: state().catalog.filter(isComboEntry).map(publicCombo),
        strategies: ['fallback', 'round-robin'],
      }),
      preview: patch => {
        if (patch === null || typeof patch !== 'object' || !Array.isArray(patch.models)
          || patch.models.length > 1000 || patch.models.some(id => typeof id !== 'string' || id.length > 300)) {
          throw httpError(400, 'models must be an array of model ids')
        }
        const entries = buildComboCatalog(normalizeCombos([{ name: 'preview', models: patch.models }]), state().catalog)
        return { capacity: entries.length ? publicCombo(entries[0]) : null }
      },
      save: async patch => {
        if (patch === null || typeof patch !== 'object') throw httpError(400, 'the request body must be a JSON object')
        const rows = normalizeCombos(patch.combos)
        // Stored as entered. Links that name nothing right now are kept on purpose:
        // a chain that reaches an EAC model is still correct on a day the lane is
        // closed, and dropping the link would quietly rewrite the user's chain.
        settings.update({ combos: rows })
        settings.flush()
        const catalog = syncAggregateCatalog()
        return { combos: rows, usable: catalog.filter(isComboEntry).map(publicCombo) }
      },
    },
    // ── token savers ────────────────────────────────────────────────────────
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
          ...current,
          prompts,
          ...patch.enabled === undefined ? {} : { enabled: patch.enabled === true },
          ...patch.rtk === undefined ? {} : { rtk: patch.rtk === true },
        } })
        settings.flush()
        return publicTokenSaver(settings.get().tokenSaver)
      },
    },
    // ── the five local answers ──────────────────────────────────────────────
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
    // Connection recipes for the local gateway, generated from the live port and
    // key so the page never shows a stale address after a port fallback.
    clients: () => clientSnippets({
      forward: { running: forward !== null, port: forward?.port ?? 0, lan: { running: relay !== null, port: relay?.port ?? 0, addresses: lanAddresses() } },
      key: settings.get().forwardKey ?? '',
      lanKey: settings.get().forwardLanKey ?? '',
      models: publicModelRows().map(row => row.id),
    }),
    // The absorbed channel pack's liveness, for the 免费接入 page: the page
    // renders its channel grid from this bit plus the pack's own RPC.
    channels: () => channelPack,
    // `createApiRoutes` 在模块顶层，闭包里的东西必须从这里递进去 —— 路由里
    // 直接写 `codeArtsSweep` 会 ReferenceError（node --check 抓不到）。
    codeArtsRefresh: async options => codeArtsSweep(options),
    codeArtsRefreshLast: () => codeArtsLastSweep,
    qoderCheckin: async options => qoderCheckinSweep(options),
    qoderCheckinLast: () => qoderCheckinLast,
    // Whether the co-paid lane is open on this host at all — the settings page's
    // one-bit answer to "why do I see no EAC group" (issue #60). Reads the gate,
    // not the listing: a closed gate and a dead relay are different sentences.
    laneAvailable: () => sealedCredentialOf() !== null,
    forwardInfo: () => ({
      running: forward !== null,
      port: forward?.port ?? 0,
      error: forwardError,
      notice: forwardNotice,
      egress: modelRuntime.egress,
      lan: {
        running: relay !== null,
        port: relay?.port ?? 0,
        host: relay?.host ?? '',
        error: relayError,
        addresses: lanAddresses(),
      },
    }),
    // The subscription URL is a credential: only its masked label ever leaves
    // this process. `active` mirrors what egressFetch is actually doing right
    // now (direct until the relay finishes starting, direct again once closed).
    egressInfo: () => ({
      running: outletRelay !== null,
      active: outletRelay !== null,
      mode: outletRelay?.mode ?? '',
      outlet: outletRelay === null ? '' : outletLabel(outletRelay.url ?? ''),
      // Cached readings: `/summary` is synchronous, so the live controller call
      // lives in `outletStatus` below and only the last answer is echoed here.
      node: outletNode.node,
      nodeDelayMs: outletNode.delayMs,
      nodeAt: outletNode.at,
      latencyMs: modelRuntime.gatewayLatency.ms,
      latencyAt: modelRuntime.gatewayLatency.at,
      // `dead` is the managed mihomo dying after startup — surfaced through the
      // same field so the settings page shows why traffic fell back to direct.
      error: outletError !== '' ? outletError : (outletRelay?.dead ?? ''),
    }),
    // The settings page polls this while the outlet is on: which node url-test is
    // carrying traffic on is mihomo's own state, and it changes without anything
    // else in this process moving.
    outletStatus: () => readOutletStatus(),
    rotateKey: () => {
      const minted = generateKey()
      settings.update({ forwardKey: minted })
      settings.flush()
      return minted
    },
    rotateLanKey: () => {
      const minted = generateKey()
      settings.update({ forwardLanKey: minted })
      settings.flush()
      return minted
    },
    testModel: (id, effort, options) => modelRuntime.testModel(id, effort, options),
    meta: () => ({
      version: packageVersion,
      distribution,
      generation,
      reloadedAt: settings.get().reloadedAt ?? 0,
      reloadCount: settings.get().reloadCount ?? 0,
      dataDir,
      autoReloadWatch: settings.get().autoReloadWatch === true,
      lastReload: globalThis[Symbol.for('get-it-for-free.last-reload')] ?? undefined,
      purgeSample: globalThis[Symbol.for('get-it-for-free.purge-sample')] ?? undefined,
    }),
    announcements: {
      view: feedView,
      /** Persist the complete acked set the caller assembled (full-replace
       *  semantics: the caller decides additions *and* clearings). */
      ack: ids => {
        settings.update({ announcementsAcked: [...ids] })
        settings.flush()
        return feedView()
      },
      refresh: () => feed.poll(),
    },
    update: {
      status: () => managed
        ? { ...updater.status(), managed: true, available: false, latest: '' }
        : { ...updater.status(), notifiedFor: updateNotifiedFor },
      check: async () => {
        if (managed) throw httpError(409, MANAGED_MESSAGE)
        const result = await updater.check()
        pushUpdate(true)
        return result
      },
      apply: applyUpgrade,
    },
    hotReload: () => {
      if (managed) throw httpError(409, MANAGED_MESSAGE)
      return reloadFromDisk()
    },
    /** Fixed for this generation; the settings API cannot flip it (see below). */
    managedDistribution: managed,
    push,
    connection: fenceConnection,
    /** The real connection service's RPC entry — `connection` above只够做准入校验。 */
    rpcCall: connectionRpcCall,
    onAdmissionRejection: logAdmissionRejection('settings API'),
    /** Read on every ask, so a machine that changed networks answers with the
     *  interfaces it has now rather than the ones the relay started on. */
    lanAddresses,
    logger,
  })

  // The dashboard half runs in its own fiber so that a composition without an
  // HTTP server cannot take the model lane down with it.
  //
  // `ctx.inject(deps, callback)` is cordis' "run this once these services exist":
  // the callback pends while `webServer` is absent *or merely not provided yet*,
  // and is re-run if the service is replaced. That pending is the whole point —
  // reading `ctx.get('webServer')` once at apply time answered `undefined` in the
  // real web composition (plugins load before the browser half publishes it), the
  // routes never registered, and the settings page had no data source while a web
  // server was busy serving it.
  ctx.inject(['webServer'], scoped => {
    const server = scoped.webServer
    scoped.effect(() => server.register({ kind: 'prefix', path: '/api/get-it-for-free', handler: api }), 'get-it-for-free: api routes')
    // The events stream is an exact route: exact dispatch outranks the prefix, so
    // the hub's handler owns the socket while every other path still lands on the
    // JSON API.
    scoped.effect(() => server.register({ kind: 'exact', path: '/api/get-it-for-free/events', handler: eventsRoute }), 'get-it-for-free: events stream')
    logger.info?.('get-it-for-free: settings API mounted at /api/get-it-for-free')
  })

  /** Adopt one request as a live push stream, after the trust fence. */
  function eventsRoute(req, res) {
    const rejection = rejectionFor(req, fenceConnection, logAdmissionRejection('events'))
    if (rejection !== undefined) {
      res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(rejection === 401 ? 'unauthorized' : rejection === 503 ? 'admission unavailable' : 'forbidden')
      return
    }
    push.attach(req, res, helloPayload())
  }

  function helloPayload() {
    return {
      version: packageVersion,
      announcements: { unread: feedView().unread, fetchedAt: feedView().fetchedAt },
      update: { available: updater.status().available, latest: updater.status().latest },
      reloadedAt: settings.get().reloadedAt ?? 0,
    }
  }

  // ── boot + background loop ──────────────────────────────────────────────────
  ctx.effect(() => () => {
    modelRuntime.dispose()
    stores.dispose()
  }, 'get-it-for-free: stores')

  ctx.effect(() => () => {
    void forward?.close().catch(() => {})
    void relay?.close().catch(() => {})
    void outletRelay?.close().catch(() => {})
  }, 'get-it-for-free: forward listener')

  ctx.effect(() => () => { registration() }, 'get-it-for-free: adapter routes')

  ctx.effect(() => () => {
    disposed = true
    eacLoginPoller.reset()
    // The geography-reprobe timer belongs to this generation; without this it
    // outlives teardown and fires a forced probe round after the stores it
    // reads have been disposed (the rejection gets swallowed, quota burned).
    modelRuntime.dispose()
    push.dispose()
    watcher?.()
  }, 'get-it-for-free: push + watcher')

  ctx.effect(() => {
    void (async () => {
      modelRuntime.setAttributionUserAgent(await resolveAttributionUserAgent(logger))
      if (disposed) return
      // First: the catalog refresh and its probe round below go through
      // egressFetch, so the outlet must be carrying traffic before they run.
      await syncEgress()
      if (disposed) return
      // The listeners next, ahead of the round that goes out: they answer local
      // sockets and nothing in them depends on the gateway. Binding them after
      // the full listing + probe round meant a lane that stalled held the port
      // down for the whole round — the settings page still said it was on, and
      // it only started when the user clicked 应用, whose POST calls
      // `syncForward()` by itself.
      await syncForward()
      if (disposed) return
      await syncRelay()
      if (disposed) return
      // Every await here is a chance for teardown to have run underneath this
      // boot: a resumed refresh would force a probe round against stores it
      // disposed. The round is boot's only network step, so it is the one held
      // to a failure of its own — a throw here used to take the watcher, the
      // topology event and the upgrade marker below down with it, reported as
      // a single "startup refresh failed" line.
      try {
        await refreshCatalog({ probe: true, force: true })
      } catch (error) {
        logger.warn?.(`get-it-for-free: startup refresh failed (${error?.message ?? error})`)
      }
      if (disposed) return
      syncWatcher()
      emitTopology()
      push.emit('hello', helloPayload())
    })().catch(error => logger.warn?.(`get-it-for-free: startup refresh failed (${error?.message ?? error})`))
  }, 'get-it-for-free: boot refresh')

  // Feed poll: shortly after boot, then on the configured period. Concurrency
  // with a manual refresh is harmless — polls share one in-flight request.
  // A managed install polls nothing: the pack speaks for the plugin.
  ctx.effect(() => {
    if (managed) return
    const first = setTimeout(() => { void feed.poll() }, 12_000)
    first.unref?.()
    return () => clearTimeout(first)
  }, 'get-it-for-free: first feed poll')

  /**
   * Run one task every `ms` for as long as this generation lives.
   *
   * A plain unref'd timer chain, on purpose. `ctx.interval` is a mixin over the
   * `timer` service, and reading it from a fiber that did not name `timer` in
   * `inject` throws inside the real cordis proxy (`cannot get property "timer"
   * without inject`) instead of answering `undefined` — that one read is what
   * stopped the whole plugin from activating. `timer` is not worth declaring on a
   * headless composition, and the mixin adds nothing here beyond `setTimeout` plus
   * a disposer: it must not hold the process open, and `disposed` ends it when the
   * fiber goes away. Without any loop the availability probe would run once at
   * boot, so a model that throttled, recovered, or moved behind the region gate
   * would keep the picker position it was first given.
   */
  // `ms` may be a function: the period is re-read on every re-arm, so an
  // interval changed on the settings page takes effect from the next cycle
  // instead of echoing a number the running timer will never observe.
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

  if (!managed) {
    every(() => {
      void feed.poll()
      const hours = settings.get().updateCheckHours ?? 6
      if (hours > 0) void updater.check().then(() => pushUpdate(false)).catch(() => {})
    }, () => positiveOr(settings.get().feedPollMinutes, 30, 5) * 60_000)
  }
  // The probe period is in minutes, and one minute is the floor — a value of 0 or
  // a negative one would otherwise spin. This used to read `Math.max(60, …)`,
  // which floored every interval below an hour *including the shipped default of
  // 15*, so the number on the settings page was silently ignored.
  every(() => {
    void (async () => {
      await watchEgress()
      await refreshCatalog({ probe: true })
    })().catch(error => logger.warn?.(`get-it-for-free: periodic refresh failed (${error?.message ?? error})`))
  }, () => positiveOr(settings.get().probeIntervalMinutes, 15, 1) * 60_000)
  // ── 每天 12:00 重新拉取各渠道的可用模型 ────────────────────────────────────
  // 每个渠道适配器都把远端模型目录缓存进进程内存（`remoteModels`，一个进程只拉
  // 一次），所以上游悄悄上了新模型（例如 Qoder 那边多出 Kimi K3 Pro）时，不重启
  // 就永远看不到。这里每天本地时间 12:00 让 channel-pack 清掉缓存重拉一次。
  //
  // 「过了 12 点才开机」和「昨天中午没刷」都靠 settings.lastModelRefreshAt 判断：
  // 只要上次成功刷新早于今天的 12:00，启动后就立刻补一次，不必等到明天。
  const MODEL_REFRESH_HOUR = 12
  const noonAt = at => {
    const when = new Date(at)
    when.setHours(MODEL_REFRESH_HOUR, 0, 0, 0)
    return when.getTime()
  }
  let modelRefreshTimer
  /**
   * @param {string} reason 人类可读的原因（写日志 / 落 lastModelRefreshAt）
   * @param {string[]} [onlyProviders] 只刷新这几个渠道；省略 = 全部
   */
  async function refreshChannelModels(reason, onlyProviders) {
    // 'logged-in' = 只刷已接账号的渠道（启动时的默认口径，见 armModelRefresh）。
    const loggedInOnly = onlyProviders === 'logged-in'
    const subset = Array.isArray(onlyProviders) && onlyProviders.length > 0 ? onlyProviders : undefined
    // 首选：直接调 pack 的刷新函数（清进程内缓存 + 广播目录变更 + 预拉一次目录）。
    // 桌面端宿主侧没有稳定的 RPC 对端，直调是唯一不依赖 connection 的可靠路径。
    const direct = channelPackModule?.refreshModelCatalog
    if (typeof direct === 'function') {
      try {
        const targeted = channelPackModule?.refreshModelCatalogForLoggedIn
        const refreshed = loggedInOnly && typeof targeted === 'function'
          ? await targeted(ctx.get?.('accountPool'))
          : subset === undefined ? direct() : direct(subset)
        emitTopology()
        settings.update({ lastModelRefreshAt: Date.now() })
        logger.info?.(`get-it-for-free: 已刷新 ${refreshed.length} 个渠道的模型目录（${reason}）`)
        // 清完缓存后立刻把目录拉一遍：适配器是懒加载的，不主动拉就只是「缓存空了」，
        // 用户打开选择器那一刻才去请求，会看到空/旧列表。失败无所谓（适配器自己会兜底）。
        //
        // ⚠️ `Promise.resolve(fn())` **先求值再包装**：fn 同步抛错时，异常在进
        // Promise 之前就已经飞出这一行，外面挂的 `.catch` 接不到（2026-12-04 修）。
        // 必须写成 async 箭头函数，让同步 throw 变成 rejected promise。
        for (const provider of refreshed) {
          void (async () => { await ctx.llm?.listModels?.(provider) })().catch(() => {})
        }
        return true
      } catch (error) {
        logger.warn?.(`get-it-for-free: 进程内刷新失败，改走 RPC（${error?.message ?? error}）`)
      }
    }
    const call = connectionRpcCall()
    if (typeof call !== 'function') {
      logger.warn?.(`get-it-for-free: 渠道模型刷新跳过（既没有 pack 句柄，也没有 connection.rpc：${reason}）`)
      return false
    }
    try {
      const reply = await call('/api', 'channel-pack', { method: 'model.refresh', payload: {} })
      if (reply !== undefined && reply?.ok === false) {
        throw new Error(reply?.error?.message ?? 'model.refresh rejected')
      }
      settings.update({ lastModelRefreshAt: Date.now() })
      const providers = Array.isArray(reply?.value?.refreshed) ? reply.value.refreshed.length : 0
      logger.info?.(`get-it-for-free: 已刷新 ${providers} 个渠道的模型目录（${reason}）`)
      return true
    } catch (error) {
      logger.warn?.(`get-it-for-free: 渠道模型刷新失败（${reason}）：${error?.message ?? error}`)
      return false
    }
  }
  /**
   * 排下一次模型目录刷新。
   *
   * ## 2026-11-30 改：**每次启动都刷一次**（用户要求）
   *
   * 原来只有「每日 12:00」和「错过今天的 12:00 才补刷」两个时机。问题是上游会改
   * **模型名本身**：`deepseek-v4.1-flash` 与 `deepseek-v4.1-flash-1017` 是两个名字，
   * 只有后者可调用（同一天实测）。名字一换，缓存里的旧名就调不动，而用户重启后
   * 通常马上就要用——等到中午等于白等一上午。
   *
   * 所以：**每次进程启动都刷一次**，范围只限**已接账号的渠道**
   * （`refreshChannelModels(reason, 'logged-in')`）。不刷没账号的渠道，是因为它们
   * 在卡片页本来就收在「＋ 添加渠道」里；十几个渠道全刷既慢又容易撞上游限流。
   *
   * 每日 12:00 那条**保留**：一天里上游也可能上新模型，而进程可能连开几天不重启。
   * 两条各有理由，不重叠：启动管「换了名字要立刻能用」，12:00 管「跑了很久也要更新」。
   */
  function armModelRefresh(delayMs) {
    if (disposed) return
    clearTimeout(modelRefreshTimer)
    if (delayMs === undefined) {
      // 启动：等宿主把适配器与账号池挂完（1.5s 是实测能稳的窗口），
      // 然后只刷有账号的渠道。刷完再自己排下一次（明天 12:00）。
      modelRefreshTimer = setTimeout(() => {
        if (disposed) return
        // `.catch` 必须挂在 `.finally` **之后**：`finally` 的回调自己抛错时，
        // 那个 rejection 会替换掉原来的结果继续往上走。runModelRefresh 内部
        // 已经 try/catch 过一轮，这里兜的是「排下一次」那段算术。
        void runModelRefresh('启动', 'logged-in').finally(() => {
          const target = (() => {
            const now = Date.now()
            const todayNoon = noonAt(now)
            return now < todayNoon ? todayNoon : noonAt(now + 24 * 60 * 60_000)
          })()
          armModelRefresh(Math.max(1000, target - Date.now()))
        }).catch(error => {
          logger.warn?.(`get-it-for-free: 启动模型刷新收尾失败（${error?.message ?? error}）`)
        })
      }, 1500)
      modelRefreshTimer.unref?.()
      return
    }
    modelRefreshTimer = setTimeout(() => {
      if (disposed) return
      void runModelRefresh('每日 12:00').finally(() => armModelRefresh()).catch(error => {
        logger.warn?.(`get-it-for-free: 每日模型刷新收尾失败（${error?.message ?? error}）`)
      })
    }, delayMs)
    modelRefreshTimer.unref?.()
  }
  /**
   * 跑一轮模型刷新。
   *
   * @param {string} reason 写日志 / 落 lastModelRefreshAt 用
   * @param {'logged-in'|undefined} scope 只刷已接账号的渠道（启动用）
   */
  async function runModelRefresh(reason, scope) {
    try {
      const entry = await modelSync.run({ reason, scope })
      const failed = Object.values(entry?.providers ?? {}).filter(row => typeof row?.error === 'string').length
      if (failed > 0) logger.warn?.(`get-it-for-free: ${failed} 个渠道的模型目录本次没刷新成功（${reason}）`)
      return failed === 0
    } catch (error) {
      logger.warn?.(`get-it-for-free: 模型同步失败（${reason}）：${error?.message ?? error}`)
      return false
    }
  }
  armModelRefresh()
  ctx.effect(() => () => clearTimeout(modelRefreshTimer), 'get-it-for-free: model refresh')
  // A failing egress watch means the network is down, which is worth one line —
  // and only the first of a streak, or a dead link would write every two minutes
  // until the next restart. A success resets the flag for the next outage.
  let egressWarned = false
  every(() => {
    void watchEgress()
      .then(() => {
        egressWarned = false
        // url-test re-ranks on its own 5-minute cycle; the node shown on the
        // settings page follows the same cadence as the exit reading.
        void readOutletStatus().catch(() => {})
      })
      .catch(error => {
        if (!egressWarned) logger.warn?.(`get-it-for-free: egress watch failed (${error?.message ?? error})`)
        egressWarned = true
      })
  }, 120_000)
  // The first update check waits for the boot refresh to settle, then runs once
  // even when the periodic poll is disabled (hours === 0 means opt out fully).
  // Managed installs check nothing — the pack that installed them decides.
  ctx.effect(() => {
    if (managed) return
    const first = setTimeout(() => {
      const hours = settings.get().updateCheckHours ?? 6
      if (hours <= 0) return
      void updater.check().then(() => pushUpdate(false)).catch(() => {})
    }, 40_000)
    first.unref?.()
    return () => clearTimeout(first)
  }, 'get-it-for-free: first update check')

  // Feed arrivals re-read the update status, so a newly published release reaches
  // the page without waiting for the next periodic check.
  refreshUpdatePush = () => pushUpdate(false)

  function emitTopology() {
    try { ctx.emit?.('llm/adapters-updated') } catch { /* no listener surface */ }
    registration.replace(routes())
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

/**
 * An error the settings API presents with its own status line, not a bare 500.
 * Used where a refusal is the *correct* answer — a managed install declining to
 * update itself — so the page can say why instead of blaming a fault.
 */
function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

/**
 * A period that cannot become a hot loop.
 *
 * `setTimeout(fn, NaN)` is `setTimeout(fn, 1)` in Node, and a settings file the
 * user edits by hand (the only way in on a headless composition) can carry
 * anything. Both timers below take their period from a stored number, so the
 * guard belongs here rather than in each caller.
 */
function positiveOr(value, fallback, floor = 1) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.max(floor, Math.trunc(number))
}

/**
 * Coerce the settings a timer or the wire reads.
 *
 * The settings page's own cleared input field posts `0`: on the output ceiling
 * that read as `min(model capacity, 0)` and every turn came back capped at the
 * 512-token floor, and on a period it asked for a probe round a minute. A value
 * that is not a positive number is "the user did not set one", so it falls back
 * to what ships rather than being clamped into an extreme.
 */
function sanitizeSettings(patch, current) {
  const next = { ...patch }
  const positive = (key, fallback) => {
    if (next[key] === undefined) return
    const value = Number(next[key])
    next[key] = Number.isFinite(value) && value > 0 ? Math.trunc(value) : (Number(current[key]) || fallback)
  }
  positive('probeIntervalMinutes', 15)
  positive('feedPollMinutes', 30)
  positive('defaultMaxTokens', 32768)
  if (next.updateCheckHours !== undefined) {
    // Zero is a real answer here: it means "stop checking for updates".
    const hours = Number(next.updateCheckHours)
    next.updateCheckHours = Number.isFinite(hours) && hours >= 0 ? Math.trunc(hours) : (Number(current.updateCheckHours) || 6)
  }
  return next
}

/**
 * Resolve an image attachment into a data URL the provider can accept.
 *
 * The attachment service exposes a host path, not bytes; reading it here keeps the
 * plugin free of a second credential path. An unresolvable image is reported as a
 * warning and dropped — the runtime has already text-projected files, and a
 * text-only model never sees an image block in the first place.
 */
function imageResolver(ctx, logger) {
  if (typeof ctx.get !== 'function') return undefined
  const cache = new Map()
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024
  return ref => {
    // Looked up per call, not once at apply time: this is the third instance of
    // the same cordis trap the release note describes for `webServer` and
    // `connection` — a service that plugins load before is not provided yet, so a
    // one-shot read silently cost the whole feature (here: image attachments,
    // with nothing in the log to say so).
    const attachments = ctx.get('attachments')
    if (attachments === undefined || typeof attachments.imageHostPath !== 'function') return undefined
    const id = String(ref?.attachmentId ?? '')
    if (id === '') return undefined
    const cached = cache.get(id)
    if (cached !== undefined) return cached
    try {
      const hostPath = attachments.imageHostPath(ref)
      if (typeof hostPath !== 'string' || hostPath === '') return undefined
      const size = fs.statSync(hostPath).size
      if (size > MAX_IMAGE_BYTES) { logger.warn?.(`get-it-for-free: image ${id} is ${size} bytes, above the ${MAX_IMAGE_BYTES} send limit`); return undefined }
      const media = typeof ref.mediaType === 'string' ? ref.mediaType : 'image/png'
      const url = `data:${media};base64,${fs.readFileSync(hostPath).toString('base64')}`
      if (cache.size > 48) cache.clear()
      cache.set(id, url)
      return url
    } catch (error) {
      logger.warn?.(`get-it-for-free: could not read image ${id} (${error?.message ?? error})`)
      return undefined
    }
  }
}

/** The fixed failure classes the pool proxy may surface to the client. */
const POOL_REASONS = new Set(['no-lane', 'gateway-status', 'malformed', 'unreachable'])

/**
 * Leave one line per panel RPC on disk.
 *
 * The settings page can only show what the envelope says, and an envelope with
 * `{ok:false}` plus an empty `error` renders as the useless word `rpc-failed`.
 * The interesting part — which envelope it was, and what came back — only exists
 * here in the host, so it goes to a log instead of nowhere.
 */
function noteRpcBridge(method, durationMs, reply, error) {
  try {
    const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
    fs.mkdirSync(dir, { recursive: true })
    const shape = value => {
      if (value === undefined) return 'undefined'
      if (value === null) return 'null'
      if (typeof value !== 'object') return typeof value
      const keys = Object.keys(value).slice(0, 8).join(',')
      const ok = value.ok === undefined ? '' : ` ok=${String(value.ok)}`
      const err = value.error === undefined ? '' : ` error=${JSON.stringify(value.error).slice(0, 200)}`
      return `{${keys}}${ok}${err}`
    }
    const line = [
      new Date().toISOString(),
      method,
      `${durationMs}ms`,
      error === undefined ? `reply=${shape(reply)}` : `threw=${String(error?.stack ?? error).slice(0, 600)}`,
    ].join(' | ')
    fs.appendFileSync(path.join(dir, 'rpc.log'), line + '\n')
  } catch {
    // Diagnostics must never break the call itself.
  }
}

/**
 * The settings page's HTTP surface.
 *
 * Every route runs the trust fence first: the connection service's own
 * admission when the composition mounts it (the same check the kernel applies
 * to `/api`), otherwise the structural replica in src/trust.js. The plugin's
 * prefix outranks `/api` in webServer's longest-prefix dispatch, so without
 * this fence these routes would answer callers the app itself would refuse.
 */
export function createApiRoutes(deps) {
  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const routePath = url.pathname.replace(/^\/api\/get-it-for-free/, '').replace(/\/+$/, '') || '/'
    const method = String(req.method ?? 'GET').toUpperCase()
    const rejection = rejectionFor(req, deps.connection, deps.onAdmissionRejection)
    const send = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    }
    if (rejection !== undefined) return send(rejection, {
      error: rejection === 401 ? 'unauthorized' : rejection === 503 ? 'admission unavailable' : 'forbidden',
    })
    try {
      if (method === 'GET' && routePath === '/summary') {
        return send(200, buildSummary(deps))
      }
      // 用户在风险告知页按了「删除该插件并退出」：把本插件从这台机器上摘掉。
      // 先改清单（同步、可回滚），再回一个 200，然后交给一个 detach 的 shell
      // 去删目录并退出 App——删自己的目录不能在请求处理中做，模块还在内存里。
      if (method === 'POST' && routePath === '/uninstall') {
        const result = uninstallPlugin({ packageDir: PKG_DIR })
        if (result.ok !== true) return send(500, result)
        setTimeout(() => {
          try {
            spawnDetachedRemoval({ packageDir: PKG_DIR }).catch(() => {})
          } catch (error) {
            deps.logger?.warn?.(`get-it-for-free: 卸载收尾失败 (${error?.message ?? error})`)
          }
        }, 900)
        return send(200, { ok: true, removed: result.removed, dataKept: result.dataKept })
      }
      // 宿主 RPC 的进程内桥：页面里的 connection.rpc 在桌面端挂起，但插件宿主
      // 自己的 ctx.connection 还能发同样的调用。按钮类动作统一从这里过。
      if (method === 'POST' && routePath === '/rpc') {
        const body = await readJson(req)
        const name = typeof body?.method === 'string' ? body.method : ''
        if (name === '') return send(400, { error: 'method required' })
        // `deps.connection` is the admission view (an `admit` getter only), never
        // the real service, so the RPC entry point must come from `rpcCall`.
        const rpc = typeof deps.rpcCall === 'function' ? deps.rpcCall() : undefined
        if (typeof rpc !== 'function') return send(503, { error: 'connection.rpc unavailable' })
        const startedAt = Date.now()
        try {
          const reply = await rpc('/api', 'channel-pack', { method: name, payload: body?.payload })
          // 面板报错只有一个「rpc-failed」，看不出是哪一层。这里把每次桥接的
          // 结果形状记下来：ok/error 是谁返回的、有没有 message，一次点击就能查。
          noteRpcBridge(name, Date.now() - startedAt, reply, undefined)
          return send(200, { ok: true, reply })
        } catch (error) {
          noteRpcBridge(name, Date.now() - startedAt, undefined, error)
          return send(502, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/channels') {
        return send(200, await readChannelStatuses())
      }
      if (method === 'GET' && routePath === '/stats') {
        return send(200, buildStats(deps.stats.get(), deps.catalog()))
      }
      // ── 模型目录同步（对标 dsh-model-sync 的目录那一半）──────────────────────
      if (method === 'GET' && routePath === '/model-sync') {
        return send(200, deps.modelSync.status())
      }
      // 手动同步要串行跑完十几个渠道的目录拉取，8 秒兜底必然超时，所以这里本身
      // 不设上限，交给面板侧给足 timeout；引擎内部按渠道逐个限时 25 秒。
      if (method === 'POST' && routePath === '/model-sync/run') {
        try {
          return send(200, await deps.modelSync.run({ reason: '手动同步' }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 豆包工作（多账号 / 额度 / 模型目录 / 每日签到）──────────────────────
      if (method === 'GET' && routePath === '/doubao/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.doubao.status({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 粘 cookie 就行：一个账号一条记录，几条记录就是几个账号并行用。
      if (method === 'POST' && routePath === '/doubao/accounts') {
        try {
          const body = await readJson(req)
          return send(200, await deps.doubao.addAccount({ cookie: body?.cookie, name: body?.name }))
        } catch (error) {
          return send(400, { error: String(error?.message ?? error).slice(0, 300), code: String(error?.code ?? '') })
        }
      }
      if (method === 'POST' && routePath === '/doubao/accounts/remove') {
        try {
          const body = await readJson(req)
          if (typeof body?.id !== 'string' || body.id === '') return send(400, { error: 'id required' })
          return send(200, await deps.doubao.removeAccount(body.id))
        } catch (error) {
          return send(400, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 面板上的续期 / 刷新余额 / 刷新模型各打一块，不互相捎带。
      if (method === 'POST' && routePath === '/doubao/refresh') {
        try {
          const body = await readJson(req)
          const part = ['probe', 'quota', 'models'].includes(body?.part) ? body.part : 'all'
          // 手点刷新要穿透 10 分钟目录缓存；定时任务与自动刷新不传 force，仍走节流。
          const force = body?.force === true
          return send(200, await deps.doubao.refresh({ id: typeof body?.id === 'string' ? body.id : '', part, force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 模型开关：豆包一次请求只带一个 model_item_key，所以这里的「关掉」
      // 只是不在面板上列它，不会影响别的账号。
      if (method === 'POST' && routePath === '/doubao/models/toggle') {
        try {
          const body = await readJson(req)
          const disabled = body?.disabled !== false
          let ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string') : []
          if (body?.all === true) {
            const rows = await deps.doubao.status()
            const set = new Set()
            for (const account of rows.accounts) for (const model of account.modelList ?? []) set.add(model.id)
            ids = [...set]
          }
          return send(200, await deps.doubao.setModelsDisabled({ ids, disabled }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/doubao/accounts/update') {
        try {
          const body = await readJson(req)
          if (typeof body?.id !== 'string' || body.id === '') return send(400, { error: 'id is required' })
          const patch = typeof body?.enabled === 'boolean' ? { enabled: body.enabled } : {}
          return send(200, await deps.doubao.updateAccount(body.id, patch))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 智商检测：真发一条消息，回 {ok, firstMs, totalMs, nickname, text}
      if (method === 'POST' && routePath === '/doubao/degrade') {
        try {
          const body = await readJson(req)
          const id = typeof body?.id === 'string' ? body.id : ''
          const modelId = typeof body?.modelId === 'string' && body.modelId !== '' ? body.modelId : '0'
          return send(200, await deps.doubao.degrade({ id, modelId }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/doubao/chat') {
        try {
          const body = await readJson(req)
          if (typeof body?.prompt !== 'string' || body.prompt === '') return send(400, { error: 'prompt is required' })
          const id = typeof body?.id === 'string' ? body.id : ''
          return send(200, await deps.doubao.talk(id, {
            prompt: body.prompt,
            modelId: typeof body?.modelId === 'string' && body.modelId !== '' ? body.modelId : '0',
            reasoningLevel: Number(body?.reasoningLevel) || 0,
            taskMode: body?.taskMode === true,
            conversationId: typeof body?.conversationId === 'string' ? body.conversationId : '',
          }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 登录：POST 开浏览器并开始等，GET 轮询进度，cancel 收窗。
      //
      // 顺序反过来了 —— 先直读本机浏览器（用户 Chrome 里本来就登着豆包，插件
      // 却让他在一个空白浏览器里再扫一次码，纯属绕路）：读到几份就直接建号，
      // 回 done 态，前端 login.poll 照旧认。一份都读不到才开登录窗兜底。
      if (method === 'POST' && routePath === '/doubao/login') {
        try {
          let direct = { created: 0, skipped: 0, accounts: [], error: '' }
          try {
            direct = await deps.doubao.importFromBrowser()
          } catch (error) {
            // 直读失败不该挡住兜底：读浏览器是加速，登录窗才是保险。
            deps.logger?.warn?.(`get-it-for-free: 豆包直读本机浏览器失败（${error?.message ?? error}）`)
          }
          if (Number(direct.created) > 0) {
            const done = deps.doubao.login.remember(direct)
            return send(200, done ?? {
              status: 'done',
              at: Date.now(),
              account: direct.accounts[0] ?? null,
              error: null,
              browser: '',
              steps: [],
              accounts: direct.accounts,
              created: direct.created,
              skipped: direct.skipped,
            })
          }
          const started = await deps.doubao.login.start()
          return send(200, {
            ...started,
            // 兜底时明确告诉前端：本机没有可直读的登录态，接下来会开新窗口。
            browser: '',
            note: '本机浏览器没有豆包登录态，将打开新窗口登录',
            skipped: Number(direct.skipped) || 0,
          })
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/doubao/login') {
        return send(200, deps.doubao.login.status())
      }
      if (method === 'POST' && routePath === '/doubao/login/cancel') {
        return send(200, deps.doubao.login.cancel())
      }
      // ── CodeArts 令牌续期 ───────────────────────────────────────────────────
      // 华为过期回 400 APIG.0602，渠道包的 401 兜底够不到，所以插件自己按
      // expires_at 续。面板上的「立即续期」按钮打这个口，后台每 20 分钟也会自己跑。
      if (method === 'GET' && routePath === '/codearts/refresh') {
        return send(200, { last: deps.codeArtsRefreshLast() })
      }
      if (method === 'POST' && routePath === '/codearts/refresh') {
        try {
          const body = await readJson(req)
          return send(200, await deps.codeArtsRefresh({ force: body?.force === true }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── Qoder 每日签到 ─────────────────────────────────────────────────────
      // 渠道包那边按「今天跑过没有」记日子，10:00（UTC+8）之前跑过就把整天挡掉，
      // 中国版账号因此常年显示「未开启」。这里按活动本身判断，GET 看结果、POST 立刻跑。
      if (method === 'GET' && routePath === '/qoder/checkin') {
        return send(200, { last: deps.qoderCheckinLast() })
      }
      if (method === 'POST' && routePath === '/qoder/checkin') {
        try {
          const body = await readJson(req)
          return send(200, await deps.qoderCheckin({ force: body?.force === true }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── CodeBuddy CLI 通道 ───────────────────────────────────────────────────
      if (routePath === '/cli-lane/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.cliLane.status({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // One minimal CLI turn, so the settings card can show why a real turn
      // failed instead of the user having to spend a session turn to find out.
      if (routePath === '/cli-lane/self-test') {
        try {
          return send(200, await deps.cliLane.selfTest({}))
        } catch (error) {
          return send(500, { ok: false, code: 'CLI_SELFTEST_FAILED', message: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── MiMo（小米桌面端额度）────────────────────────────────────────────────
      if (routePath === '/mimo/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.mimo.status({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 千问办公（QwenWork）──────────────────────────────────────────────────
      // 没登录就是一条模型都不投放，所以卡片要能自己起登录、退出、重新读目录。
      if (method === 'GET' && routePath === '/qwenwork/status') {
        try {
          return send(200, await deps.qwenwork.status())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/login') {
        try {
          return send(200, deps.qwenwork.login())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/logout') {
        try {
          return send(200, await deps.qwenwork.logout())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/reload') {
        try {
          return send(200, await deps.qwenwork.reload())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 额度与续期：卡片上那两个按钮要的东西。额度只在服务端，所以每次点都要真的问一次；
      // 续期会轮换 refresh_token（单代际），只允许用户手点触发。
      if (method === 'GET' && routePath === '/qwenwork/quota') {
        try {
          // 多账号之后额度是每一条各自的：给了 accountId 就查那一条，没给查 active。
          return send(200, await deps.qwenwork.quota(url.searchParams.get('accountId') ?? ''))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/renew') {
        try {
          const body = await readJson(req)
          return send(200, await deps.qwenwork.renew(body?.accountId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 模型开关：跟豆包同一条约定（{ids,disabled} 或 {all:true,disabled}）。
      // 一次请求上游只带一个 model key，所以「关掉」只等于不在选择器里列它。
      if (method === 'POST' && routePath === '/qwenwork/models/toggle') {
        try {
          const body = await readJson(req)
          const disabled = body?.disabled !== false
          if (body?.all === true) return send(200, deps.qwenwork.setAllModelsDisabled(disabled))
          const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
          // 没给 ids 也没 all：不动文件，回当前状态，让调用方自己看清发的是什么。
          if (ids.length === 0) {
            const current = await deps.qwenwork.status()
            const off = (current?.modelList ?? []).filter(row => row.disabled === true).map(row => row.id)
            return send(200, { disabledModels: off })
          }
          let last = { disabledModels: [] }
          for (const id of ids) last = deps.qwenwork.setModelDisabled(id, disabled)
          return send(200, last)
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 降智测试：真发一条消息让它画 ASCII，回 {ok, modelId, nickname, text, firstMs, totalMs}。
      if (method === 'POST' && routePath === '/qwenwork/degrade') {
        try {
          const body = await readJson(req)
          const modelId = typeof body?.modelId === 'string' ? body.modelId : ''
          return send(200, await deps.qwenwork.degrade(modelId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 账号测试：只问一句「在的」。给了 accountId 就只验那一条（不切 active）。
      if (method === 'POST' && routePath === '/qwenwork/test') {
        try {
          const body = await readJson(req)
          return send(200, await deps.qwenwork.test(body?.accountId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 千问办公 · 多账号 ───────────────────────────────────────────────────
      // 账号动作一律 POST + body.accountId：id 不进 URL，免得落在访问日志里。
      if (method === 'GET' && routePath === '/qwenwork/accounts') {
        try {
          return send(200, deps.qwenwork.accounts())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 新增账号：起一次 device flow，回 { url, accountId }，授完权账号自己进库。
      if (method === 'POST' && routePath === '/qwenwork/accounts/create') {
        try {
          return send(200, await deps.qwenwork.accountCreate())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 切换当前使用的账号。成功回 { ok, status, accounts, activeAccountId }。
      if (method === 'POST' && routePath === '/qwenwork/accounts/use') {
        try {
          return send(200, await deps.qwenwork.accountUse(await readJson(req)))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 改昵称 / 启停。停用的若是当前账号，active 自己退到下一条。
      if (method === 'POST' && routePath === '/qwenwork/accounts/update') {
        try {
          return send(200, await deps.qwenwork.accountUpdate(await readJson(req)))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 删一条账号。删空且删的是迁移来的那条时，顺手清掉旧凭据文件。
      if (method === 'POST' && routePath === '/qwenwork/accounts/remove') {
        try {
          return send(200, await deps.qwenwork.accountDelete(await readJson(req)))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 秒悟（meoo）额度积分 ─────────────────────────────────────────────────
      // 数据只有一个来源：官方 CLI。插件自己不拼 HTTP，因为 oauth 的 401 自动
      // 刷新归 CLI 管，抢着刷会把用户的 refreshToken 用废。
      if (method === 'GET' && routePath === '/meoo/status') {
        try {
          return send(200, await deps.meoo.status({ force: url.searchParams.get('refresh') === '1' }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meoo/login') {
        try {
          return send(200, deps.meoo.login())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meoo/upgrade') {
        try {
          return send(200, await deps.meoo.upgrade())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      for (const [route, handler] of [
        ['/meoo/test', () => deps.meoo.test()],
        ['/meoo/renew', () => deps.meoo.renew()],
        ['/meoo/logout', () => deps.meoo.logout()],
        ['/meoo/claim', () => deps.meoo.claim()],
      ]) {
        if (method === 'POST' && routePath === route) {
          try {
            return send(200, await handler())
          } catch (error) {
            return send(500, { error: String(error?.message ?? error).slice(0, 300) })
          }
        }
      }
      if (method === 'POST' && routePath === '/meoo/cli/enabled') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meoo.setCliEnabled(body?.enabled !== false))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meoo/enabled') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meoo.setEnabled(body?.enabled !== false))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 秒悟 · 网页版（meoo.com）模型通道 ─────────────────────────────────────
      // 凭据是用户自己的 Cookie 或 CLI 的 accessToken，插件只负责带上它去问一次
      // 模型目录、把额度变成选择器里的模型。401 一律原样回给卡片，让用户自己重贴。
      if (method === 'GET' && routePath === '/meooweb/status') {
        try {
          return send(200, await deps.meooWeb.status())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/login') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb.login(body?.text ?? body?.cookie ?? body?.token ?? ''))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/meooweb/accounts') {
        try {
          return send(200, await deps.meooWeb.accounts())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 余额：额度只在服务端，每次点都真问一次；一条账号一次，失败也带原因。
      if (method === 'GET' && routePath === '/meooweb/credits') {
        try {
          return send(200, await deps.meooWeb.credits())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/accounts/create') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb.accountCreate(body?.text ?? body?.cookie ?? body?.token ?? ''))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/accounts/use') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb.accountUse(body?.accountId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/accounts/update') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb.accountUpdate(body?.accountId, body?.patch))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/accounts/remove') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb.accountRemove(body?.accountId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/logout') {
        try {
          return send(200, await deps.meooWeb.logout())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/meooweb/models') {
        try {
          return send(200, await deps.meooWeb.models())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/models/refresh') {
        try {
          // force：这是用户亲手点的「刷新模型」，凭据被判死时要去浏览器整瓶重抄一次，
          // 不能因为「文件里那份看着没过期」就原样再问一遍、再回同一个 401。
          const rows = await deps.meooWeb.refresh({ force: true })
          return send(200, { models: rows.map(row => ({ id: row.id, name: row.name })) })
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/test') {
        try {
          return send(200, await deps.meooWeb.test())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/model/disabled') {
        try {
          const body = await readJson(req)
          return send(200, deps.meooWeb.setModelDisabled(body?.id ?? body?.model, body?.disabled !== false))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/model/all') {
        try {
          const body = await readJson(req)
          return send(200, deps.meooWeb.setAllModelsDisabled(body?.disabled !== false))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 登录窗：拉起系统浏览器让用户真登录一次，登录态由插件自己的 profile 接住。
      // 两条路 —— 不带 accountId 是「添加新账号」，带 accountId 是「重登这个账号」。
      // 这个请求会一直等到用户登完或者关窗（最长 5 分钟），前端超时要跟着放宽。
      if (method === 'POST' && routePath === '/meooweb/login-window') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb.loginWindow({
            accountId: typeof body?.accountId === 'string' ? body.accountId : '',
            clear: body?.clear !== false,
          }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 有没有可用的系统浏览器（没有就只能退回手贴 Cookie）。前端据此决定
      // 要不要显示「开登录窗」这颗按钮，而不是让用户点了才吃一次错。
      if (method === 'GET' && routePath === '/meooweb/login-available') {
        try {
          return send(200, deps.meooWeb.loginWindowAvailable())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 秒悟 · 开放平台 API Key（A 路的凭据）────────────────────────────
      // 卡片上那块「官方接口」的全部后端。GET 只回状态（有没有、前缀、长度、
      // 落盘位置），明文永远不回页面 —— 前端要的只是「配没配、是哪一把」。
      if (method === 'GET' && routePath === '/meooweb/apikey') {
        try {
          return send(200, await deps.meooWeb['apikey.status']())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 手输的 key：先验后写。验不过照样 200，正文是 { ok:false, error }，
      // 让卡片把那句人话显示在输入框下面，而不是弹一条红色「操作失败」。
      if (method === 'POST' && routePath === '/meooweb/apikey') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb['apikey.set'](body?.apiKey ?? body?.key ?? body?.text ?? ''))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 用现有网页登录态现建一把控制面 key（cookie → /api/v1/user/api-keys → 落盘）。
      if (method === 'POST' && routePath === '/meooweb/apikey/auto') {
        try {
          return send(200, await deps.meooWeb['apikey.auto']())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/apikey/clear') {
        try {
          return send(200, await deps.meooWeb['apikey.clear']())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── 秒悟 · 每日登录积分 ─────────────────────────────────────────────
      // GET 只读状态（今天的记录 + 自动开关 + 这一档给多少分），POST 领一次。
      // 老宿主没有这件事时 GET 回 { supported:false }，卡片据此把那一行整块收起，
      // 不拿一句 404 或「方法不存在」去当错误显示。
      if (method === 'GET' && routePath === '/meooweb/daily-login') {
        try {
          return send(200, await deps.meooWeb['dailyLogin.state']())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/daily-login') {
        try {
          return send(200, await deps.meooWeb['dailyLogin.run']())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // 自动领取开关：写 state.dailyLoginAuto（provider 那边落盘）。
      if (method === 'POST' && routePath === '/meooweb/daily-login/auto') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb['dailyLogin.auto'](body?.enabled !== false))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/outlet') {
        return send(200, await deps.outletStatus())
      }
      // ── the aggregate lane ─────────────────────────────────────────────────
      if (method === 'GET' && routePath === '/providers') {
        const id = url.searchParams.get('id')
        if (id !== null && id !== '') {
          const provider = getProvider(id)
          if (provider === null) return send(404, { error: `unknown provider "${id}"` })
          return send(200, { provider, configured: publicAggregate(deps.settings.get().aggregate).providers[id] ?? null })
        }
        return send(200, { registry: deps.providers.registry(), configured: deps.providers.configured() })
      }
      if (method === 'POST' && routePath === '/providers') {
        const body = await readJson(req)
        return send(200, { ok: true, aggregate: await deps.providers.save(body) })
      }
      if (method === 'POST' && routePath === '/providers/remove') {
        const body = await readJson(req)
        return send(200, { ok: true, aggregate: await deps.providers.remove(body?.providerId) })
      }
      if (method === 'POST' && routePath === '/providers/test') {
        const body = await readJson(req)
        return send(200, await deps.providers.test(body?.providerId))
      }
      if (method === 'POST' && routePath === '/providers/discover') {
        const body = await readJson(req)
        return send(200, await deps.providers.discover(body?.providerId))
      }
      // ── fallback chains ────────────────────────────────────────────────────
      if (method === 'GET' && routePath === '/combos') {
        return send(200, deps.combos.list())
      }
      if (method === 'POST' && routePath === '/combos') {
        const body = await readJson(req)
        return send(200, { ok: true, ...await deps.combos.save(body) })
      }
      if (method === 'POST' && routePath === '/combos/preview') {
        return send(200, deps.combos.preview(await readJson(req)))
      }
      // ── token savers ───────────────────────────────────────────────────────
      if (method === 'GET' && routePath === '/token-saver') {
        return send(200, deps.tokenSaver.get())
      }
      if (method === 'POST' && routePath === '/token-saver') {
        const body = await readJson(req)
        return send(200, { ok: true, tokenSaver: await deps.tokenSaver.set(body) })
      }
      // ── the five local answers ─────────────────────────────────────────────
      if (method === 'GET' && routePath === '/local-optimize') {
        return send(200, deps.localOptimize.get())
      }
      if (method === 'POST' && routePath === '/local-optimize') {
        const body = await readJson(req)
        return send(200, { ok: true, localOptimize: await deps.localOptimize.set(body) })
      }
      // ── connection recipes ─────────────────────────────────────────────────
      if (method === 'GET' && routePath === '/clients') {
        return send(200, deps.clients())
      }
      if (method === 'GET' && routePath === '/meta') {
        return send(200, { ...deps.meta(), feed: { fetchedAt: deps.announcements.view().fetchedAt, source: deps.announcements.view().source, error: deps.announcements.view().error }, update: deps.update.status() })
      }
      if (method === 'POST' && routePath === '/eac/login/start') {
        const started = await deps.eacAuth.start()
        return send(started.error === undefined ? 200 : 404, started.error === undefined ? started : { error: started.error })
      }
      if (method === 'GET' && routePath === '/eac/login/poll') {
        const polled = await deps.eacAuth.poll(url.searchParams.get('link') ?? '')
        const status = polled.error === undefined ? 200 : polled.error === 'bad-link' ? 400 : polled.error === 'no-lane' ? 404 : 502
        return send(status, polled)
      }
      if (method === 'POST' && routePath === '/eac/login/cancel') {
        const cancelled = deps.eacAuth.cancel(url.searchParams.get('link') ?? '')
        return send(cancelled.error === undefined ? 200 : 400, cancelled)
      }
      if (method === 'GET' && routePath === '/eac/status') {
        return send(200, await deps.eacAuth.status())
      }
      if (method === 'POST' && routePath === '/eac/logout') {
        return send(200, await deps.eacAuth.logout())
      }
      if (method === 'POST' && routePath === '/open-external') {
        const target = externalUrl((await readJson(req))?.url)
        if (target === null) return send(400, { error: 'bad-url' })
        let opened = false
        try { opened = await (deps.openExternal ?? openExternal)(target) === true } catch { /* manual link remains available */ }
        return send(200, { ok: true, opened })
      }
      if (method === 'GET' && routePath === '/pool') {
        try { return send(200, await deps.pool()) } catch (error) {
          const reason = POOL_REASONS.has(error?.reason) ? error.reason : 'unreachable'
          deps.logger?.warn?.(`get-it-for-free: pool snapshot unavailable (${reason})`)
          return send(404, { error: `pool unavailable (${reason})` })
        }
      }
      if (method === 'GET' && routePath === '/announcement') {
        // A managed install also stands down the owner's onboarding copy: the
        // pack, not the plugin, speaks for what is new.
        const acknowledged = deps.managedDistribution === true || deps.settings.get().announcementAck === ANNOUNCEMENT_VERSION
        return send(200, { version: ANNOUNCEMENT_VERSION, acknowledged })
      }
      if (method === 'POST' && routePath === '/announcement/ack') {
        // Bounded like every other write to this file: the query string is
        // caller-controlled, and the comparison downstream only ever matches a
        // version id — nothing needs the whole string.
        deps.settings.update({ announcementAck: String(url.searchParams.get('version') ?? ANNOUNCEMENT_VERSION).slice(0, 64) })
        deps.settings.flush()
        return send(200, { ok: true })
      }
      if (method === 'GET' && routePath === '/announcements') {
        const view = deps.announcements.view()
        return send(200, { ...view, acked: [...ackedSet(deps)], notifyOs: deps.settings.get().notifyOs === true })
      }
      if (method === 'GET' && routePath === '/picks') {
        return send(200, await deps.picks.view())
      }
      if (method === 'POST' && routePath === '/announcements/ack') {
        const body = await readJson(req)
        const acked = ackedSet(deps)
        if (body.all === true) {
          // "mark all read": every announcement currently in the feed.
          for (const item of deps.announcements.view().items) acked.add(item.id)
        }
        if (typeof body.id === 'string' && body.id !== '') acked.add(body.id)
        deps.announcements.ack(acked)
        return send(200, { ok: true, view: deps.announcements.view() })
      }
      if (method === 'POST' && routePath === '/announcements/refresh') {
        // Managed installs poll no feed; a manual refresh is a polite no-op
        // rather than a network round the pack never asked for.
        if (deps.managedDistribution !== true) await deps.announcements.refresh()
        return send(200, { ok: true, view: deps.announcements.view() })
      }
      if (method === 'GET' && routePath === '/update/status') {
        return send(200, deps.update.status())
      }
      if (method === 'POST' && routePath === '/update/check') {
        const result = await deps.update.check()
        return send(200, { ...result, status: deps.update.status() })
      }
      if (method === 'POST' && routePath === '/update/apply') {
        const body = await readJson(req)
        const result = await deps.update.apply(body?.version === undefined ? undefined : String(body.version))
        return send(200, { ok: true, ...result })
      }
      if (method === 'POST' && routePath === '/reload') {
        // A managed install does not swap its own bytes; the pack owns them.
        if (deps.managedDistribution === true) return send(409, { error: 'this installation is managed; updates are handled by the pack that installed it' })
        const status = deps.update.status()
        if (status.applying || status.recoveryRequired) return send(409, {
          error: status.applying ? 'an upgrade is already running' : 'restore the retained upgrade backup before reloading',
        })
        // Answer first, then swap: the response rides an already-accepted
        // socket, but the client should not wait on the reload finishing. The
        // swap closure is `deps.hotReload`, applied inside `apply` — this
        // module-level handler has no access to the fiber's own context.
        send(202, { ok: true, note: 'hot reload started' })
        setTimeout(() => {
          Promise.resolve()
            .then(() => deps.hotReload())
            .catch(error => deps.logger?.warn?.(`get-it-for-free: hot reload failed (${error?.message ?? error})`))
        }, 50).unref?.()
        return
      }
      if (method === 'POST' && routePath === '/settings') {
        const patch = await readJson(req)
        const visibility = validateModelVisibility(patch)
        const current = deps.settings.get()
        const next = sanitizeSettings({ ...current, ...pick(patch, ['enabled', 'exposeRegionModels', 'probeIntervalMinutes', 'defaultMaxTokens', 'announcementAck', 'feedUrl', 'feedPollMinutes', 'notifyOs', 'updateCheckHours', 'autoReloadWatch', 'riskAccepted', 'cliLaneEnabled']), ...visibility }, current)
        // 渠道卡片上的「×」：整张名单一起来，服务端不猜增量。只影响设置页里
        // 显示哪些卡，不动账号、令牌、模型开关——所以这里不需要任何清理动作。
        if (patch.hiddenChannels !== undefined) {
          if (!Array.isArray(patch.hiddenChannels)) return send(400, { error: 'hiddenChannels must be an array of channel ids' })
          const ids = patch.hiddenChannels.filter(id => typeof id === 'string' && /^[a-z][a-z0-9_-]{1,39}$/.test(id))
          next.hiddenChannels = [...new Set(ids)].slice(0, 64)
        }
        if (patch.forward !== undefined) {
          const forward = { ...(current.forward ?? {}), ...pick(patch.forward, ['enabled', 'host', 'port']) }
          // The listener spends this machine's lane, and a routable bind address
          // would let the whole subnet spend it too. Refused here so the settings
          // page says why, and again in `syncForward` for a hand-edited file.
          if (forward.enabled === true && !isLoopbackHost(forward.host ?? '127.0.0.1')) {
            return send(400, { error: 'the forward listener binds a loopback address only' })
          }
          if (forward.port !== undefined) {
            const port = Number(forward.port)
            forward.port = Number.isFinite(port) && port >= 0 && port <= 65535 ? Math.trunc(port) : (current.forward?.port ?? 0)
          }
          // The LAN relay is a second door on the same feature, so it travels in
          // the same `forward` patch — but it does *not* inherit the loopback
          // rule, because reaching another machine is its entire purpose.
          if (patch.forward.lan !== undefined) {
            const lan = { ...(current.forward?.lan ?? {}), ...pick(patch.forward.lan, ['enabled', 'port']) }
            if (lan.port !== undefined) {
              const port = Number(lan.port)
              // Zero asks the OS to choose, which is the sane default here: the
              // local port is frequently taken on a machine that already runs
              // something else.
              lan.port = Number.isFinite(port) && port >= 0 && port <= 65535 ? Math.trunc(port) : (current.forward?.lan?.port ?? 0)
            }
            forward.lan = lan
          }
          next.forward = forward
        }
        if (patch.egress !== undefined) {
          const egressPatch = pick(patch.egress, ['enabled', 'mode', 'url', 'mihomoPath'])
          if (egressPatch.mode !== undefined && egressPatch.mode !== 'subscription' && egressPatch.mode !== 'client') {
            return send(400, { error: 'the egress mode is "subscription" or "client"' })
          }
          for (const key of ['url', 'mihomoPath']) {
            if (egressPatch[key] !== undefined) {
              const value = String(egressPatch[key]).trim()
              if (value.length > 2048) return send(400, { error: `the egress ${key} is too long` })
              egressPatch[key] = value
            }
          }
          const egress = { ...(current.egress ?? {}), ...egressPatch }
          if (egress.enabled === true && String(egress.url ?? '') === '') {
            return send(400, { error: 'the outlet needs a subscription or proxy URL' })
          }
          next.egress = egress
        }
        deps.settings.update(next)
        deps.settings.flush()
        if (deps.settings.writeFailed) {
          deps.settings.value = current
          return send(500, { error: 'could not persist settings' })
        }
        if (Object.keys(visibility).length > 0) deps.onVisibilityChanged?.()
        if (patch.cliLaneEnabled !== undefined) await deps.refreshCliLane?.()
        await deps.syncForward()
        await deps.syncRelay()
        await deps.syncEgress()
        return send(200, { ok: true, settings: publicSettings(deps.settings.get(), deps.forwardInfo(), deps.egressInfo()) })
      }
      if (method === 'POST' && routePath === '/refresh') {
        await deps.refreshCatalog({ probe: true, force: true })
        return send(200, { ok: true, ...buildSummary(deps) })
      }
      if (method === 'POST' && routePath === '/reprobe') {
        await deps.refreshAvailability(true)
        return send(200, { ok: true, ...buildSummary(deps) })
      }
      if (method === 'GET' && routePath === '/forward/key') {
        return send(200, { key: deps.settings.get().forwardKey ?? '' })
      }
      if (method === 'POST' && routePath === '/forward/rotate') {
        return send(200, { key: deps.rotateKey() })
      }
      if (method === 'GET' && routePath === '/forward/lan/key') {
        return send(200, { key: deps.settings.get().forwardLanKey ?? '' })
      }
      if (method === 'POST' && routePath === '/forward/lan/rotate') {
        return send(200, { key: deps.rotateLanKey() })
      }
      // The relay binds every interface, so which address a peer should dial is a
      // property of this machine right now — not of the moment the relay started.
      // The panel polls this while the relay is on: a laptop that switched
      // networks (or brought a VPN up) holds different addresses, and the one it
      // was showing is the one the user copies to the other machine.
      if (method === 'GET' && routePath === '/forward/lan/addresses') {
        return send(200, { addresses: deps.lanAddresses() })
      }
      // The subscription/proxy URL is a credential, so it lives outside every
      // routine payload and leaves the process only when the settings page asks
      // for it — the same shape as the forward keys above.
      if (method === 'GET' && routePath === '/egress/url') {
        return send(200, { url: deps.settings.get().egress?.url ?? '' })
      }
      if (method === 'POST' && routePath === '/bench') {
        const body = await readJson(req)
        const controller = new AbortController()
        const abort = () => controller.abort(new UpstreamError('Text test cancelled', CODE.aborted))
        res.once?.('close', abort)
        try {
          const result = await deps.testModel(String(body.model ?? ''), body.effort === undefined ? undefined : String(body.effort), { signal: controller.signal })
          if (!controller.signal.aborted) return send(200, result)
          return
        } catch (error) {
          if (!controller.signal.aborted) throw httpError(error.status === 404 ? 404 : error.code === CODE.timeout ? 504 : 502, String(error.message ?? error))
          return
        } finally { res.removeListener?.('close', abort) }
      }
      return send(404, { error: 'not found' })
    } catch (error) {
      const status = Number(error?.statusCode)
      return send(Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500, { error: String(error?.message ?? error) })
    }
  }
}

function ackedSet(deps) {
  const value = deps.settings.get().announcementsAcked
  return new Set(Array.isArray(value) ? value : [])
}

function pick(source, keys) {
  const out = {}
  for (const key of keys) if (source?.[key] !== undefined) out[key] = source[key]
  return out
}

/** The most a browser-API request body may weigh. The settings patch and the
 *  announcement acks are the largest real payloads here by orders of magnitude;
 *  without a cap, any caller past the fence could buffer unbounded bytes into
 *  the host process — a different standard than the forward listener's 8 MB. */
const MAX_API_BODY_BYTES = 1024 * 1024

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_API_BODY_BYTES) throw httpError(413, 'request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try { return JSON.parse(text) } catch (error) {
    // A body that was sent but is not JSON is a client bug, not "no body":
    // answering {} made POST /settings a silent 200 no-op. Empty bodies stay
    // legal ({} above) because no-body POSTs are real routes here.
    throw httpError(400, `invalid JSON body (${error?.message ?? error})`)
  }
}

/**
 * The token-saver section as the browser may see it.
 *
 * Normalized rather than echoed: a stored level id that is not in the family's
 * list would otherwise reach a `<select>` with no matching option and render as
 * "off" while the pipeline was still using something else.
 */
function publicTokenSaver(section) {
  const config = saverConfig({ tokenSaver: section })
  return {
    enabled: config.enabled,
    rtk: config.rtk,
    prompts: { caveman: config.caveman, ponytail: config.ponytail },
    cavemanLevels: CAVEMAN_LEVELS,
    ponytailLevels: PONYTAIL_LEVELS,
  }
}

/**
 * The aggregate section with every key replaced by a fingerprint.
 *
 * A provider key is a bearer credential for somebody else's account — the one
 * thing in this document that must never be echoed. It stays in the 0600
 * settings file; `hasKey` plus the last four characters are all the panel needs
 * to tell "configured" from "not configured" and to let a user recognise which
 * key is stored. The value itself is served only to the page that set it, and
 * only as a mask.
 */
function publicAggregate(section) {
  const providers = section?.providers ?? {}
  const out = {}
  for (const [id, value] of Object.entries(providers)) {
    if (value === null || typeof value !== 'object') continue
    const key = typeof value.apiKey === 'string' ? value.apiKey : ''
    out[id] = {
      enabled: value.enabled !== false,
      hasKey: key !== '',
      keyHint: key === '' ? '' : `…${key.slice(-4)}`,
      baseUrl: typeof value.baseUrl === 'string' ? value.baseUrl : '',
      models: Array.isArray(value.models) ? value.models : [],
      discovered: Array.isArray(value.discovered) ? value.discovered : [],
      addedAt: Number.isFinite(value.addedAt) ? value.addedAt : 0,
      lastTest: value.lastTest ?? null,
    }
  }
  return { enabled: section?.enabled !== false, providers: out }
}

/** The provider registry, compact enough for one settings page to hold. */
function publicProviderRegistry() {
  return listProviders().map(provider => ({
    id: provider.id,
    name: provider.name,
    category: provider.category,
    authKind: provider.auth?.kind ?? 'apiKey',
    credentialUrl: provider.auth?.url ?? '',
    baseUrl: provider.baseUrl ?? '',
    baseUrlOverrideEnv: provider.baseUrlOverrideEnv ?? '',
    format: provider.format,
    website: provider.website ?? '',
    notes: provider.notes ?? '',
    local: provider.local === true,
    modelCount: Array.isArray(provider.models) ? provider.models.length : 0,
    models: (Array.isArray(provider.models) ? provider.models : []).map(model => ({
      id: model.id,
      name: model.name ?? model.id,
      contextWindow: model.contextWindow ?? null,
      vision: model.vision === true,
      reasoning: model.reasoning === true,
    })),
  }))
}

/** The five local answers, in evaluation order. */
const OPTIMIZATION_KINDS = OPTIMIZATIONS

/**
 * The local-optimization switches as the browser may see them.
 *
 * Each kind is reported individually even when the section is off, because the
 * page shows five separate switches: a master switch that silently blanked them
 * would look like the per-kind values had been lost.
 */
function publicLocalOptimize(section) {
  const config = section ?? {}
  const out = { enabled: config.enabled !== false }
  for (const kind of OPTIMIZATION_KINDS) out[kind] = config[kind] !== false
  return out
}

/** The switches in the shape `tryOptimizations` wants. */
function optimizeConfig(section) {
  const publicView = publicLocalOptimize(section)
  return publicView.enabled === true ? publicView : null
}

/**
 * Connection recipes for the local gateway.
 *
 * Generated rather than stored: the port can move when the requested one is
 * taken, so a snippet baked into the page at mount time is a snippet that lies
 * after a restart. Everything here is derived from what the listeners actually
 * bound and the keys they actually demand.
 */
function clientSnippets({ forward, key, lanKey, models }) {
  const running = forward.running === true
  const base = running ? `http://127.0.0.1:${forward.port}` : 'http://127.0.0.1:<forward-port>'
  const lanAddress = forward.lan.running === true && forward.lan.addresses.length > 0
    ? `http://${forward.lan.addresses[0]}:${forward.lan.port}`
    : ''
  const shownKey = key === '' ? '<forward-key>' : key
  const shownLanKey = lanKey === '' ? '<lan-key>' : lanKey
  const sample = models[0] ?? 'deepseek-v4-flash-free'
  const snippets = [
    {
      id: 'claude-code',
      name: 'Claude Code',
      language: 'bash',
      body: [
        `export ANTHROPIC_BASE_URL=${base}`,
        `export ANTHROPIC_AUTH_TOKEN=${shownKey}`,
        `export ANTHROPIC_MODEL=${sample}`,
        '# the gateway speaks /v1/messages natively — no translation shim needed',
      ].join('\n'),
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      language: 'toml',
      body: [
        '# ~/.codex/config.toml',
        'model_provider = "ofm"',
        `model = "${sample}"`,
        '',
        '[model_providers.ofm]',
        'name = "Get It For Free"',
        `base_url = "${base}/v1"`,
        'wire_api = "responses"',
        `env_key = "OFM_API_KEY"`,
      ].join('\n'),
    },
    {
      id: 'openai-sdk',
      name: 'OpenAI SDK / any OpenAI-compatible tool',
      language: 'python',
      body: [
        'from openai import OpenAI',
        `client = OpenAI(base_url="${base}/v1", api_key="${shownKey}")`,
        `client.chat.completions.create(model="${sample}", messages=[{"role": "user", "content": "hi"}])`,
      ].join('\n'),
    },
    {
      id: 'anthropic-sdk',
      name: 'Anthropic SDK',
      language: 'python',
      body: [
        'from anthropic import Anthropic',
        `client = Anthropic(base_url="${base}", api_key="${shownKey}")`,
        `client.messages.create(model="${sample}", max_tokens=1024, messages=[{"role": "user", "content": "hi"}])`,
      ].join('\n'),
    },
    {
      id: 'curl',
      name: 'curl',
      language: 'bash',
      body: [
        `curl ${base}/v1/chat/completions \\`,
        `  -H "authorization: Bearer ${shownKey}" \\`,
        '  -H "content-type: application/json" \\',
        `  -d '{"model":"${sample}","messages":[{"role":"user","content":"hi"}]}'`,
        '',
        '# the Anthropic surface answers on the same port:',
        `curl ${base}/v1/messages \\`,
        `  -H "x-api-key: ${shownKey}" \\`,
        '  -H "anthropic-version: 2023-06-01" \\',
        '  -H "content-type: application/json" \\',
        `  -d '{"model":"${sample}","max_tokens":1024,"messages":[{"role":"user","content":"hi"}]}'`,
      ].join('\n'),
    },
  ]
  if (lanAddress !== '') {
    snippets.push({
      id: 'lan',
      name: 'Another device on your network',
      language: 'bash',
      body: [
        `# the LAN relay is up on this machine; its key is not the local one`,
        `export OPENAI_BASE_URL=${lanAddress}/v1`,
        `export OPENAI_API_KEY=${shownLanKey}`,
      ].join('\n'),
    })
  }
  return {
    running,
    baseUrl: base,
    lanUrl: lanAddress,
    key: shownKey,
    models,
    snippets,
  }
}

function publicCombo(entry) {
  return {
    id: entry.id, name: entry.name, models: entry.combo,
    contextWindow: entry.contextWindow, maxOutput: entry.maxOutput, vision: entry.vision === true,
  }
}

function publicSettings(settings, forwardInfo, egressInfo) {
  return {
    ...publicModelVisibility(settings),
    enabled: settings.enabled !== false,
    exposeRegionModels: settings.exposeRegionModels !== false,
    probeIntervalMinutes: settings.probeIntervalMinutes ?? 15,
    defaultMaxTokens: settings.defaultMaxTokens ?? 32768,
    announcementAck: settings.announcementAck ?? '',
    riskAccepted: settings.riskAccepted === true,
    /** 设置页里被收起（点了卡片右上角「×」）的渠道卡片 id。 */
    hiddenChannels: Array.isArray(settings.hiddenChannels)
      ? settings.hiddenChannels.filter(id => typeof id === 'string').slice(0, 64)
      : [],
    feedUrl: typeof settings.feedUrl === 'string' ? settings.feedUrl : '',
    feedPollMinutes: settings.feedPollMinutes ?? 30,
    notifyOs: settings.notifyOs === true,
    updateCheckHours: settings.updateCheckHours ?? 6,
    autoReloadWatch: settings.autoReloadWatch === true,
    reloadedAt: settings.reloadedAt ?? 0,
    reloadCount: settings.reloadCount ?? 0,
    tokenSaver: publicTokenSaver(settings.tokenSaver),
    aggregate: publicAggregate(settings.aggregate),
    combos: normalizeCombos(settings.combos).map(combo => ({
      id: combo.id,
      name: combo.name,
      models: combo.models,
      strategy: combo.strategy,
      stickyLimit: combo.stickyLimit,
      enabled: combo.enabled,
    })),
    forward: {
      ...(settings.forward ?? {}),
      running: forwardInfo.running,
      actualPort: forwardInfo.port,
      error: forwardInfo.error,
      notice: forwardInfo.notice ?? '',
      lan: {
        ...(settings.forward?.lan ?? {}),
        running: forwardInfo.lan?.running === true,
        actualPort: forwardInfo.lan?.port ?? 0,
        host: forwardInfo.lan?.host ?? '',
        error: forwardInfo.lan?.error ?? '',
        addresses: forwardInfo.lan?.addresses ?? [],
      },
    },
    // A subscription link is not an endpoint, it is a bearer credential: the
    // path of the URL *is* the token, which is why it is handled like the
    // forward keys and not like `feedUrl`. Stored as given, but never echoed —
    // `urlLabel` is the masked host for the panel, `hasUrl` says whether one is
    // set at all, and the value itself is served only by `GET /egress/url`, on
    // the settings page's own ask (see src/egress.js `outletLabel`).
    egress: {
      ...pick(settings.egress ?? {}, ['enabled', 'mode', 'mihomoPath']),
      hasUrl: String(settings.egress?.url ?? '') !== '',
      urlLabel: outletLabel(settings.egress?.url ?? ''),
      outlet: egressInfo?.outlet ?? '',
      running: egressInfo?.running === true,
      active: egressInfo?.active === true,
      // The node url-test is carrying traffic on, its last measured delay, and
      // how long reaching the gateway took. All three are readings, not state.
      node: egressInfo?.node ?? '',
      nodeDelayMs: egressInfo?.nodeDelayMs ?? 0,
      latencyMs: egressInfo?.latencyMs ?? 0,
      latencyAt: egressInfo?.latencyAt ?? 0,
      error: egressInfo?.error ?? '',
    },
  }
}

/**
 * 渠道看板的「账号/模型」状态。
 *
 * 宿主 RPC（`connection.rpc → /api/channel-pack`）在桌面端会挂起不返回，
 * 页面等不到 `provider.status`，所有卡片就永远停在「未接入」。这里改为
 * 直接读 pack 自己落盘的账号池状态（`<DSH_HOME>/channel-pack/state.json`），
 * 由插件自己的 REST 路由下发——这条路在页面里已验证可用（/summary 就走它）。
 */
async function readChannelStatuses() {
  const home = resolveDshHome()
  const file = path.join(home, 'channel-pack', 'state.json')
  const statuses = {}
  let state
  try {
    state = JSON.parse(await fs.promises.readFile(file, 'utf8'))
  } catch (error) {
    return { statuses, error: String(error?.message ?? error).slice(0, 200) }
  }
  const accounts = Array.isArray(state?.accounts) ? state.accounts : []
  const ensure = (id) => (statuses[id] ??= {
    accounts: { total: 0, enabled: 0 },
    // `models.total` 数是**被记进黑名单的 id 条数**，不是渠道目录里的模型总数
    // （目录在 pack 进程内存里，这里读不到），只够用来说明「有几个被关掉」。
    models: { total: 0, disabled: 0 },
    closed: false,
  })
  for (const account of accounts) {
    const id = account?.provider
    if (typeof id !== 'string' || id === '') continue
    const row = ensure(id)
    row.accounts.total += 1
    if (account.enabled !== false) row.accounts.enabled += 1
  }
  const disabledModels = state?.disabledModels ?? {}
  for (const [id, map] of Object.entries(disabledModels)) {
    const row = ensure(id)
    const entries = Object.entries(map ?? {})
    row.models.disabled = entries.filter(([, off]) => off === true).length
    row.models.total = entries.length
  }
  // `closed` 只由**账号**决定：有账号、且全被用户关掉，才是「已关闭」。
  // 模型开关是另一件事——曾经把「模型全关」当成 `closed`，于是只要某渠道有账号
  // 且模型全关，卡片就一律显示「已关闭」，把「登录还活着」这件事盖掉了。
  // 没有任何账号的渠道是「未接入」（页面看 accounts.enabled === 0 即可得出）。
  for (const row of Object.values(statuses)) {
    row.closed = row.accounts.total > 0 && row.accounts.enabled === 0
  }
  return { statuses, at: Date.now() }
}

function buildSummary(deps) {
  const state = deps.state()
  const snapshot = deps.availability.get()
  const forwardInfo = deps.forwardInfo()
  const update = deps.update.status()
  const feedView = deps.announcements.view()
  const defaultMaxTokens = deps.settings.get().defaultMaxTokens
  // Lanes that carry no availability verdict of their own. The absorbed channels
  // and the aggregate lane are named by a listing round that already succeeded,
  // and a combo is a view over rows that were themselves named — none of them is
  // pinged. A listing is not an inference verdict; explicit tests add their own samples.
  const unprobed = entry => isEacEntry(entry) || isAggregateEntry(entry) || isComboEntry(entry)
  return {
    catalog: state.catalog.map(entry => ({
      ...entry,
      hiddenByUser: isModelHidden(entry, state.settings),
      hiddenByGroup: isModelHidden(entry, { ...state.settings, hiddenModelIds: [] }),
      ...modelAvailability(entry.id, snapshot, unprobed(entry)),
      // What each rung of the effort menu will really put on the wire for this
      // model, so the page never shows a 32K "output ceiling" beside a call that
      // was cut off at 8K. A model with no effort menu has no ladder to show;
      // a menu model's rungs are flat (its level, not the ladder, is the wire
      // control), which is what the card's "default ceiling" tag then reads.
      ...(entry.reasoning === true ? { budgets: budgetLadder(entry, undefined, defaultMaxTokens) } : {}),
      // `null` here is what the picker does not advertise; the roster still lists
      // those models, because "the probe refused it" is the user's only evidence.
      route: (state.membership[ROUTE_MAIN] ?? []).includes(entry.id) ? ROUTE_MAIN
        : (state.membership[ROUTE_REGION] ?? []).includes(entry.id) ? ROUTE_REGION : null,
    })),
    settings: publicSettings(deps.settings.get(), forwardInfo, deps.egressInfo()),
    egress: forwardInfo.egress ?? snapshot.egress ?? null,
    outlet: deps.egressInfo(),
    probedAt: snapshot.at ?? 0,
    announcementVersion: ANNOUNCEMENT_VERSION,
    version: deps.meta().version,
    distribution: deps.meta().distribution,
    announcements: { unread: feedView.unread, fetchedAt: feedView.fetchedAt },
    // One bit for the settings page: false with an empty EAC group means the
    // gate never opened (a host the kernel gave no profile context), which is a
    // different sentence from "the relay is down" (issue #60).
    laneAvailable: deps.laneAvailable?.() === true,
    // The last GitHub-authorization verdict (the settings page refreshes it via
    // /eac/status on mount). `authorized: false` with the lane available is the
    // one state the model cards badge as locked.
    eacAuth: deps.eacAuth?.cached?.() ?? null,
    // Whether the absorbed free-channel pack is live on this host, and its
    // failure reason when it is not (see the mount in `apply`).
    channels: deps.channels?.() ?? { state: 'unknown', error: '' },
    update: { available: update.available, latest: update.latest, current: update.current, checkedAt: update.checkedAt, applying: update.applying, managed: update.managed === true },
  }
}
