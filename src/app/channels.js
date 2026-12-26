import { createCliLane, ANTIGRAVITY_ROUTE, CLI_ROUTE } from '../cli-lane.js'
import { createCapy, CAPY_DISPLAY_NAME, CAPY_PROVIDER } from '../capy/provider.js'
import { createDeepSeekWeb, DEEPSEEK_WEB_DISPLAY_NAME, DEEPSEEK_WEB_PROVIDER } from '../deepseek-web/provider.js'
import { createDeveco, DEVECO_PROVIDER } from '../deveco/provider.js'
import { createBuiltinSearch } from '../search/index.js'
import { DOUBAO_PROVIDER, createDoubaoAdapter } from '../doubao/adapter.js'
import { createDoubao } from '../doubao/index.js'
import { createMeooWeb, MEEO_WEB_PROVIDER } from '../meoo-web/provider.js'
import { createMiMo, MIMO_PROVIDER } from '../mimo/provider.js'
import { createQwenWork, QWENWORK_PROVIDER } from '../qwenwork/provider.js'
import { appendPluginLog } from './controllers.js'
import {
  createMeooWebBridgeFallback,
  meooApiKeyAuto,
  meooApiKeyClear,
  meooApiKeySet,
  meooApiKeyState,
  meooDailyLoginAuto,
  meooDailyLoginRun,
  meooDailyLoginState,
} from './meoo-helpers.js'

