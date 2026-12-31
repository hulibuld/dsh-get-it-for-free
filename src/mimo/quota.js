// "data":{"percent":99.8,"resetDate":"2026-09-30","resetAt":1790782334}}

import { MIMO_SERVER } from './session.js'

export const QUOTA_CACHE_MS = 60 * 1000

export const QUOTA_FAILURE_CACHE_MS = 15 * 1000

const QUOTA_TIMEOUT_MS = 8000

export function parseQuota(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const data =
    value.data !== undefined && typeof value.data === 'object' && value.data !== null
      ? value.data
      : value
  const percent = data.percent
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return undefined
  const quota = { percent: Math.min(100, Math.max(0, percent)) }
  if (typeof data.resetAt === 'number' && Number.isFinite(data.resetAt) && data.resetAt > 0) {
    quota.resetAt = data.resetAt
  }
  if (typeof data.resetDate === 'string' && data.resetDate.trim().length > 0) {
    quota.resetDate = data.resetDate.trim()
  }
  return quota
}

export class MiMoQuotaReader {
  #getSession
  #fetchImpl
  #cached
  #cachedAtMs
  #failureUntilMs
  #inflight
  constructor(options = {}) {
    this.#getSession = options.getSession
    this.#fetchImpl = options.fetch ?? globalThis.fetch
    this.#cached = undefined
    this.#cachedAtMs = 0
    this.#failureUntilMs = 0
    this.#inflight = undefined
  }
  invalidate() {
    this.#cached = undefined
    this.#cachedAtMs = 0
    this.#failureUntilMs = 0
  }
  peek() {
    return this.#cached
  }
  async read(options = {}) {
    const now = Date.now()
    if (!options.force && this.#cached !== undefined && now - this.#cachedAtMs < QUOTA_CACHE_MS) {
      return this.#cached
    }
    if (this.#cached === undefined && now < this.#failureUntilMs) return undefined
    if (this.#inflight !== undefined) return this.#inflight
    this.#inflight = this.#probe(options.signal).finally(() => {
      this.#inflight = undefined
    })
    return this.#inflight
  }
  async #probe(signal) {
    const session = this.#getSession?.()
    if (session === undefined) return undefined
    const timeout = AbortSignal.timeout(QUOTA_TIMEOUT_MS)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try {
      await session.ensureSession()
      const baseUrl = session.serverUrl ?? MIMO_SERVER
      const response = await session.request(`${baseUrl}/api/user/usage`, {
        headers: { Accept: 'application/json' },
        signal: combined,
      })
      if (!response.ok) {
        try {
          await response.arrayBuffer()
        } catch {}
        this.#failureUntilMs = Date.now() + QUOTA_FAILURE_CACHE_MS
        return undefined
      }
      const text = await response.text()
      if (!text.trimStart().startsWith('{')) {
        this.#failureUntilMs = Date.now() + QUOTA_FAILURE_CACHE_MS
        return undefined
      }
      const parsed = parseQuota(JSON.parse(text))
      if (parsed === undefined) {
        this.#failureUntilMs = Date.now() + QUOTA_FAILURE_CACHE_MS
        return undefined
      }
      const reading = { ...parsed, fetchedAt: Date.now() }
      this.#cached = reading
      this.#cachedAtMs = reading.fetchedAt
      this.#failureUntilMs = 0
      return reading
    } catch {
      this.#failureUntilMs = Date.now() + QUOTA_FAILURE_CACHE_MS
      return undefined
    }
  }
}