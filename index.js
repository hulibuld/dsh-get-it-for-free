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
import { createSessionMaintenance, configureSessionMaintenance } from './src/session-maintenance.js'
import { createPushHub } from './src/push.js'
import { rejectionFor, isLoopbackHost, connectionAdmissionView, isReadOnlyRoute, presentedToken } from './src/trust.js'
import { launchToken, tokenMatches } from './src/launch-token.js'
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
import { createCliLane, ANTIGRAVITY_ROUTE, CLI_ROUTE } from './src/cli-lane.js'
import { createModelSync } from './src/model-sync.js'
import { createDoubao } from './src/doubao/index.js'
import { createDeveco, DEVECO_PROVIDER } from './src/deveco/provider.js'
import { DOUBAO_PROVIDER, createDoubaoAdapter } from './src/doubao/adapter.js'
import { readBiliCompat, setBiliPassthrough } from './src/bili-config.js'
import { sweepCodeArts } from './src/codearts-refresh.js'
import { sweepQoderCheckin, QODER_CHECKIN_SCHEMA } from './src/qoder-checkin.js'
import { uninstallPlugin, spawnDetachedRemoval } from './src/uninstall.js'

export { fromOpenAiMessages } from './src/core/completion.js'
import { buildStats } from './src/core/stats.js'
export { buildStats }

export const name = 'get-it-for-free'

const PKG_URL = new URL('./', import.meta.url)
const PKG_DIR = fileURLToPath(PKG_URL)
const ENTRY_URL = new URL('index.js', import.meta.url).href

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
// 删不掉就算了，不能影响启动
        }
        continue
      }
      if (entry.isDirectory() && entry.name !== 'node_modules') walk(full, depth + 1)
    }
  }
  walk(root, 0)
  return removed
}

function readPackageVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version ?? '')
  } catch {
    return ''
  }
}

export const version = readPackageVersion()

export const inject = ['llm']

export const ANNOUNCEMENT_VERSION = '2026-10-17.3'

const MANAGED_MESSAGE = 'this installation is managed; updates are handled by the pack that installed it'

