import fs from 'node:fs'
import path from 'node:path'
import { sweepCodeArts } from '../codearts-refresh.js'
import { QODER_CHECKIN_SCHEMA, sweepQoderCheckin } from '../qoder-checkin.js'
import { resolveDataPath } from '../sdk/store.js'
import { appendPluginLog, readPackStateAccounts } from './controllers.js'
import { backgroundSweep } from './helpers.js'

export async function loadCliAccounts(getCredentialsService, getCredentialRef) {
  const service = getCredentialsService()
  if (service === undefined) return []
  const refOf = await getCredentialRef()
  if (refOf === null) return []
  const rows = await readPackStateAccounts()
  const out = []
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    if (row.provider !== 'buddy' || row.enabled === false) continue
    if (typeof row.credentialRef !== 'string' || row.credentialRef === '') continue
    try {
      const resolved = await service.resolve(refOf(row.credentialRef))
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

export function createCodeArtsSweep({ getCredentialsService, refOfCodeArts, isStopped, getPool, emitTopology, logger, onResult }) {
  let inFlight = null
  const runOnce = async ({ force = false } = {}) => {
    const service = getCredentialsService()
    if (service === undefined) return { checked: 0, skipped: true, reason: '凭据服务未就绪' }
    const result = await sweepCodeArts({
      accounts: async () => {
        const rows = await readPackStateAccounts()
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
      isAlive: () => !isStopped(),
      markDead: async (row, reason) => {
        const pool = getPool()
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
        const pool = getPool()
        if (pool === undefined || typeof pool.updateAccount !== 'function') return
        const patch = { dead: false, deadReason: '', refreshable: true, needsRelogin: false, needsReloginAt: 0 }
        const exp = next?.expires_at ? Date.parse(next.expires_at) : Number.NaN
        if (Number.isFinite(exp)) patch.expiresAt = exp
        await pool.updateAccount(row.id, patch)
      },
      log: line => {
        if (String(line).includes('[WARN]')) logger.warn?.(`get-it-for-free: ${line}`)
        else logger.info?.(`get-it-for-free: ${line}`)
        appendPluginLog('codearts-refresh.log', line)
      },
      force,
    })
    onResult(result)
    if (result.refreshed > 0) emitTopology()
    return result
  }
  const serialized = async options => {
    if (isStopped()) return { checked: 0, refreshed: 0, skipped: true, reason: '插件已停止' }
    if (inFlight !== null) return inFlight
    const pending = runOnce(options)
    inFlight = pending
    try { return await pending } finally { if (inFlight === pending) inFlight = null }
  }
  return backgroundSweep(logger, 'CodeArts 令牌续期', serialized, reason => ({ checked: 0, refreshed: 0, skipped: true, reason }))
}

export function createQoderCheckinSweep({ getCredentialsService, refOfCodeArts, logger, onResult }) {
  const runOnce = async ({ force = false } = {}) => {
    const service = getCredentialsService()
    if (service === undefined) return { checked: 0, skipped: true, reason: '凭据服务未就绪' }
    const cachePath = resolveDataPath('qoder-checkin.json')
    let cache = null
    try {
      cache = JSON.parse(await fs.promises.readFile(cachePath, 'utf8'))
    } catch { cache = null }
    const result = await sweepQoderCheckin({
      accounts: async () => {
        const rows = await readPackStateAccounts()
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
        appendPluginLog('qoder-checkin.log', line)
      },
    })
    onResult(result)
    if (result.schema !== QODER_CHECKIN_SCHEMA && result.state?.schema !== QODER_CHECKIN_SCHEMA) return result
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true })
      fs.writeFileSync(cachePath, JSON.stringify(result.state, null, 2))
    } catch { /* 缓存写不进去只意味着下一轮会重复查一次 */ }
    return result
  }
  return backgroundSweep(logger, 'Qoder 每日签到', runOnce, reason => ({ checked: 0, claimed: 0, skipped: true, reason }))
}
