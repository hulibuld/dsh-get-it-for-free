import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { directFetch } from '../eac.js'
import { createEacLoginPoller } from '../eac-login.js'
import { clearEacUser, readEacUser, writeEacUser } from '../eac-user.js'
import { outletLabel, readOutletSelection, startEgressRelay } from '../egress.js'
import { generateKey, rankLanAddresses, startForwardServer, startLanRelay } from '../forward.js'
import { openExternal } from '../open-external.js'
import { redactSecrets } from '../sdk/redact.js'
import { resolveDataDir, resolveDshHome } from '../sdk/store.js'
import { composeTimeoutSignal } from '../sdk/http-client.js'
import { isLoopbackHost } from '../trust.js'
import { optimizeConfig } from './helpers.js'

export function createEacController({ sealedCredentialOf }) {
  const poolError = reason => Object.assign(new Error(`pool: ${reason}`), { code: 'POOL_UNAVAILABLE', reason })
  const POOL_STALE_MS = 10 * 60_000
  let poolCache = { at: 0, data: null }

  async function fetchPoolSnapshot() {
    if (poolCache.data !== null && Date.now() - poolCache.at < 30_000) return poolCache.data
    const credential = sealedCredentialOf()
    if (credential === null || credential.mode !== 'worker') throw poolError('no-lane')
    const gatewayRoot = credential.base.replace(/\/v1\/?$/, '')
    try {
      const response = await directFetch(`${gatewayRoot}/pool`, {
        headers: { accept: 'application/json' },
        signal: composeTimeoutSignal(20_000),
      })
      if (!response.ok) throw poolError('gateway-status')
      const data = await response.json()
      if (data?.ok !== true || !Number.isFinite(data.inflight)) throw poolError('malformed')
      poolCache = { at: Date.now(), data }
      return data
    } catch (error) {
      if (poolCache.data !== null && Date.now() - poolCache.at < POOL_STALE_MS) return poolCache.data
      throw error?.code === 'POOL_UNAVAILABLE' ? error : poolError('unreachable')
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
        signal: composeTimeoutSignal(15_000),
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
    credentialOf: sealedCredentialOf,
    fetch: directFetch,
    readUser: readEacUser,
    writeUser: writeEacUser,
    onSaved: saved => {
      eacAuthCache.data = {
        ...eacAuthCache.data,
        available: true,
        local: true,
        authorized: true,
        login: saved.login,
        avatar: saved.avatar,
        savedAt: saved.savedAt,
      }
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
            signal: composeTimeoutSignal(8000),
          })
        } catch { /* local removal below is what the user asked for */ }
      }
      const cleared = clearEacUser()
      eacAuthCache.data = { available: credential !== null && credential.mode === 'worker', authorized: false, login: '', local: false }
      return { ok: cleared }
    },
  }

  return { fetchPoolSnapshot, eacAuth, reset: () => eacLoginPoller.reset() }
}

export function createForwardController({ settings, logger, runForwarded, publicModelRows, modelRuntime }) {
  let forward = null
  let forwardError = ''
  let forwardNotice = ''
  let relay = null
  let relayError = ''
  let forwardSyncInFlight = null
  let relaySyncInFlight = null

  function ensureKey(field) {
    const current = settings.get()
    if (typeof current[field] === 'string' && current[field] !== '') return current[field]
    const minted = generateKey()
    settings.update({ [field]: minted })
    settings.flush()
    return minted
  }
  const forwardKey = () => ensureKey('forwardKey')
  const relayKey = () => ensureKey('forwardLanKey')
  const lanAddresses = () => rankLanAddresses(os.networkInterfaces())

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

  return {
    syncForward,
    syncRelay,
    lanAddresses,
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
    state: () => ({ forwardRunning: forward !== null, forwardPort: forward?.port ?? 0, relayRunning: relay !== null, relayPort: relay?.port ?? 0 }),
    info: () => ({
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
    close: () => {
      void forward?.close().catch(() => {})
      void relay?.close().catch(() => {})
    },
  }
}

export function createEgressController({ settings, dataDir, logger, watchEgress, modelRuntime, isDisposed }) {
  const OUTLET_STABLE_MS = 120_000
  let outletRelay = null
  let outletError = ''
  let outletNode = { node: '', delayMs: 0, at: 0 }
  let outletSyncInFlight = null
  let outletFingerprint = ''
  let outletUpSince = 0
  let outletRestartAttempts = 0
  let outletRestartTimer = null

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

  async function settleOutletWatch() {
    let lastError
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 2500 : 5000))
      if (isDisposed()) return
      try {
        if (await watchEgress()) {
          await readOutletStatus().catch(() => {})
          const later = setTimeout(() => {
            if (!isDisposed()) void readOutletStatus().catch(() => {})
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

  return {
    syncEgress,
    readOutletStatus,
    info: () => ({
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
    close: () => {
      void outletRelay?.close().catch(() => {})
    },
  }
}

export async function readPackStateAccounts() {
  const statePath = path.join(resolveDshHome(), 'channel-pack', 'state.json')
  try {
    const state = JSON.parse(await fs.promises.readFile(statePath, 'utf8'))
    return Array.isArray(state?.accounts) ? state.accounts : []
  } catch {
    return []
  }
}

const MAX_PLUGIN_LOG_BYTES = 5 * 1024 * 1024

export function appendPluginLog(filename, line) {
  try {
    const dir = resolveDataDir()
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, path.basename(String(filename ?? 'plugin.log')))
    try {
      if (fs.statSync(file).size > MAX_PLUGIN_LOG_BYTES) fs.truncateSync(file, 0)
    } catch { /* file may not exist yet */ }
    fs.appendFileSync(file, `${new Date().toISOString()} | ${redactSecrets(line)}\n`, { mode: 0o600 })
  } catch {
    /* 日志写不进去不影响主流程 */
  }
}
