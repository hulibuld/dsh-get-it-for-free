import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

export const DATA_DIR_NAME = 'get-it-for-free'
export const LEGACY_DATA_DIR_NAME = 'free-ride'

export const STATS_VERSION = 3

export class JsonStore {
  constructor(file, initial, { log } = {}) {
    this.file = file
    this.value = initial
    this.dirty = false
    this.timer = undefined
    this.disposed = false
    this.log = log
    this.writeFailed = false
    this.load()
  }
  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.value = { ...this.value, ...parsed }
      }
    } catch {
      try {
        if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`)
      } catch { /* a home we cannot write to is not this file's problem */ }
    }
  }
  get() {
    return this.value
  }
  update(patch) {
    if (this.disposed) return this.value
    this.value = { ...this.value, ...patch }
    this.schedule()
    return this.value
  }
  edit(mutate) {
    if (this.disposed) return this.value
    const next = mutate(structuredClone(this.value))
    if (next !== undefined) this.value = next
    this.schedule()
    return this.value
  }
  schedule(delayMs = 800) {
    if (this.disposed) return
    this.dirty = true
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, delayMs)
    this.timer.unref?.()
  }
  flush() {
    if (!this.dirty || this.disposed) return
    this.dirty = false
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const temp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.value, undefined, 2), { mode: 0o600 })
      fs.renameSync(temp, this.file)
      this.writeFailed = false
    } catch (error) {
      this.dirty = true
      if (!this.writeFailed) {
        this.writeFailed = true
        this.log?.(`get-it-for-free: could not persist ${path.basename(this.file)} (${error?.message ?? error}); changes are kept in memory only`)
      }
    }
  }
  dispose() {
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    this.flush()
    this.disposed = true
    this.dirty = false
  }
}

export function dayKey(at = Date.now()) {
  const date = new Date(at)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export const RETIRED_SETTINGS = [
  'freePool',
  'freeChannelsEnabled',
  'hideAllModels',
  'hideFreeModels',
  'chanGateway',
  'aggregate',
  'combos',
  'providers',
  'picks',
  'updater',
  'updateCheckHours',
  'updateNotifiedFor',
]

export function migrateSettings(settings) {
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) return settings
  for (const key of RETIRED_SETTINGS) {
    if (Object.hasOwn(settings, key)) delete settings[key]
  }
  return settings
}

export const SETTINGS_INITIAL = {
  version: 1,
  enabled: true,
  exposeRegionModels: true,
  hiddenModelIds: [],
  hideEacModels: false,
  cliLaneEnabled: true,
  antigravityEnabled: true,
  hiddenChannels: [],
  lastModelRefreshAt: 0,
  probeIntervalMinutes: 15,
  forward: {
    enabled: false,
    host: '127.0.0.1',
    port: 18899,
    lan: { enabled: false, port: 0 },
  },
  egress: { enabled: false, mode: 'subscription', url: '', mihomoPath: '' },
  defaultMaxTokens: 32768,
// 所有模型默认允许一次纯推理检查点续写，false 可关闭。
  streamRecovery: true,
  tokenSaver: {
    enabled: true,
    rtk: true,
    prompts: { caveman: 'off', ponytail: 'off' },
  },
  localOptimize: { enabled: true, quota: true, prefix: true, title: true, suggestion: true, filepath: true },
  announcementAck: '',
  riskAccepted: false,
  catalogSyncedAt: 0,
  feedUrl: '',
  feedPollMinutes: 30,
  notifyOs: false,
  announcementsAcked: [],
  autoReloadWatch: false,
  distribution: 'managed',
  reloadedAt: 0,
  reloadCount: 0,
  installedVersion: '',
}

const validHiddenModelId = value => typeof value === 'string' && value.length > 0
  && value.length <= 300 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)

export function publicModelVisibility(settings) {
  return {
    hiddenModelIds: [...new Set((Array.isArray(settings?.hiddenModelIds) ? settings.hiddenModelIds : [])
      .filter(validHiddenModelId))].slice(0, 1000),
    hideEacModels: settings?.hideEacModels === true,
  }
}

export function validateModelVisibility(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new TypeError('settings must be a JSON object'), { statusCode: 400 })
  }
  const result = {}
  for (const key of ['hideEacModels', 'hiddenModelIds']) {
    if (!Object.hasOwn(patch, key)) continue
    const value = patch[key]
    if (key === 'hiddenModelIds'
      ? !Array.isArray(value) || value.length > 1000 || value.some(id => !validHiddenModelId(id))
      : typeof value !== 'boolean') {
      throw Object.assign(new TypeError(`${key} must be ${key === 'hiddenModelIds' ? 'an array of at most 1000 nonempty model ids (up to 300 characters each)' : 'a boolean'}`), { statusCode: 400 })
    }
    result[key] = Array.isArray(value) ? [...new Set(value)] : value
  }
  return result
}

export function isModelHidden(entry, settings) {
  return (Array.isArray(settings?.hiddenModelIds) && settings.hiddenModelIds.includes(entry.id))
    || (settings?.hideEacModels === true && entry.channel === 'eac')
}

export const STATS_INITIAL = {
  version: STATS_VERSION,
  days: {},
  models: {},
  requests: 0,
  failedRequests: 0,
  samples: [],
  logical: { turns: 0, failed: 0, recovered: 0, models: {} },
  savings: { bytesBefore: 0, bytesAfter: 0, saved: 0, blocks: 0, calls: 0, promptCalls: 0 },
}

// A real recorded sample published 63 000 tok/s: 63 output tokens inside a 1 ms
export const MIN_DECODE_MS = 250
export const MAX_CREDIBLE_TPS = 250

export function decodeWindow(decodeMs, tokens, ok) {
  const ms = Number.isFinite(decodeMs) && decodeMs > 0 ? decodeMs : 0
  const count = Number.isFinite(tokens) ? tokens : 0
  if (ok !== true || count <= 0 || ms < MIN_DECODE_MS) return { measurable: false, decodeMs: 0, tps: null }
  const tps = (count / ms) * 1000
  if (!Number.isFinite(tps) || tps > MAX_CREDIBLE_TPS) return { measurable: false, decodeMs: 0, tps: null }
  return { measurable: true, decodeMs: ms, tps: Math.round(tps) }
}

export function recordUsage(stats, record) {
  return stats.edit(state => {
    const day = dayKey(record.at)
    const days = { ...(state.days ?? {}) }
    const bucket = days[day] ?? { total: 0, models: {} }
    const perModel = { ...(bucket.models ?? {}) }
    const previous = perModel[record.model] ?? {
      input: 0, output: 0, reasoning: 0, cacheRead: 0, calls: 0, failed: 0,
      ttftMs: 0, ttftSamples: 0, decodeMs: 0, decodeTokens: 0,
    }
    const measured = decodeWindow(record.decodeMs, record.decodeTokens, record.ok)
    const ttftMs = Number.isFinite(record.ttftMs) && record.ok === true ? record.ttftMs : undefined
    perModel[record.model] = {
      input: previous.input + record.input,
      output: previous.output + record.output,
      reasoning: previous.reasoning + record.reasoning,
      cacheRead: previous.cacheRead + record.cacheRead,
      calls: previous.calls + 1,
      failed: previous.failed + (record.ok ? 0 : 1),
      ttftMs: previous.ttftMs + (ttftMs ?? 0),
      ttftSamples: previous.ttftSamples + (ttftMs === undefined ? 0 : 1),
      decodeMs: previous.decodeMs + measured.decodeMs,
      decodeTokens: previous.decodeTokens + (measured.measurable ? record.decodeTokens : 0),
    }
    days[day] = { ...bucket, models: perModel, total: bucket.total + record.input + record.output }
    const models = { ...(state.models ?? {}) }
    const lifetime = models[record.model] ?? {
      input: 0, output: 0, reasoning: 0, cacheRead: 0, calls: 0, failed: 0,
    }
    models[record.model] = {
      input: (lifetime.input ?? 0) + record.input,
      output: (lifetime.output ?? 0) + record.output,
      reasoning: (lifetime.reasoning ?? 0) + record.reasoning,
      cacheRead: (lifetime.cacheRead ?? 0) + record.cacheRead,
      calls: (lifetime.calls ?? 0) + 1,
      failed: (lifetime.failed ?? 0) + (record.ok === true ? 0 : 1),
    }
    const samples = [...(state.samples ?? []), {
      at: record.at, model: record.model, ok: record.ok === true,
      input: record.input, output: record.output,
      ttftMs: ttftMs === undefined ? null : Math.round(ttftMs),
      tps: measured.tps,
      decodeMs: measured.decodeMs,
      decodeTokens: measured.measurable ? record.decodeTokens : 0,
      effort: record.effort ?? '',
      origin: record.origin ?? 'chat',
      ...record.truncated === true ? { truncated: true } : {},
      ...record.noUsage === true ? { noUsage: true } : {},
      ...typeof record.recoveryId === 'string' ? { recoveryId: record.recoveryId } : {},
      ...Number.isSafeInteger(record.attempt) ? { attempt: record.attempt } : {},
      ...Number.isFinite(record.elapsedMs) ? { elapsedMs: record.elapsedMs } : {},
      ...record.recoveryAttempt === true ? { recoveryAttempt: true } : {},
      ...record.recoveryScheduled === true ? { recoveryScheduled: true } : {},
      ...record.recovered === true ? { recovered: true } : {},
      ...record.aborted === true ? { aborted: true } : {},
      ...savingsSample(record.savings),
    }].slice(-400)
    return {
      ...state,
      days,
      models,
      requests: (state.requests ?? 0) + 1,
      failedRequests: (state.failedRequests ?? 0) + (record.ok === true ? 0 : 1),
      samples,
      savings: accumulateSavings(state.savings, record.savings),
    }
  })
}

export function accumulateSavings(total, savings) {
  const base = total ?? { bytesBefore: 0, bytesAfter: 0, saved: 0, blocks: 0, calls: 0, promptCalls: 0 }
  const saved = Number(savings?.saved) || 0
  return {
    bytesBefore: (Number(base.bytesBefore) || 0) + (Number(savings?.bytesBefore) || 0),
    bytesAfter: (Number(base.bytesAfter) || 0) + (Number(savings?.bytesAfter) || 0),
    saved: (Number(base.saved) || 0) + saved,
    blocks: (Number(base.blocks) || 0) + (Number(savings?.blocks) || 0),
    calls: (Number(base.calls) || 0) + 1,
    promptCalls: (Number(base.promptCalls) || 0) + (Array.isArray(savings?.prompt) && savings.prompt.length > 0 ? 1 : 0),
  }
}

function savingsSample(savings) {
  const saved = Number(savings?.saved) || 0
  if (saved <= 0) return {}
  return { saved, ...Array.isArray(savings?.prompt) && savings.prompt.length > 0 ? { savedPrompt: true } : {} }
}

export function recordTurn(stats, record) {
  return stats.edit(state => {
    const previous = state.logical ?? {}
    const models = { ...(previous.models ?? {}) }
    const row = models[record.model] ?? { turns: 0, failed: 0, recovered: 0 }
    const failed = record.ok === true ? 0 : 1
    const recovered = record.recovered === true ? 1 : 0
    models[record.model] = {
      turns: row.turns + 1,
      failed: row.failed + failed,
      recovered: row.recovered + recovered,
    }
    return {
      ...state,
      logical: {
        ...previous,
        turns: (previous.turns ?? 0) + 1,
        failed: (previous.failed ?? 0) + failed,
        recovered: (previous.recovered ?? 0) + recovered,
        models,
      },
    }
  })
}

export function migrateStats(value) {
  if (value?.version === STATS_VERSION) return value
  const version = Number.isSafeInteger(value?.version) ? value.version : 0
  const resetSpeedTotals = version < 2
  const days = {}
  for (const [day, bucket] of Object.entries(value?.days ?? {})) {
    const models = {}
    for (const [model, row] of Object.entries(bucket.models ?? {})) {
      models[model] = resetSpeedTotals
        ? { ...row, decodeMs: 0, decodeTokens: 0, ttftMs: 0, ttftSamples: 0 }
        : { ...row }
    }
    days[day] = { ...bucket, models }
  }
  const logicalModels = {}
  const modelFailures = {}
  let logicalTurns = 0
  let logicalFailed = 0
  let failedRequests = 0
  for (const bucket of Object.values(days)) for (const [model, row] of Object.entries(bucket.models ?? {})) {
    const current = logicalModels[model] ?? { turns: 0, failed: 0, recovered: 0 }
    logicalModels[model] = { turns: current.turns + (row.calls ?? 0), failed: current.failed + (row.failed ?? 0), recovered: current.recovered }
    logicalTurns += row.calls ?? 0
    logicalFailed += row.failed ?? 0
    failedRequests += row.failed ?? 0
    modelFailures[model] = (modelFailures[model] ?? 0) + (row.failed ?? 0)
  }
  const lifetimeModels = {}
  for (const [model, row] of Object.entries(value?.models ?? {})) {
    lifetimeModels[model] = { ...row, failed: Number.isSafeInteger(row.failed) ? row.failed : modelFailures[model] ?? 0 }
  }
  const samples = (value?.samples ?? []).map(sample => resetSpeedTotals
    ? {
        ...sample,
        tps: null,
        decodeMs: 0,
        decodeTokens: 0,
        ttftMs: sample.ok === true && Number.isFinite(sample.ttftMs) ? sample.ttftMs : null,
      }
    : sample)
  return {
    ...value,
    version: STATS_VERSION,
    days,
    models: lifetimeModels,
    savings: value?.savings ?? { bytesBefore: 0, bytesAfter: 0, saved: 0, blocks: 0, calls: 0, promptCalls: 0 },
    failedRequests: version >= 3 && Number.isSafeInteger(value?.failedRequests) ? value.failedRequests : failedRequests,
    failedRequestsEstimated: version >= 3 && Number.isSafeInteger(value?.failedRequests) ? value.failedRequestsEstimated === true : true,
    logical: version >= 3 && value?.logical !== undefined ? value.logical : {
      turns: logicalTurns,
      failed: logicalFailed,
      recovered: 0,
      models: logicalModels,
      estimated: true,
    },
    samples,
  }
}

export function pruneDays(state, keepDays = 120) {
  const keys = Object.keys(state.days ?? {}).sort()
  if (keys.length <= keepDays) return state
  const drop = new Set(keys.slice(0, keys.length - keepDays))
  const days = {}
  for (const key of keys) if (!drop.has(key)) days[key] = state.days[key]
  return { ...state, days }
}