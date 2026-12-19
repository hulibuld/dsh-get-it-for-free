import { ANNOUNCEMENT_VERSION, MANAGED_MESSAGE, PKG_DIR } from '../app/constants.js'
import {
  POOL_REASONS,
  ackedSet,
  buildSummary,
  pick,
  publicSettings,
  readJson,
  sanitizeSettings,
} from '../app/helpers.js'
import { buildStats } from '../core/stats.js'
import { launchToken } from '../launch-token.js'
import { externalUrl, openExternal } from '../open-external.js'
import { validateModelVisibility } from '../store.js'
import { isLoopbackHost } from '../trust.js'
import { spawnDetachedRemoval, uninstallPlugin } from '../uninstall.js'

export async function handleSettingsRoutes(ctx) {
  const { req, url, routePath, method, send, deps } = ctx
  if (method === 'GET' && routePath === '/handshake') {
    send(200, { token: launchToken() })
    return true
  }
  if (method === 'GET' && routePath === '/summary') {
    send(200, buildSummary(deps))
    return true
  }
  if (method === 'GET' && routePath === '/session/inspect') {
    try {
      send(200, deps.sessionMaintenance.inspect(url.searchParams.get('sessionId') ?? ''))
    } catch (error) {
      send(400, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/session/strip-images') {
    let body
    try {
      body = await readJson(req)
    } catch (error) {
      send(400, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
      return true
    }
    try {
      send(200, deps.sessionMaintenance.stripImages(body))
    } catch (error) {
      send(409, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/session/continue') {
    let body
    try {
      body = await readJson(req)
    } catch (error) {
      send(400, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
      return true
    }
    try {
      send(200, deps.sessionMaintenance.continue(body?.sessionId, body?.text))
    } catch (error) {
      send(409, { ok: false, error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/uninstall') {
    const result = uninstallPlugin({ packageDir: PKG_DIR })
    if (result.ok !== true) {
      send(500, result)
      return true
    }
    setTimeout(() => {
      try {
        spawnDetachedRemoval({ packageDir: PKG_DIR }).catch(() => {})
      } catch (error) {
        deps.logger?.warn?.(`get-it-for-free: 卸载收尾失败 (${error?.message ?? error})`)
      }
    }, 900)
    send(200, { ok: true, removed: result.removed, dataKept: result.dataKept })
    return true
  }
  if (method === 'GET' && routePath === '/stats') {
    send(200, buildStats(deps.stats.get(), deps.catalog()))
    return true
  }
  if (method === 'GET' && routePath === '/meta') {
    const view = deps.announcements.view()
    send(200, { ...deps.meta(), feed: { fetchedAt: view.fetchedAt, source: view.source, error: view.error } })
    return true
  }
  if (method === 'POST' && routePath === '/open-external') {
    const target = externalUrl((await readJson(req))?.url)
    if (target === null) {
      send(400, { error: 'bad-url' })
      return true
    }
    let opened = false
    try { opened = await (deps.openExternal ?? openExternal)(target) === true } catch { /* manual link remains available */ }
    send(200, { ok: true, opened })
    return true
  }
  if (method === 'GET' && routePath === '/pool') {
    try {
      send(200, await deps.pool())
    } catch (error) {
      const reason = POOL_REASONS.has(error?.reason) ? error.reason : 'unreachable'
      deps.logger?.warn?.(`get-it-for-free: pool snapshot unavailable (${reason})`)
      send(404, { error: `pool unavailable (${reason})` })
    }
    return true
  }
  if (method === 'GET' && routePath === '/announcement') {
    const acknowledged = deps.managedDistribution === true || deps.settings.get().announcementAck === ANNOUNCEMENT_VERSION
    send(200, { version: ANNOUNCEMENT_VERSION, acknowledged })
    return true
  }
  if (method === 'POST' && routePath === '/announcement/ack') {
    deps.settings.update({ announcementAck: String(url.searchParams.get('version') ?? ANNOUNCEMENT_VERSION).slice(0, 64) })
    deps.settings.flush()
    send(200, { ok: true })
    return true
  }
  if (method === 'GET' && routePath === '/announcements') {
    const view = deps.announcements.view()
    send(200, { ...view, acked: [...ackedSet(deps)], notifyOs: deps.settings.get().notifyOs === true })
    return true
  }
  if (method === 'POST' && routePath === '/announcements/ack') {
    const body = await readJson(req)
    const acked = ackedSet(deps)
    if (body.all === true) {
      for (const item of deps.announcements.view().items) acked.add(item.id)
    }
    if (typeof body.id === 'string' && body.id !== '') acked.add(body.id)
    deps.announcements.ack(acked)
    send(200, { ok: true, view: deps.announcements.view() })
    return true
  }
  if (method === 'POST' && routePath === '/announcements/refresh') {
    if (deps.managedDistribution !== true) await deps.announcements.refresh()
    send(200, { ok: true, view: deps.announcements.view() })
    return true
  }
  if (method === 'POST' && routePath === '/reload') {
    if (deps.managedDistribution === true) {
      send(409, { error: MANAGED_MESSAGE })
      return true
    }
    send(202, { ok: true, note: 'hot reload started' })
    setTimeout(() => {
      Promise.resolve()
        .then(() => deps.hotReload())
        .catch(error => deps.logger?.warn?.(`get-it-for-free: hot reload failed (${error?.message ?? error})`))
    }, 50).unref?.()
    return true
  }
  if (method === 'POST' && routePath === '/settings') {
    const patch = await readJson(req)
    const visibility = validateModelVisibility(patch)
    const current = deps.settings.get()
    const next = sanitizeSettings({
      ...current,
      ...pick(patch, ['enabled', 'exposeRegionModels', 'probeIntervalMinutes', 'defaultMaxTokens', 'announcementAck', 'feedUrl', 'feedPollMinutes', 'notifyOs', 'autoReloadWatch', 'riskAccepted', 'cliLaneEnabled', 'antigravityEnabled']),
      ...visibility,
    }, current)
    if (patch.hiddenChannels !== undefined) {
      if (!Array.isArray(patch.hiddenChannels)) {
        send(400, { error: 'hiddenChannels must be an array of channel ids' })
        return true
      }
      const ids = patch.hiddenChannels.filter(id => typeof id === 'string' && /^[a-z][a-z0-9_-]{1,39}$/.test(id))
      next.hiddenChannels = [...new Set(ids)].slice(0, 64)
    }
    if (patch.forward !== undefined) {
      const forward = { ...(current.forward ?? {}), ...pick(patch.forward, ['enabled', 'host', 'port']) }
      if (forward.enabled === true && !isLoopbackHost(forward.host ?? '127.0.0.1')) {
        send(400, { error: 'the forward listener binds a loopback address only' })
        return true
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
        send(400, { error: 'the egress mode is "subscription" or "client"' })
        return true
      }
      for (const key of ['url', 'mihomoPath']) {
        if (egressPatch[key] !== undefined) {
          const value = String(egressPatch[key]).trim()
          if (value.length > 2048) {
            send(400, { error: `the egress ${key} is too long` })
            return true
          }
          egressPatch[key] = value
        }
      }
      const egress = { ...(current.egress ?? {}), ...egressPatch }
      if (egress.enabled === true && String(egress.url ?? '') === '') {
        send(400, { error: 'the outlet needs a subscription or proxy URL' })
        return true
      }
      next.egress = egress
    }
    deps.settings.update(next)
    deps.settings.flush()
    if (deps.settings.writeFailed) {
      deps.settings.value = current
      send(500, { error: 'could not persist settings' })
      return true
    }
    if (Object.keys(visibility).length > 0) deps.onVisibilityChanged?.()
    if (patch.cliLaneEnabled !== undefined || patch.antigravityEnabled !== undefined) await deps.refreshCliLane?.()
    await deps.syncForward()
    await deps.syncRelay()
    await deps.syncEgress()
    send(200, { ok: true, settings: publicSettings(deps.settings.get(), deps.forwardInfo(), deps.egressInfo()) })
    return true
  }
  return false
}
