import fs from 'node:fs'
import path from 'node:path'

export const PICK_REPOS = Object.freeze([])

export const PICKS_API_BASE = process.env.OFM_PICKS_API_BASE ?? 'https://api.github.com'

const FRESH_MS = 6 * 60 * 60_000
const RETRY_MS = 15 * 60_000
const REQUEST_TIMEOUT_MS = 10_000
export const VIEW_WAIT_MS = 4_000

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function count(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : undefined
}

function stamp(value) {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

function parseRepo(id, repo, payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const stars = count(payload.stargazers_count)
  if (stars === undefined) return undefined
  const forks = count(payload.forks_count)
  const pushedAt = stamp(payload.pushed_at)
  return {
    id,
    repo,
    stars,
    ...forks === undefined ? {} : { forks },
    ...pushedAt === undefined ? {} : { pushedAt },
    stale: false,
  }
}

export function createPickStats({ repos = PICK_REPOS, fetchImpl = fetch, cacheFile = '', now = Date.now, log = () => {} } = {}) {
  const wanted = repos.filter(row => REPO_PATTERN.test(String(row?.repo ?? '')))
  let state = { at: 0, ok: false, repos: [] }
  let inflight = null
  function readDisk() {
    if (cacheFile === '') return
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
      if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.repos)) return
      const at = Number(parsed.at)
      if (!Number.isFinite(at) || at <= 0) return
      const rows = parsed.repos.map(row => {
        if (row === null || typeof row !== 'object') return undefined
        const stars = count(row.stars)
        if (stars === undefined || typeof row.repo !== 'string') return undefined
        const forks = count(row.forks)
        const pushedAt = Number(row.pushedAt)
        return {
          id: String(row.id ?? ''),
          repo: row.repo,
          stars,
          ...forks === undefined ? {} : { forks },
          ...Number.isFinite(pushedAt) && pushedAt > 0 ? { pushedAt } : {},
          stale: row.stale === true,
        }
      }).filter(row => row !== undefined)
      if (rows.length !== wanted.length || !wanted.every(row => rows.some(cached => cached.id === row.id))) return
      state = { at, ok: rows.some(row => row.stale !== true), repos: rows }
    } catch { /* an unreadable cache is the same as no cache */ }
  }
  function writeDisk() {
    if (cacheFile === '') return
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
      const temp = `${cacheFile}.${process.pid}.tmp`
      fs.writeFileSync(temp, JSON.stringify({ at: state.at, repos: state.repos }), { mode: 0o600 })
      fs.renameSync(temp, cacheFile)
    } catch (error) {
      log(`pick stats: could not keep the cache (${error?.message ?? error})`)
    }
  }
  async function fetchOne(row) {
    const previous = state.repos.find(entry => entry.id === row.id)
    try {
      const response = await fetchImpl(`${PICKS_API_BASE}/repos/${row.repo}`, {
        redirect: 'error',
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-get-it-for-free' },
        signal: AbortSignal.timeout ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const parsed = parseRepo(row.id, row.repo, await response.json())
      if (parsed === undefined) throw new Error('no star count in the answer')
      return parsed
    } catch (error) {
      log(`pick stats: ${row.repo} -> ${error?.message ?? error}`)
      return previous !== undefined ? { ...previous, stale: true } : { id: row.id, repo: row.repo, stale: true }
    }
  }
  const snapshot = () => ({ fetchedAt: state.at, ok: state.ok, repos: state.repos.map(row => ({ ...row })) })
  function refresh() {
    if (inflight !== null) return inflight
    const request = Promise.all(wanted.map(row => fetchOne(row)))
      .then(rows => {
        state = { at: now(), ok: rows.some(row => row.stale !== true), repos: rows }
        writeDisk()
        return snapshot()
      })
      .catch(error => {
        log(`pick stats: refresh failed (${error?.message ?? error})`)
        return snapshot()
      })
      .finally(() => { inflight = null })
    inflight = request
    return request
  }
  async function view() {
    const age = now() - state.at
    if (state.at > 0 && age < (state.ok ? FRESH_MS : RETRY_MS)) return snapshot()
    const pending = refresh()
    if (state.at > 0) return snapshot()
    await Promise.race([
      pending.then(() => undefined, () => undefined),
      new Promise(resolve => {
        const timer = setTimeout(resolve, VIEW_WAIT_MS)
        timer.unref?.()
      }),
    ])
    return snapshot()
  }
  readDisk()
  return { view, refresh, snapshot }
}