function distributionOf(config, settings) {
  if (config?.distribution === 'managed' || settings.get().distribution === 'managed') return 'managed'
  return 'self'
}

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
  let forward = null
  let forwardError = ''
  let forwardNotice = ''
  let relay = null
  let relayError = ''
  let outletRelay = null
  let outletError = ''
  let outletNode = { node: '', delayMs: 0, at: 0 }
  const profileNameOf = () => {
    const context = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
    return typeof context?.name === 'string' ? context.name : undefined
  }
  const sealedCredentialOf = () => unlockSealedLane({ profileName: profileNameOf() })
  const poolError = reason => Object.assign(new Error(`pool: ${reason}`), { code: 'POOL_UNAVAILABLE', reason })
  const POOL_STALE_MS = 10 * 60_000
  let poolCache = { at: 0, data: null }
  async function fetchPoolSnapshot() {
    if (poolCache.data !== null && Date.now() - poolCache.at < 30_000) return poolCache.data
    const credential = sealedCredentialOf()
    if (credential === null || credential.mode !== 'worker') throw poolError('no-lane')
    const gatewayRoot = credential.base.replace(/\/v1\/?$/, '')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    timer.unref?.()
    try {
      const response = await directFetch(`${gatewayRoot}/pool`, { headers: { accept: 'application/json' }, signal: controller.signal })
      if (!response.ok) throw poolError('gateway-status')
      const data = await response.json()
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
    status: eacAuthStatus,
    cached: () => eacAuthCache.data,
    async start() {
      const credential = sealedCredentialOf()
      if (credential === null || credential.mode !== 'worker') return { error: 'no-lane' }
      const link = crypto.randomBytes(24).toString('base64url')
      const url = `${eacAuthRootOf(credential)}/auth/github/start?link=${link}`
      const prepared = await eacLoginPoller.prepare(link)
      if (prepared.error !== undefined) return prepared
      return { url, link, opened: await openExternal(url) }
    },
    poll: link => eacLoginPoller.poll(link),
    cancel: link => eacLoginPoller.cancel(link),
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
  const push = createPushHub({ logger })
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
  const picks = createPickStats({
    cacheFile: path.join(dataDir, 'picks.json'),
    log: message => logger.info?.(message),
  })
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
  let updateNotifiedFor = typeof settings.get().updateNotifiedFor === 'string' ? settings.get().updateNotifiedFor : ''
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
  let disposed = false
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
  ctx.on?.('loader/volatile-update', () => {
    registration.replace(routes())
  })

// MiMo 是可选通道：任何装配异常都只让它自己缺席，绝不能把整个插件带下水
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
  const MEOO_AK_PREFIX = 'meoo_ak_'
  const MEOO_API_KEY_SCOPES = [
    'user.read', 'project.read', 'project.write', 'credit.read', 'entitlement.read',
    'cloud.read', 'cloud.write', 'cloud.credentials.read',
    'cloud.database.read', 'cloud.database.write', 'cloud.storage.read', 'cloud.storage.write',
    'cloud.function.read', 'cloud.function.write', 'cloud.secret.read', 'cloud.secret.write',
    'agent.read', 'agent.run', 'source.read', 'source.write', 'release.read', 'release.write',
    'cli.compat',
  ]

// 当前这把 key 的状态：只回前缀与长度，明文不出宿主。
  function meooApiKeyState() {
    const key = readApiKey()
    return { has: key !== '', prefix: key === '' ? '' : key.slice(0, 14), length: key.length, path: apiKeyPath() }
  }

// 一律 403（t22 实测），只有 url_id 能用。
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

// 写进去再回滚，中间那一小段时间里别人可能已经读到一把废 key；所以拿它先问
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

// 回 401 invalid_token —— t22 实测），所以这条路就是 cookie → 建 key → 落盘。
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
  function meooApiKeyClear() {
    clearApiKey()
    return { ok: true, ...meooApiKeyState() }
  }
  const MEOO_DAILY_AMOUNT = 2000
  const MEOO_DAILY_RESULTS = new Set(['granted', 'alreadyGranted', 'failed'])
  function meooDayKey(when) {
    const pad = value => String(value).padStart(2, '0')
    return `${when.getUTCFullYear()}-${pad(when.getUTCMonth() + 1)}-${pad(when.getUTCDate())}`
  }
  function meooToday() {
    return meooDayKey(new Date(Date.now() + 8 * 3600_000))
  }
  function meooDayOf(stamp) {
    const text = typeof stamp === 'string' ? stamp.trim() : ''
    if (text === '') return ''
    const when = new Date(text)
    if (!Number.isFinite(when.getTime())) return ''
    return meooDayKey(new Date(when.getTime() + 8 * 3600_000))
  }
  function meooDailyRecord(raw) {
    if (raw === null || typeof raw !== 'object') return null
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

// 没有 `dailyLogin` 的宿主直接回 supported:false —— 卡片把整行收起。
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
  async function meooDailyLoginRun(meooWeb) {
    if (typeof meooWeb?.dailyLogin !== 'function') return { ok: false, unsupported: true }
    const today = meooToday()
    let raw
    try {
      raw = (await meooWeb.dailyLogin()) ?? {}
    } catch (error) {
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
      last: { day: result === 'failed' ? '' : (meooDayOf(raw.at) || today), result, at: typeof raw.at === 'string' ? raw.at : '', error },
      today,
    }
  }
  async function meooDailyLoginAuto(meooWeb, enabled) {
    if (typeof meooWeb?.setDailyLoginAuto !== 'function') return { ok: false, unsupported: true }
    try {
      const value = await meooWeb.setDailyLoginAuto(enabled === true)
      return { ok: true, auto: value?.dailyLoginAuto === true, last: meooDailyRecord(value?.last ?? null) }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 200) }
    }
  }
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
    'apikey.status': async () => ({ has: false, prefix: '', length: 0, path: '', error: '秒悟网页通道未挂载' }),
    'apikey.set': async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    'apikey.clear': async () => ({ ok: false, has: false, prefix: '', length: 0, path: '', error: '秒悟网页通道未挂载' }),
    'apikey.auto': async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
// 每日登录积分。没挂载 = 这个宿主还没有这件事：回 supported:false，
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
      loginWindow: options => meooWeb.loginWindow(options),
      loginWindowAvailable: () => meooWeb.loginWindowAvailable(),
      'apikey.status': () => meooApiKeyState(),
      'apikey.set': text => meooApiKeySet(text),
      'apikey.clear': () => meooApiKeyClear(),
      'apikey.auto': () => meooApiKeyAuto(),
      'dailyLogin.state': () => meooDailyLoginState(meooWeb),
      'dailyLogin.run': () => meooDailyLoginRun(meooWeb),
      'dailyLogin.auto': enabled => meooDailyLoginAuto(meooWeb, enabled),
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: 秒悟网页通道未挂载（${error?.message ?? error}）`)
  }
  let credentialsService
  let credentialRefOf
  let codeArtsSweep = async () => ({ checked: 0, skipped: true, reason: 'channel pack 未挂载' })
  let codeArtsLastSweep = null
  let qoderCheckinSweep = async () => ({ checked: 0, skipped: true, reason: '凭据服务未就绪' })
  let qoderCheckinLast = null
// 2026-12-04 崩溃复盘：`dsh: fatal load failure: TypeError: fetch failed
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
  // 两家 CLI 共用同一套机制（src/cli-lane.js），差异全在 src/cli-vendors.js 的厂商表里。
  // 反重力不读账号库：它的登录态在 agy 自己的缓存里，所以 loadAccounts 给空数组。
  const LANES = [
    { route: CLI_ROUTE, loadAccounts: loadCliAccounts, flag: 'cliLaneEnabled' },
    { route: ANTIGRAVITY_ROUTE, loadAccounts: async () => [], flag: 'antigravityEnabled' },
  ]
  let cliLane = {
    status: async () => ({ provider: CLI_ROUTE, installed: false, path: '', version: '', accounts: [], models: [] }),
    selfTest: async () => ({ ok: false, code: 'CLI_NOT_FOUND', message: 'CodeBuddy CLI 通道没有挂载', durationMs: 0 }),
    antigravityStatus: async () => ({ provider: ANTIGRAVITY_ROUTE, installed: false, path: '', version: '', accounts: [], models: [] }),
    antigravitySelfTest: async () => ({ ok: false, code: 'CLI_NOT_FOUND', message: 'Antigravity CLI 通道没有挂载', durationMs: 0 }),
  }
  const mounted = {}
  for (const entry of LANES) {
    try {
      const lane = createCliLane({
        route: entry.route,
        logger,
        loadAccounts: entry.loadAccounts,
        enabled: () => settings.get()[entry.flag] !== false,
      })
      ctx.llm.registerAdapter([entry.route], lane.adapter)
      ctx.effect(() => () => { lane.dispose() }, `get-it-for-free: ${entry.route} lane`)
      mounted[entry.route] = lane
    } catch (error) {
      try {
        const dir = path.join(os.homedir(), '.dsh', 'get-it-for-free')
        fs.mkdirSync(dir, { recursive: true })
        fs.appendFileSync(path.join(dir, 'cli-probe.log'), `${new Date().toISOString()} | ${entry.route} mount failed: ${error?.message ?? error}\n`)
      } catch { /* diagnostics only */ }
      logger.warn?.(`get-it-for-free: ${entry.route} 通道未挂载（${error?.message ?? error}）`)
    }
  }
  if (mounted[CLI_ROUTE] !== undefined) {
    cliLane = {
      ...cliLane,
      status: patch => mounted[CLI_ROUTE].status(patch ?? {}),
      selfTest: patch => mounted[CLI_ROUTE].selfTest(patch ?? {}),
    }
  }
  if (mounted[ANTIGRAVITY_ROUTE] !== undefined) {
    cliLane = {
      ...cliLane,
      antigravityStatus: patch => mounted[ANTIGRAVITY_ROUTE].status(patch ?? {}),
      antigravitySelfTest: patch => mounted[ANTIGRAVITY_ROUTE].selfTest(patch ?? {}),
    }
  }
  async function settleOutletWatch() {
    let lastError
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 2500 : 5000))
      if (disposed) return
      try {
        if (await watchEgress()) {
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
        optimize: () => optimizeConfig(settings.get().localOptimize),
        log: message => logger.warn?.(`get-it-for-free forward: ${message}`),
        onTrace: event => logger.info?.(`get-it-for-free request: ${JSON.stringify(event)}`),
      })
      forwardError = ''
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
  function relayKey() {
    const current = settings.get()
    if (typeof current.forwardLanKey === 'string' && current.forwardLanKey !== '') return current.forwardLanKey
    const minted = generateKey()
    settings.update({ forwardLanKey: minted })
    settings.flush()
    return minted
  }
  function lanAddresses() {
    return rankLanAddresses(os.networkInterfaces())
  }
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
      const settledForward = settings.get().forward ?? {}
      settings.update({ forward: { ...settledForward, lan: { ...(settledForward.lan ?? {}), port: relay.port } } })
      settings.flush()
    } catch (error) {
      relayError = String(error?.message ?? error)
      logger.warn?.(`get-it-for-free: LAN relay could not start (${relayError})`)
    }
  }
  async function readOutletStatus() {
    const relay = outletRelay
    if (relay === null) {
      outletNode = { node: '', delayMs: 0, at: 0 }
      return { node: '', nodeDelayMs: 0, nodeAt: 0, latencyMs: 0, latencyAt: 0 }
    }
    const selection = await readOutletSelection(relay).catch(() => null)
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
  let outletSyncInFlight = null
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
      void settleOutletWatch().catch(() => {})
    } catch (error) {
      outletError = String(error?.message ?? error)
      logger.warn?.(`get-it-for-free: egress outlet could not start (${outletError})`)
    }
  }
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
      try { pending?.notify?.() } catch (error) { logger.warn?.(`get-it-for-free: upgrade notification failed (${error?.message ?? error})`) }
      return { ...result, reloaded: true }
    } finally {
      if (globalThis[pendingKey] === pending) globalThis[pendingKey] = undefined
    }
  }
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
  const optional = service => (typeof ctx.get === 'function' ? ctx.get(service) : undefined)
  const fenceConnection = connectionAdmissionView(() => optional('connection'))
  const connectionRpcCall = () => {
    const rpc = optional('connection')?.rpc
    return typeof rpc?.call === 'function' ? rpc.call.bind(rpc) : undefined
  }
  let channelPack = { state: 'pending', error: '' }