export function mountOptionalChannels({ ctx, logger, settings, emitTopology, loadCliAccounts }) {
  let mimoBridge = {
    status: async () => ({ signedIn: false, provider: MIMO_PROVIDER, reason: 'MiMo 通道未挂载' }),
  }
  try {
    const mimo = createMiMo({ logger, onTopology: emitTopology })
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
    const qwenAttachments = ctx.get?.('attachments')
    const readQwenImage = typeof qwenAttachments?.readImage === 'function'
      ? async attachment => {
          const stored = await qwenAttachments.readImage(attachment)
          return { data: stored.data, mediaType: stored.ref?.mediaType }
        }
      : undefined
    const qwenwork = createQwenWork({ logger, onTopology: emitTopology, readImage: readQwenImage })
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

  let meooWebBridge = createMeooWebBridgeFallback()
  try {
    const meooWeb = createMeooWeb({ logger, onTopology: emitTopology })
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
      appendPluginLog('cli-probe.log', `${entry.route} mount failed: ${error?.message ?? error}`)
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
    deveco = createDeveco({ logger, onTopology: emitTopology })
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

  let capy = null
  let capyAdapterError = ''
  let capyBridge = {
    status: () => ({ provider: CAPY_PROVIDER, signedIn: false, accounts: [], models: [], proxy: { mode: 'none', qualified: false }, error: 'Capy 通道初始化失败' }),
    login: async () => ({ ok: false, error: 'Capy 通道初始化失败，请重启 DSH 查看日志' }),
    cancelLogin: async () => ({ pending: false, cancelled: false }),
    loginWithCookie: async () => ({ ok: false }),
    logout: () => ({ ok: false }),
    refreshCatalog: async () => ({ ok: false, models: [] }),
    setModelsDisabled: () => ({ disabledModels: [] }),
    testProxy: async () => ({ ok: false, qualified: false }),
  }
  try {
    capy = createCapy({ logger, onTopology: emitTopology })
    ctx.effect(() => () => { void capy.dispose() }, 'get-it-for-free: capy channel')
    try {
      ctx.llm.registerAdapter([CAPY_PROVIDER], capy.adapter)
      ctx.llm.registerConfigurableProviders?.([
        { provider: CAPY_PROVIDER, displayName: CAPY_DISPLAY_NAME, settingsNs: 'capy', settingsPath: [], declared: true },
      ])
    } catch (adapterErr) {
      capyAdapterError = `Capy 模型适配器注册失败（${adapterErr?.message ?? adapterErr}）`
      logger.warn?.(`get-it-for-free: ${capyAdapterError}`)
    }
    capyBridge = {
      status: () => {
        const st = capy.status()
        return capyAdapterError && !st.error ? { ...st, error: capyAdapterError } : st
      },
      login: () => capy.login(),
      cancelLogin: () => capy.cancelLogin(),
      loginWithCookie: cookie => capy.loginWithCookie(cookie),
      logout: () => capy.logout(),
      refreshCatalog: options => capy.refreshCatalog(options),
      setModelsDisabled: body => capy.setModelsDisabled(body),
      testProxy: () => capy.testProxy(),
    }
  } catch (error) {
    const msg = `Capy 通道初始化失败（${error?.message ?? error}）`
    logger.warn?.(`get-it-for-free: ${msg}`)
    capyBridge.status = () => ({ provider: CAPY_PROVIDER, signedIn: false, accounts: [], models: [], proxy: { mode: 'none', qualified: false }, error: msg })
    capyBridge.login = async () => ({ ok: false, error: msg })
  }

  let deepseekWeb = null
  let deepseekAdapterError = ''
  let deepseekWebBridge = {
    status: () => ({ provider: DEEPSEEK_WEB_PROVIDER, signedIn: false, accounts: [], models: [], error: 'DeepSeek 网页通道初始化失败' }),
    login: async () => ({ ok: false, error: 'DeepSeek 网页通道初始化失败，请重启 DSH 查看日志' }),
    cancelLogin: async () => ({ pending: false, cancelled: false }),
    loginWithToken: async () => ({ ok: false }),
    logout: () => ({ ok: false }),
    setModelsDisabled: () => ({ disabledModels: [] }),
  }
  try {
    deepseekWeb = createDeepSeekWeb({ onTopology: emitTopology })
    ctx.effect(() => () => { void deepseekWeb.dispose() }, 'get-it-for-free: deepseek-web channel')
    try {
      ctx.llm.registerAdapter([DEEPSEEK_WEB_PROVIDER], deepseekWeb.adapter)
      ctx.llm.registerConfigurableProviders?.([
        { provider: DEEPSEEK_WEB_PROVIDER, displayName: DEEPSEEK_WEB_DISPLAY_NAME, settingsNs: 'deepseek-web', settingsPath: [], declared: true },
      ])
    } catch (adapterErr) {
      const detail = String(adapterErr?.message ?? adapterErr)
      deepseekAdapterError = /already|duplicate|exist|registered/i.test(detail)
        ? `DeepSeek 网页模型通道已被其他插件占用（如 dsh-deepseek-web-login）：${detail}；本插件登录与免费网页搜索仍可独立使用`
        : `DeepSeek 网页模型适配器注册失败（${detail}）`
      logger.warn?.(`get-it-for-free: ${deepseekAdapterError}`)
    }
    deepseekWebBridge = {
      status: () => {
        const st = deepseekWeb.status()
        return deepseekAdapterError && !st.error ? { ...st, error: deepseekAdapterError } : st
      },
      login: () => deepseekWeb.login(),
      cancelLogin: () => deepseekWeb.cancelLogin(),
      loginWithToken: body => deepseekWeb.loginWithToken(body),
      logout: () => deepseekWeb.logout(),
      setModelsDisabled: body => deepseekWeb.setModelsDisabled(body),
    }
  } catch (error) {
    const msg = `DeepSeek 网页通道初始化失败（${error?.message ?? error}）`
    logger.warn?.(`get-it-for-free: ${msg}`)
    deepseekWebBridge.status = () => ({ provider: DEEPSEEK_WEB_PROVIDER, signedIn: false, accounts: [], models: [], error: msg })
    deepseekWebBridge.login = async () => ({ ok: false, error: msg })
  }

  const search = createBuiltinSearch({ ctx, getDeepSeekWeb: () => deepseekWeb, logger })
  ctx.effect(() => () => { search.dispose() }, 'get-it-for-free: builtin search')

  return {
    mimo: mimoBridge,
    qwenwork: qwenworkBridge,
    meooWeb: meooWebBridge,
    cliLane,
    deveco: devecoBridge,
    getDeveco: () => deveco,
    capy: capyBridge,
    getCapy: () => capy,
    deepseekWeb: deepseekWebBridge,
    getDeepSeekWeb: () => deepseekWeb,
    search,
    doubao,
    refreshCliLane: async () => {
      for (const route of [CLI_ROUTE, ANTIGRAVITY_ROUTE]) {
        try { await ctx.llm?.listModels?.(route) } catch { /* 选择器下次自己会问 */ }
      }
    },
  }
}
