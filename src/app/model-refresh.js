import { CAPY_PROVIDER } from '../capy/provider.js'
import { DEEPSEEK_WEB_PROVIDER } from '../deepseek-web/provider.js'
import { DEVECO_PROVIDER } from '../deveco/provider.js'
import { createModelSync } from '../model-sync.js'

const MODEL_REFRESH_HOUR = 12

export function createModelRefreshController({
  ctx,
  logger,
  settings,
  routes,
  getChannelPackModule,
  getDeveco,
  getCapy,
  getDeepSeekWeb,
  connectionRpcCall,
  emitTopology,
  isDisposed,
}) {
  const modelSync = createModelSync({
    listProviders: async scope => {
      const pack = getChannelPackModule()
      const packProviders = typeof pack?.refreshableProviders === 'function' ? pack.refreshableProviders() : []
      const deveco = getDeveco?.() ?? null
      const capy = getCapy?.() ?? null
      const dsWeb = getDeepSeekWeb?.() ?? null
      const own = [
        ...(deveco !== null ? [DEVECO_PROVIDER] : []),
        ...(capy !== null ? [CAPY_PROVIDER] : []),
        ...(dsWeb !== null ? [DEEPSEEK_WEB_PROVIDER] : []),
      ]
      const all = [...new Set([...routes(), ...packProviders, ...own])]
      if (scope !== 'logged-in') return all
      const pool = ctx.get?.('accountPool')
      const probe = typeof pool?.hasLoggedInAccount === 'function' ? pool.hasLoggedInAccount.bind(pool) : undefined
      if (probe === undefined) return all
      const live = []
      for (const id of all) {
        if (id === DEVECO_PROVIDER) {
          try { if (deveco !== null && deveco.status().signedIn === true) live.push(id) } catch { /* 单通道读不出来就跳过 */ }
          continue
        }
        if (id === CAPY_PROVIDER) {
          try { if (capy !== null && capy.status().signedIn === true && capy.status().proxy?.qualified === true) live.push(id) } catch { /* skip */ }
          continue
        }
        if (id === DEEPSEEK_WEB_PROVIDER) {
          try { if (dsWeb !== null && dsWeb.status().signedIn === true) live.push(id) } catch { /* skip */ }
          continue
        }
        try { if (await probe(id)) live.push(id) } catch { /* 单个渠道读不出来就跳过它 */ }
      }
      return live
    },
    listModels: async provider => {
      const listed = await ctx.llm?.listModels?.(provider)
      if (Array.isArray(listed) && listed.length > 0) return listed
      const direct = getChannelPackModule()?.channelPackCatalog
      const fallback = typeof direct === 'function' ? direct(provider) : undefined
      return fallback ?? listed
    },
    refresh: (reason, scope) => refreshChannelModels(reason, scope),
    logger,
  })

  const noonAt = at => {
    const when = new Date(at)
    when.setHours(MODEL_REFRESH_HOUR, 0, 0, 0)
    return when.getTime()
  }

  let modelRefreshTimer

  async function refreshChannelModels(reason, onlyProviders) {
    const loggedInOnly = onlyProviders === 'logged-in'
    const subset = Array.isArray(onlyProviders) && onlyProviders.length > 0 ? onlyProviders : undefined
    const pack = getChannelPackModule()
    const direct = pack?.refreshModelCatalog
    if (typeof direct === 'function') {
      try {
        const targeted = pack?.refreshModelCatalogForLoggedIn
        const refreshed = loggedInOnly && typeof targeted === 'function'
          ? await targeted(ctx.get?.('accountPool'))
          : subset === undefined ? direct() : direct(subset)
        emitTopology()
        settings.update({ lastModelRefreshAt: Date.now() })
        logger.info?.(`get-it-for-free: 已刷新 ${refreshed.length} 个渠道的模型目录（${reason}）`)
        for (const provider of refreshed) void (async () => { await ctx.llm?.listModels?.(provider) })().catch(() => {})
        const deveco = getDeveco?.() ?? null
        if (deveco !== null && (subset === undefined || subset.includes(DEVECO_PROVIDER))) {
          if (!loggedInOnly || deveco.status().signedIn === true) {
            void deveco.refreshCatalog({ force: true }).catch(err => logger.warn?.(`get-it-for-free: deveco 目录刷新失败：${err?.message ?? err}`))
          }
        }
        const capy = getCapy?.() ?? null
        if (capy !== null && (subset === undefined || subset.includes(CAPY_PROVIDER))) {
          if (!loggedInOnly || (capy.status().signedIn === true && capy.status().proxy?.qualified === true)) {
            void capy.refreshCatalog({ force: true }).catch(err => logger.warn?.(`get-it-for-free: capy 目录刷新失败：${err?.message ?? err}`))
          }
        }
        const dsWeb = getDeepSeekWeb?.() ?? null
        if (dsWeb !== null && (subset === undefined || subset.includes(DEEPSEEK_WEB_PROVIDER))) {
          if (!loggedInOnly || dsWeb.status().signedIn === true) {
            void dsWeb.refresh?.().catch(err => logger.warn?.(`get-it-for-free: deepseek-web 状态刷新失败：${err?.message ?? err}`))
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
      if (reply !== undefined && reply?.ok === false) throw new Error(reply?.error?.message ?? 'model.refresh rejected')
      settings.update({ lastModelRefreshAt: Date.now() })
      const providers = Array.isArray(reply?.value?.refreshed) ? reply.value.refreshed.length : 0
      logger.info?.(`get-it-for-free: 已刷新 ${providers} 个渠道的模型目录（${reason}）`)
      return true
    } catch (error) {
      logger.warn?.(`get-it-for-free: 渠道模型刷新失败（${reason}）：${error?.message ?? error}`)
      return false
    }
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

  function armModelRefresh(delayMs) {
    if (isDisposed()) return
    clearTimeout(modelRefreshTimer)
    if (delayMs === undefined) {
      modelRefreshTimer = setTimeout(() => {
        if (isDisposed()) return
        void runModelRefresh('启动', 'logged-in').finally(() => {
          const now = Date.now()
          const todayNoon = noonAt(now)
          const target = now < todayNoon ? todayNoon : noonAt(now + 24 * 60 * 60_000)
          armModelRefresh(Math.max(1000, target - Date.now()))
        }).catch(error => logger.warn?.(`get-it-for-free: 启动模型刷新收尾失败（${error?.message ?? error}）`))
      }, 1500)
      modelRefreshTimer.unref?.()
      return
    }
    modelRefreshTimer = setTimeout(() => {
      if (isDisposed()) return
      void runModelRefresh('每日 12:00').finally(() => armModelRefresh()).catch(error => {
        logger.warn?.(`get-it-for-free: 每日模型刷新收尾失败（${error?.message ?? error}）`)
      })
    }, delayMs)
    modelRefreshTimer.unref?.()
  }

  return {
    modelSync,
    arm: armModelRefresh,
    dispose: () => clearTimeout(modelRefreshTimer),
  }
}