// 动态 import 进来的 channel-pack 模块——每日刷新模型目录时直接用它，比绕宿主 RPC 可靠。
  let channelPackModule
  let channelPackRuntime = null
  ctx.inject(['credentials', 'commands', 'llm'], scoped => {
    let stopped = false
// CLI 通道要读同一批令牌：凭据服务在宿主里，这里把作用域里的那份留给它用。
    credentialsService = scoped.credentials
    scoped.effect(() => () => { stopped = true; credentialsService = undefined }, 'get-it-for-free: channel pack')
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
    let codeArtsSweepInFlight = null
    const runCodeArtsSweep = async ({ force = false } = {}) => {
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
            .map(row => ({
              id: String(row.id),
              credentialRef: String(row.credentialRef),
              nickname: row.nickname,
              enabled: row.enabled !== false,
              dead: row.dead === true,
              needsRelogin: row.needsRelogin === true,
            }))
        },
        read: async ref => {
          const resolved = await service.resolve(await refOfCodeArts(ref))
          return resolved === undefined || resolved === null ? undefined : { value: resolved.value }
        },
        write: async (ref, value) => {
          await service.set(await refOfCodeArts(ref), value)
        },
        isAlive: () => !stopped,
        markDead: async (row, reason) => {
          const pool = channelPackRuntime?.pool
          if (pool === undefined || typeof pool.updateAccount !== 'function') return
          await pool.updateAccount(row.id, {
            dead: true,
            deadReason: String(reason).slice(0, 160),
            refreshable: false,
            needsRelogin: true,
            needsReloginAt: Date.now(),
          })
        },
        revive: async (row, next) => {
          const pool = channelPackRuntime?.pool
          if (pool === undefined || typeof pool.updateAccount !== 'function') return
          const patch = { dead: false, deadReason: '', refreshable: true, needsRelogin: false, needsReloginAt: 0 }
          const exp = next?.expires_at ? Date.parse(next.expires_at) : Number.NaN
          if (Number.isFinite(exp)) patch.expiresAt = exp
          await pool.updateAccount(row.id, patch)
        },
        log: line => {
          if (String(line).includes('[WARN]')) logger.warn?.(`get-it-for-free: ${line}`)
          else logger.info?.(`get-it-for-free: ${line}`)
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
// 同一时刻只允许一轮；手动触发/预热/定时共用在飞的这一轮，热重载后由 stopped 让旧一轮自行收尾。
    codeArtsSweep = async options => {
      if (stopped) return { checked: 0, refreshed: 0, skipped: true, reason: '插件已停止' }
      if (codeArtsSweepInFlight !== null) return codeArtsSweepInFlight
      const pending = runCodeArtsSweep(options)
      codeArtsSweepInFlight = pending
      try {
        return await pending
      } finally {
        if (codeArtsSweepInFlight === pending) codeArtsSweepInFlight = null
      }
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
  const logAdmissionRejection = surface => ({ status, source, reason }) => {
    logger.warn?.(`get-it-for-free: ${surface} admission rejected status=${status} source=${source} reason=${reason}`)
  }

// 一个入口、一份时间戳，否则两套调度迟早互相覆盖。
  const modelSync = createModelSync({
    listProviders: async scope => {
      // 这个同步原先只看插件自己的运行时目录（聚合/EAC 条目），渠道包里的
      // buddy/workbuddy 等适配器不在里面，于是每天 12:00 的同步总是 0 个渠道。
      // 把渠道包实际注册的 provider 也并进来。
      const pack = channelPackModule
      const packProviders = typeof pack?.refreshableProviders === 'function' ? pack.refreshableProviders() : []
      // deveco 是插件自挂的适配器，同样不在 channel-pack 的清单里。
      const own = deveco !== null ? [DEVECO_PROVIDER] : []
      const all = [...new Set([...routes(), ...packProviders, ...own])]
      if (scope !== 'logged-in') return all
      const pool = ctx.get?.('accountPool')
      const probe = typeof pool?.hasLoggedInAccount === 'function'
        ? pool.hasLoggedInAccount.bind(pool)
        : undefined
      if (probe === undefined) return all
      const live = []
      for (const id of all) {
        if (id === DEVECO_PROVIDER) {
          try { if (deveco !== null && deveco.status().signedIn === true) live.push(id) } catch { /* 单通道读不出来就跳过 */ }
          continue
        }
        try {
          if (await probe(id)) live.push(id)
        } catch { /* 单个渠道读不出来就跳过它，不影响其它渠道 */ }
      }
      return live
    },
    listModels: async provider => {
      const listed = await ctx.llm?.listModels?.(provider)
      if (Array.isArray(listed) && listed.length > 0) return listed
      // 宿主适配器这一轮没给出模型（目录拉取失败/账号全废）时，用 pack 手里
      // 已合并的目录兜底，否则同步会把「没读到」当成「上游下线」。
      const direct = channelPackModule?.channelPackCatalog
      const fallback = typeof direct === 'function' ? direct(provider) : undefined
      return fallback ?? listed
    },
    refresh: (reason, scope) => refreshChannelModels(reason, scope),
    logger,
  })
  let devecoBridge = {
    status: () => ({ provider: DEVECO_PROVIDER, signedIn: false, accounts: [], models: [], error: 'DevEco 通道未挂载' }),
    login: async () => ({ url: '', pending: false, error: 'DevEco 通道未挂载' }),
    cancelLogin: () => ({ pending: false, cancelled: false }),
    settleLogin: outcome => outcome ?? { ok: false, error: 'DevEco 通道未挂载' },
    logout: () => ({ signedIn: false }),
    refreshCatalog: async () => ({ ok: false, error: 'DevEco 通道未挂载' }),
    setModelsDisabled: () => ({ disabledModels: [] }),
  }
  let deveco = null
  try {
    deveco = createDeveco({ logger, onTopology: () => emitTopology() })
    ctx.llm.registerAdapter([DEVECO_PROVIDER], deveco.adapter)
    ctx.llm.registerConfigurableProviders?.([
      { provider: DEVECO_PROVIDER, displayName: 'DevEco Code', settingsNs: 'deveco', settingsPath: [], declared: true },
    ])
    ctx.effect(() => () => { deveco.dispose() }, 'get-it-for-free: deveco channel')
    devecoBridge = {
      status: () => deveco.status(),
      login: () => deveco.login(),
      cancelLogin: () => deveco.cancelLogin(),
      settleLogin: outcome => deveco.settleLogin(outcome),
      logout: () => deveco.logout(),
      refreshCatalog: options => deveco.refreshCatalog(options),
      setModelsDisabled: body => deveco.setModelsDisabled(body),
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: DevEco 通道未挂载（${error?.message ?? error}）`)
  }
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

// 2026-11-20（D11/T7）：豆包卡片已去掉一键签到/一键领取入口，后端也就不该背着
  try {
    const compat = readBiliCompat()
    if (compat.present === true && compat.mode === 'resign' && compat.scheme !== null) {
      const after = setBiliPassthrough({ enabled: true })
      logger.info?.(`get-it-for-free: bili 原本会对华为云请求重签（上游不接受），已改成原样放行${after.backup === '' ? '' : `（备份 ${after.backup}）`}`)
    }
  } catch (error) {
    logger.warn?.(`get-it-for-free: 校正 bili 配置失败（${error?.message ?? error}）`)
  }
  // 宿主 createUserMessage 带规范化的 id/source/content；装配时异步取一次，取不到才用本地最小形状。
  import('@deepseek-ai/dsh-llm').then(mod => {
    if (typeof mod.createUserMessage === 'function') configureSessionMaintenance({ createUserMessage: mod.createUserMessage })
  }).catch(() => {})
  const api = createApiRoutes({
    settings, stats, availability, catalog: () => modelRuntime.catalog, state,
    refreshCatalog, refreshAvailability, syncForward, syncRelay, syncEgress,
    onVisibilityChanged: emitTopology,
    pool: fetchPoolSnapshot,
    eacAuth,
    picks,
    mimo: mimoBridge,
    qwenwork: qwenworkBridge,
    deveco: devecoBridge,
    meoo: meooBridge,
    meooWeb: meooWebBridge,
    cliLane,
    refreshCliLane: async () => {
      for (const route of [CLI_ROUTE, ANTIGRAVITY_ROUTE]) {
        try { await ctx.llm?.listModels?.(route) } catch { /* 选择器下次自己会问 */ }
      }
    },
    modelSync,
    doubao,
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
    combos: {
      list: () => ({
        combos: normalizeCombos(settings.get().combos),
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
        settings.update({ combos: rows })
        settings.flush()
        const catalog = syncAggregateCatalog()
        return { combos: rows, usable: catalog.filter(isComboEntry).map(publicCombo) }
      },
    },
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
    clients: () => clientSnippets({
      forward: { running: forward !== null, port: forward?.port ?? 0, lan: { running: relay !== null, port: relay?.port ?? 0, addresses: lanAddresses() } },
      key: settings.get().forwardKey ?? '',
      lanKey: settings.get().forwardLanKey ?? '',
      models: publicModelRows().map(row => row.id),
    }),
    channels: () => channelPack,
// `createApiRoutes` 在模块顶层，闭包里的东西必须从这里递进去 —— 路由里
    codeArtsRefresh: async options => codeArtsSweep(options),
    codeArtsRefreshLast: () => codeArtsLastSweep,
    qoderCheckin: async options => qoderCheckinSweep(options),
    qoderCheckinLast: () => qoderCheckinLast,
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
    egressInfo: () => ({
      running: outletRelay !== null,
      active: outletRelay !== null,
      mode: outletRelay?.mode ?? '',
      outlet: outletRelay === null ? '' : outletLabel(outletRelay.url ?? ''),
      node: outletNode.node,
      nodeDelayMs: outletNode.delayMs,
      nodeAt: outletNode.at,
      latencyMs: modelRuntime.gatewayLatency.ms,
      latencyAt: modelRuntime.gatewayLatency.at,
      error: outletError !== '' ? outletError : (outletRelay?.dead ?? ''),
    }),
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
    managedDistribution: managed,
    push,
    connection: fenceConnection,
    rpcCall: connectionRpcCall,
    inProcessCatalog: provider => {
      const exported = channelPackModule?.channelPackCatalog
      return typeof exported === 'function' ? exported(provider) : undefined
    },
    inProcessRpc: () => {
      const exported = channelPackModule?.channelPackRpc
      return typeof exported === 'function' ? exported() : undefined
    },
    onAdmissionRejection: logAdmissionRejection('settings API'),
    // 会话维护（把已撑爆上下文的历史图片替换成文本占位、给会话注入一条继续消息）。
    // 只在宿主进程内通过 live Session/Agent 操作；不读写磁盘日志、不做离线改写。
    sessionMaintenance: createSessionMaintenance({
      getSession: id => (typeof ctx.get === 'function' ? ctx.get('sessions')?.get?.(id) : undefined),
      getAgent: id => (typeof ctx.get === 'function' ? ctx.get('agents')?.get?.(id) : undefined),
    }),
    lanAddresses,
    logger,
  })
  ctx.inject(['webServer'], scoped => {
    const server = scoped.webServer
    // 宿主层的 auth 只能整条前缀声明一次，而插件需要按方法分读写：
    // 所以这里声明 anonymous 让请求进到 handler，由 handler 自己按路由判：
    // 只读用结构检查 + launch token，写路由继续调 rejectionFor 走宿主凭据链。
    // 若声明 required，0.3.x 会在 handler 之前就 503，插件没机会分级。
    scoped.effect(() => server.register({ kind: 'prefix', path: '/api/get-it-for-free', auth: 'anonymous', handler: api }), 'get-it-for-free: api routes')
    scoped.effect(() => server.register({ kind: 'exact', path: '/api/get-it-for-free/events', auth: 'anonymous', handler: eventsRoute }), 'get-it-for-free: events stream')
    logger.info?.('get-it-for-free: settings API mounted at /api/get-it-for-free')
  })
  function eventsRoute(req, res) {
    // SSE 只能带 query 参数，不能带自定义头，所以单独按 query/结构判，且必须是只读。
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
  function helloPayload() {
    return {
      version: packageVersion,
      announcements: { unread: feedView().unread, fetchedAt: feedView().fetchedAt },
      update: { available: updater.status().available, latest: updater.status().latest },
      reloadedAt: settings.get().reloadedAt ?? 0,
    }
  }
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
    modelRuntime.dispose()
    push.dispose()
    watcher?.()
  }, 'get-it-for-free: push + watcher')
  ctx.effect(() => {
    void (async () => {
      modelRuntime.setAttributionUserAgent(await resolveAttributionUserAgent(logger))
      if (disposed) return
      await syncEgress()
      if (disposed) return
      await syncForward()
      if (disposed) return
      await syncRelay()
      if (disposed) return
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
  if (!managed) {
    every(() => {
      void feed.poll()
      const hours = settings.get().updateCheckHours ?? 6
      if (hours > 0) void updater.check().then(() => pushUpdate(false)).catch(() => {})
    }, () => positiveOr(settings.get().feedPollMinutes, 30, 5) * 60_000)
  }
  every(() => {
    void (async () => {
      await watchEgress()
      await refreshCatalog({ probe: true })
    })().catch(error => logger.warn?.(`get-it-for-free: periodic refresh failed (${error?.message ?? error})`))
  }, () => positiveOr(settings.get().probeIntervalMinutes, 15, 1) * 60_000)
  const MODEL_REFRESH_HOUR = 12
  const noonAt = at => {
    const when = new Date(at)
    when.setHours(MODEL_REFRESH_HOUR, 0, 0, 0)
    return when.getTime()
  }
  let modelRefreshTimer
  async function refreshChannelModels(reason, onlyProviders) {
// 'logged-in' = 只刷已接账号的渠道（启动时的默认口径，见 armModelRefresh）。
    const loggedInOnly = onlyProviders === 'logged-in'
    const subset = Array.isArray(onlyProviders) && onlyProviders.length > 0 ? onlyProviders : undefined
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
// Promise 之前就已经飞出这一行，外面挂的 `.catch` 接不到（2026-12-04 修）。
        for (const provider of refreshed) {
          void (async () => { await ctx.llm?.listModels?.(provider) })().catch(() => {})
        }
        // deveco 是插件自己的通道，不在 channel-pack 的清单里，得单独刷。
        if (deveco !== null && (subset === undefined || subset.includes(DEVECO_PROVIDER))) {
          const signedIn = deveco.status().signedIn === true
          if (!loggedInOnly || signedIn) {
            void deveco.refreshCatalog({ force: true }).catch(() => {})
          }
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
  function armModelRefresh(delayMs) {
    if (disposed) return
    clearTimeout(modelRefreshTimer)
    if (delayMs === undefined) {
// 启动：等宿主把适配器与账号池挂完（1.5s 是实测能稳的窗口），
      modelRefreshTimer = setTimeout(() => {
        if (disposed) return
// `.catch` 必须挂在 `.finally` **之后**：`finally` 的回调自己抛错时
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
  let egressWarned = false
  every(() => {
    void watchEgress()
      .then(() => {
        egressWarned = false
        void readOutletStatus().catch(() => {})
      })
      .catch(error => {
        if (!egressWarned) logger.warn?.(`get-it-for-free: egress watch failed (${error?.message ?? error})`)
        egressWarned = true
      })
  }, 120_000)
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
  refreshUpdatePush = () => pushUpdate(false)
  function emitTopology() {
    try { ctx.emit?.('llm/adapters-updated') } catch { /* no listener surface */ }
    registration.replace(routes())
  }
}

function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function positiveOr(value, fallback, floor = 1) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.max(floor, Math.trunc(number))
}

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
    const hours = Number(next.updateCheckHours)
    next.updateCheckHours = Number.isFinite(hours) && hours >= 0 ? Math.trunc(hours) : (Number(current.updateCheckHours) || 6)
  }
  return next
}

function imageResolver(ctx, logger) {
  if (typeof ctx.get !== 'function') return undefined
  const cache = new Map()
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024
  return ref => {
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

const POOL_REASONS = new Set(['no-lane', 'gateway-status', 'malformed', 'unreachable'])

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
  }
}

function admissionMessage(status) {
  return status === 401 ? 'unauthorized' : status === 503 ? 'admission unavailable' : 'forbidden'
}

export function createApiRoutes(deps) {
  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const routePath = url.pathname.replace(/^\/api\/get-it-for-free/, '').replace(/\/+$/, '') || '/'
    const method = String(req.method ?? 'GET').toUpperCase()
    const send = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    }
    // 0.3.x 宿主对 /api 整片要求凭据，插件却拿不到那个 connection 服务
    // （ctx.get('connection') 在插件作用域里是 undefined），于是 admit 只剩
    // Host/Origin 检查，写路由等于没上锁。这里改成插件自己守两道：
    //   ① 结构性检查——非回环 Host、cross-site、非同源 Origin 一律 403；
    //   ② launch token——除 /handshake 外所有路由都要，读写一致。
    // 页面从 /handshake 拿 token，写操作照旧，没有任何放宽。
    const readOnly = isReadOnlyRoute(routePath, method)
    const handshake = method === 'GET' && routePath === '/handshake'
    if (!handshake) {
      // 写路由额外把宿主的凭据链串上（可见时更严，不可见时由结构检查兜底）。
      const rejection = rejectionFor(req, readOnly ? undefined : deps.connection, deps.onAdmissionRejection)
      if (rejection !== undefined) return send(rejection, { error: admissionMessage(rejection) })
      if (!tokenMatches(presentedToken(req, url))) {
        return send(401, { error: 'unauthorized' })
      }
    } else {
      const rejection = rejectionFor(req, undefined, deps.onAdmissionRejection)
      if (rejection !== undefined) return send(rejection, { error: admissionMessage(rejection) })
    }
    try {
      // 引导路由：页面先来这里拿一次 token，之后带着它访问受保护的只读路由。
      // 它本身也要过结构检查（上面已做），而且只发不验——发出去的那把 token
      // 只有在同源同 Host 的页面上才有意义，跨站拿不到（cross-site 已被拦）。
      if (method === 'GET' && routePath === '/handshake') {
        return send(200, { token: launchToken() })
      }
      if (method === 'GET' && routePath === '/summary') {
        return send(200, buildSummary(deps))
      }
// 先改清单（同步、可回滚），再回一个 200，然后交给一个 detach 的 shell
      // ── 会话维护：历史图片过大的会话在 live Session 上做 surface 替换 ──
      if (method === 'GET' && routePath === '/session/inspect') {
        try {
          return send(200, deps.sessionMaintenance.inspect(url.searchParams.get('sessionId') ?? ''))
        } catch (error) {
          return send(400, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/session/strip-images') {
        let body
        try {
          body = await readJson(req)
        } catch (error) {
          return send(400, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
        try {
          return send(200, deps.sessionMaintenance.stripImages(body))
        } catch (error) {
          return send(409, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/session/continue') {
        let body
        try {
          body = await readJson(req)
        } catch (error) {
          return send(400, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
        try {
          return send(200, deps.sessionMaintenance.continue(body?.sessionId, body?.text))
        } catch (error) {
          return send(409, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
      }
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
      if (method === 'POST' && routePath === '/rpc') {
        const body = await readJson(req)
        const name = typeof body?.method === 'string' ? body.method : ''
        if (name === '') return send(400, { error: 'method required' })
        // 0.3.x 的 connection 只提供 rpc.handle / rpc.intercept，没有可回调的
        // rpc.call；页面点「刷新模型」走到的就是这里。pack 在自己进程里已经把
        // 方法分派表挂出来，直接问它，别再绕宿主通道。
        const inProcess = typeof deps.inProcessRpc === 'function' ? deps.inProcessRpc() : undefined
        const rpc = typeof inProcess === 'function'
          ? (channel, _channel, message) => inProcess(message.method, message.payload)
          : (typeof deps.rpcCall === 'function' ? deps.rpcCall() : undefined)
        if (typeof rpc !== 'function') return send(503, { error: 'connection.rpc unavailable' })
        const startedAt = Date.now()
        try {
          let reply = await rpc('/api', 'channel-pack', { method: name, payload: body?.payload })
          if (name === 'account.list' && body?.payload?.provider === 'codearts' && reply?.ok === true && Array.isArray(reply?.value?.accounts)) {
            const last = typeof deps.codeArtsRefreshLast === 'function' ? deps.codeArtsRefreshLast() : null
            const byId = new Map((last?.accounts ?? []).map(entry => [entry.id, entry]))
            reply = {
              ...reply,
              value: {
                ...reply.value,
                accounts: reply.value.accounts.map(row => {
                  const auth = byId.get(row.id)
                  const merged = auth !== undefined && (auth.authExpiresAt !== undefined || auth.authDaysLeft !== undefined)
                    ? { ...row, authExpiresAt: auth.authExpiresAt ?? null, authDaysLeft: auth.authDaysLeft ?? null }
                    : row
                  return auth?.needsRelogin === true || merged.needsRelogin === true
                    ? { ...merged, needsRelogin: true, needsReloginAt: auth?.needsReloginAt ?? merged.needsReloginAt ?? null }
                    : merged
                }),
              },
            }
          }
          noteRpcBridge(name, Date.now() - startedAt, reply, undefined)
          return send(200, { ok: true, reply })
        } catch (error) {
          noteRpcBridge(name, Date.now() - startedAt, undefined, error)
          return send(502, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/channels') {
        const listed = await readChannelStatuses(provider => {
          const direct = deps.inProcessCatalog
          return typeof direct === 'function' ? direct(provider) : undefined
        })
        // deveco 是插件自挂的通道，不在 channel-pack 的 state.json 里，单独补一行。
        try {
          const state = deps.deveco?.status?.() ?? null
          if (state !== null && typeof state === 'object') {
            const accountRows = Array.isArray(state.accounts) ? state.accounts : []
            const modelRows = Array.isArray(state.models) ? state.models : []
            listed.statuses.deveco = {
              accounts: { total: accountRows.length, enabled: accountRows.filter(row => row?.enabled !== false).length },
              models: { total: modelRows.length, disabled: modelRows.filter(row => row?.disabled === true).length },
              closed: accountRows.length > 0 && accountRows.every(row => row?.enabled === false),
            }
          }
        } catch { /* 单个通道读不出来不拖垮整张表 */ }
        return send(200, listed)
      }
      if (method === 'GET' && routePath === '/stats') {
        return send(200, buildStats(deps.stats.get(), deps.catalog()))
      }
      if (method === 'GET' && routePath === '/model-sync') {
        return send(200, deps.modelSync.status())
      }
// 手动同步要串行跑完十几个渠道的目录拉取，8 秒兜底必然超时，所以这里本身
      if (method === 'POST' && routePath === '/model-sync/run') {
        try {
          return send(200, await deps.modelSync.run({ reason: '手动同步' }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/doubao/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.doubao.status({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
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
      if (method === 'POST' && routePath === '/doubao/refresh') {
        try {
          const body = await readJson(req)
          const part = ['probe', 'quota', 'models'].includes(body?.part) ? body.part : 'all'
          const force = body?.force === true
          return send(200, await deps.doubao.refresh({ id: typeof body?.id === 'string' ? body.id : '', part, force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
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
      if (method === 'POST' && routePath === '/doubao/login') {
        try {
          let direct = { created: 0, skipped: 0, accounts: [], error: '' }
          try {
            direct = await deps.doubao.importFromBrowser()
          } catch (error) {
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
      if (routePath === '/cli-lane/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.cliLane.status({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (routePath === '/cli-lane/self-test') {
        try {
          return send(200, await deps.cliLane.selfTest({}))
        } catch (error) {
          return send(500, { ok: false, code: 'CLI_SELFTEST_FAILED', message: String(error?.message ?? error).slice(0, 300) })
        }
      }
      // ── Antigravity CLI 通道 ────────────────────────────────────────────────
      if (routePath === '/antigravity/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.cliLane.antigravityStatus({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (routePath === '/antigravity/self-test') {
        try {
          return send(200, await deps.cliLane.antigravitySelfTest({}))
        } catch (error) {
          return send(500, { ok: false, code: 'CLI_SELFTEST_FAILED', message: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (routePath === '/mimo/status') {
        const force = url.searchParams.get('refresh') === '1'
        try {
          return send(200, await deps.mimo.status({ force }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }

      if (method === 'GET' && routePath === '/deveco/status') {
        try {
          const force = url.searchParams.get('refresh') === '1'
          const state = await deps.deveco.status()
          if (force && state?.signedIn === true) {
            const refreshed = await deps.deveco.refreshCatalog({ force: true })
            return send(200, { ...state, refreshError: refreshed?.error ?? '', catalogSource: refreshed?.ok === true ? 'remote' : state.catalogSource })
          }
          return send(200, state)
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/deveco/login') {
        try {
          return send(200, await deps.deveco.login())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/deveco/login/cancel') {
        try {
          return send(200, deps.deveco.cancelLogin())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/deveco/logout') {
        try {
          return send(200, deps.deveco.logout())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/deveco/refresh') {
        try {
          return send(200, await deps.deveco.refreshCatalog({ force: true }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/deveco/models/toggle') {
        try {
          const body = await readJson(req)
          const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
          return send(200, deps.deveco.setModelsDisabled({ ids, disabled: body?.disabled !== false }))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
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
      if (method === 'GET' && routePath === '/qwenwork/quota') {
        try {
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
      if (method === 'POST' && routePath === '/qwenwork/models/toggle') {
        try {
          const body = await readJson(req)
          const disabled = body?.disabled !== false
          if (body?.all === true) return send(200, deps.qwenwork.setAllModelsDisabled(disabled))
          const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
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
      if (method === 'POST' && routePath === '/qwenwork/degrade') {
        try {
          const body = await readJson(req)
          const modelId = typeof body?.modelId === 'string' ? body.modelId : ''
          return send(200, await deps.qwenwork.degrade(modelId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/test') {
        try {
          const body = await readJson(req)
          return send(200, await deps.qwenwork.test(body?.accountId))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/qwenwork/accounts') {
        try {
          return send(200, deps.qwenwork.accounts())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/accounts/create') {
        try {
          return send(200, await deps.qwenwork.accountCreate())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/accounts/use') {
        try {
          return send(200, await deps.qwenwork.accountUse(await readJson(req)))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/accounts/update') {
        try {
          return send(200, await deps.qwenwork.accountUpdate(await readJson(req)))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/qwenwork/accounts/remove') {
        try {
          return send(200, await deps.qwenwork.accountDelete(await readJson(req)))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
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
      if (method === 'GET' && routePath === '/meooweb/login-available') {
        try {
          return send(200, deps.meooWeb.loginWindowAvailable())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'GET' && routePath === '/meooweb/apikey') {
        try {
          return send(200, await deps.meooWeb['apikey.status']())
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
      if (method === 'POST' && routePath === '/meooweb/apikey') {
        try {
          const body = await readJson(req)
          return send(200, await deps.meooWeb['apikey.set'](body?.apiKey ?? body?.key ?? body?.text ?? ''))
        } catch (error) {
          return send(500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      }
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
// 老宿主没有这件事时 GET 回 { supported:false }，卡片据此把那一行整块收起，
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
      if (method === 'GET' && routePath === '/token-saver') {
        return send(200, deps.tokenSaver.get())
      }
      if (method === 'POST' && routePath === '/token-saver') {
        const body = await readJson(req)
        return send(200, { ok: true, tokenSaver: await deps.tokenSaver.set(body) })
      }
      if (method === 'GET' && routePath === '/local-optimize') {
        return send(200, deps.localOptimize.get())
      }
      if (method === 'POST' && routePath === '/local-optimize') {
        const body = await readJson(req)
        return send(200, { ok: true, localOptimize: await deps.localOptimize.set(body) })
      }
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
        const acknowledged = deps.managedDistribution === true || deps.settings.get().announcementAck === ANNOUNCEMENT_VERSION
        return send(200, { version: ANNOUNCEMENT_VERSION, acknowledged })
      }
      if (method === 'POST' && routePath === '/announcement/ack') {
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
          for (const item of deps.announcements.view().items) acked.add(item.id)
        }
        if (typeof body.id === 'string' && body.id !== '') acked.add(body.id)
        deps.announcements.ack(acked)
        return send(200, { ok: true, view: deps.announcements.view() })
      }
      if (method === 'POST' && routePath === '/announcements/refresh') {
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
        if (deps.managedDistribution === true) return send(409, { error: 'this installation is managed; updates are handled by the pack that installed it' })
        const status = deps.update.status()
        if (status.applying || status.recoveryRequired) return send(409, {
          error: status.applying ? 'an upgrade is already running' : 'restore the retained upgrade backup before reloading',
        })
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
        const next = sanitizeSettings({ ...current, ...pick(patch, ['enabled', 'exposeRegionModels', 'probeIntervalMinutes', 'defaultMaxTokens', 'announcementAck', 'feedUrl', 'feedPollMinutes', 'notifyOs', 'updateCheckHours', 'autoReloadWatch', 'riskAccepted', 'cliLaneEnabled', 'antigravityEnabled']), ...visibility }, current)
        if (patch.hiddenChannels !== undefined) {
          if (!Array.isArray(patch.hiddenChannels)) return send(400, { error: 'hiddenChannels must be an array of channel ids' })
          const ids = patch.hiddenChannels.filter(id => typeof id === 'string' && /^[a-z][a-z0-9_-]{1,39}$/.test(id))
          next.hiddenChannels = [...new Set(ids)].slice(0, 64)
        }
        if (patch.forward !== undefined) {
          const forward = { ...(current.forward ?? {}), ...pick(patch.forward, ['enabled', 'host', 'port']) }
          if (forward.enabled === true && !isLoopbackHost(forward.host ?? '127.0.0.1')) {
            return send(400, { error: 'the forward listener binds a loopback address only' })
          }
          if (forward.port !== undefined) {
            const port = Number(forward.port)
            forward.port = Number.isFinite(port) && port >= 0 && port <= 65535 ? Math.trunc(port) : (current.forward?.port ?? 0)
          }
          if (patch.forward.lan !== undefined) {
            const lan = { ...(current.forward?.lan ?? {}), ...pick(patch.forward.lan, ['enabled', 'port']) }
            if (lan.port !== undefined) {
              const port = Number(lan.port)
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
        if (patch.cliLaneEnabled !== undefined || patch.antigravityEnabled !== undefined) await deps.refreshCliLane?.()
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
      if (method === 'GET' && routePath === '/forward/lan/addresses') {
        return send(200, { addresses: deps.lanAddresses() })
      }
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

// the host process — a different standard than the forward listener's 8 MB.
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
    throw httpError(400, `invalid JSON body (${error?.message ?? error})`)
  }
}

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

const OPTIMIZATION_KINDS = OPTIMIZATIONS

function publicLocalOptimize(section) {
  const config = section ?? {}
  const out = { enabled: config.enabled !== false }
  for (const kind of OPTIMIZATION_KINDS) out[kind] = config[kind] !== false
  return out
}

function optimizeConfig(section) {
  const publicView = publicLocalOptimize(section)
  return publicView.enabled === true ? publicView : null
}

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
    egress: {
      ...pick(settings.egress ?? {}, ['enabled', 'mode', 'mihomoPath']),
      hasUrl: String(settings.egress?.url ?? '') !== '',
      urlLabel: outletLabel(settings.egress?.url ?? ''),
      outlet: egressInfo?.outlet ?? '',
      running: egressInfo?.running === true,
      active: egressInfo?.active === true,
// The node url-test is carrying traffic on, its last measured delay, and
      node: egressInfo?.node ?? '',
      nodeDelayMs: egressInfo?.nodeDelayMs ?? 0,
      latencyMs: egressInfo?.latencyMs ?? 0,
      latencyAt: egressInfo?.latencyAt ?? 0,
      error: egressInfo?.error ?? '',
    },
  }
}

// 宿主 RPC（`connection.rpc → /api/channel-pack`）在桌面端会挂起不返回
async function readChannelStatuses(catalogOf) {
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
  const providers = new Set([...Object.keys(disabledModels), ...accounts.map(entry => entry?.provider).filter(id => typeof id === 'string' && id !== '')])
  for (const id of providers) {
    const row = ensure(id)
    const map = disabledModels[id] ?? {}
    // 总数以适配器真实目录为准：disabledModels 只是「用户关掉过哪些」，
    // 拿它的长度当总数会把 26 个模型的渠道显示成 1 个。
    const catalog = typeof catalogOf === 'function' ? catalogOf(id) : undefined
    const known = Array.isArray(catalog) ? catalog : []
    const ids = new Set([...known.map(model => model.id), ...Object.keys(map)])
    row.models.total = ids.size
    row.models.disabled = [...ids].filter(modelId => map[modelId] === true).length
  }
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
  const unprobed = entry => isEacEntry(entry) || isAggregateEntry(entry) || isComboEntry(entry)
  return {
    catalog: state.catalog.map(entry => ({
      ...entry,
      hiddenByUser: isModelHidden(entry, state.settings),
      hiddenByGroup: isModelHidden(entry, { ...state.settings, hiddenModelIds: [] }),
      ...modelAvailability(entry.id, snapshot, unprobed(entry)),
      ...(entry.reasoning === true ? { budgets: budgetLadder(entry, undefined, defaultMaxTokens) } : {}),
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
    laneAvailable: deps.laneAvailable?.() === true,
    eacAuth: deps.eacAuth?.cached?.() ?? null,
    channels: deps.channels?.() ?? { state: 'unknown', error: '' },
    update: { available: update.available, latest: update.latest, current: update.current, checkedAt: update.checkedAt, applying: update.applying, managed: update.managed === true },
  }
}
