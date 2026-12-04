import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STORE_DIR = () => path.join(os.homedir(), '.dsh', 'get-it-for-free')
const STORE_FILE = () => path.join(STORE_DIR(), 'model-sync.json')

const HISTORY_LIMIT = 40

// 适配器内部本来就有自己的请求超时，但这里面对的是**宿主**的 `llm.listModels`：
const PROVIDER_TIMEOUT_MS = 25_000

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE(), 'utf8'))
    if (parsed === null || typeof parsed !== 'object') throw new Error('not an object')
    return {
      version: 1,
      lastRunAt: Number(parsed.lastRunAt ?? 0) || 0,
      lastRunReason: typeof parsed.lastRunReason === 'string' ? parsed.lastRunReason : '',
      providers: parsed.providers !== null && typeof parsed.providers === 'object' ? parsed.providers : {},
      history: Array.isArray(parsed.history) ? parsed.history : [],
    }
  } catch {
    return { version: 1, lastRunAt: 0, lastRunReason: '', providers: {}, history: [] }
  }
}

function writeStore(store) {
  try {
    fs.mkdirSync(STORE_DIR(), { recursive: true })
    const temp = `${STORE_FILE()}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(store, null, 2), 'utf8')
    fs.renameSync(temp, STORE_FILE())
  } catch {
  }
}

// `inputModalities` 数组在不同宿主小版本里写法飘（有时 'image'，有时
export function normalizeModel(entry) {
  if (entry === null || typeof entry !== 'object') return null
  const id = typeof entry.id === 'string' ? entry.id : typeof entry.model === 'string' ? entry.model : ''
  if (id === '') return null
  const modalities = Array.isArray(entry.inputModalities) ? entry.inputModalities : []
  const vision = entry.vision === true || entry.supportsImages === true ||
    modalities.some(value => typeof value === 'string' && value.startsWith('image'))
  const contextWindow = Number(entry.contextWindow ?? entry.context_length ?? 0) || 0
  const maxTokens = Number(entry.maxTokens ?? entry.maxOutput ?? entry.max_tokens ?? 0) || 0
  return {
    id,
    name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : id,
    contextWindow,
    maxTokens,
    vision,
  }
}

// `llm.listModels` 的返回值形态在宿主各版本间不一致，统一剥到数组。
function modelsOf(reply) {
  if (Array.isArray(reply)) return reply
  const value = reply?.value ?? reply?.models ?? reply
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.models)) return value.models
  return []
}

// `changed` 只在**同一把 id** 的上下文窗口 / 输出上限 / 视觉能力变了时记一条，
export function diffModels(before, after) {
  const old = new Map((Array.isArray(before) ? before : []).map(model => [model.id, model]))
  const next = new Map((Array.isArray(after) ? after : []).map(model => [model.id, model]))
  const added = []
  const changed = []
  const removed = []
  for (const [id, model] of next) {
    const previous = old.get(id)
    if (previous === undefined) { added.push(id); continue }
    if (previous.contextWindow !== model.contextWindow || previous.maxTokens !== model.maxTokens || previous.vision !== model.vision) {
      changed.push({
        id,
        contextWindow: [previous.contextWindow, model.contextWindow],
        maxTokens: [previous.maxTokens, model.maxTokens],
        vision: [previous.vision, model.vision],
      })
    }
  }
  for (const id of old.keys()) if (!next.has(id)) removed.push(id)
  return { added, removed, changed }
}

function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms)
    timer.unref?.()
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

function callAsPromise(fn) {
  return (async () => await fn())()
}

// @param {(provider: string) => Promise<any>} options.listModels 宿主的模型列表入口
export function createModelSync({ listProviders, listModels, refresh, logger }) {
  let running = null
  function status() {
    const store = readStore()
    const providers = Object.entries(store.providers).map(([id, row]) => ({
      id,
      at: Number(row?.at ?? 0) || 0,
      count: Array.isArray(row?.models) ? row.models.length : 0,
      lastDiff: row?.lastDiff ?? null,
    })).sort((left, right) => left.id.localeCompare(right.id))
    const lastRun = store.history[store.history.length - 1]
    return {
      lastRunAt: store.lastRunAt,
      lastRunReason: store.lastRunReason,
      running: running !== null,
      providers,
      total: providers.reduce((sum, row) => sum + row.count, 0),
      lastDiff: lastRun ?? null,
      history: store.history.slice(-10).reverse(),
    }
  }
  function run(options) {
    const reason = typeof options?.reason === 'string' && options.reason !== '' ? options.reason : '手动同步'
// 传法上「清缓存」与「拉目录」两步必须用同一个范围，否则会出现
    const scope = options?.scope === 'logged-in' ? 'logged-in' : undefined
    if (running !== null) return running
    running = (async () => {
      const startedAt = Date.now()
// 先清缓存，否则 listModels 拿到的是进程内旧目录——「同步」就只是把上一次
      try { await refresh(reason, scope) } catch (error) {
        logger?.warn?.(`get-it-for-free: 模型同步前清缓存失败（${error?.message ?? error}）`)
      }
      const store = readStore()
      const providers = {}
      const report = {}
      const previous = store.providers ?? {}
      const ids = await (async () => {
        try {
          const value = await listProviders(scope)
          return Array.isArray(value) ? value : []
        } catch { return [] }
      })()
      if (ids.length === 0 && scope === 'logged-in') {
        return { at: startedAt, reason, providers: {}, skipped: 'no-logged-in-channels' }
      }
      for (const provider of ids) {
        try {
          const reply = await withTimeout(callAsPromise(() => listModels(provider)), PROVIDER_TIMEOUT_MS, provider)
          const models = modelsOf(reply).map(normalizeModel).filter(model => model !== null)
          if (models.length === 0 && Array.isArray(previous[provider]?.models) && previous[provider].models.length > 0) {
            providers[provider] = { ...previous[provider], at: startedAt, stale: true }
            report[provider] = { count: previous[provider].models.length, stale: true, added: [], removed: [], changed: [] }
            continue
          }
          const diff = diffModels(previous[provider]?.models, models)
          providers[provider] = { at: startedAt, models, lastDiff: { at: startedAt, ...diff } }
          report[provider] = { count: models.length, ...diff }
        } catch (error) {
          const message = String(error?.message ?? error).slice(0, 200)
          report[provider] = { count: previous[provider]?.models?.length ?? 0, error: message, added: [], removed: [], changed: [] }
          if (previous[provider] !== undefined) providers[provider] = previous[provider]
          logger?.warn?.(`get-it-for-free: 模型同步跳过 ${provider}（${message}）`)
        }
      }
      const totals = Object.values(report).reduce((sum, row) => ({
        added: sum.added + row.added.length,
        removed: sum.removed + row.removed.length,
        changed: sum.changed + row.changed.length,
      }), { added: 0, removed: 0, changed: 0 })
      const entry = { at: startedAt, reason, providers: report, totals, durationMs: Date.now() - startedAt }
      store.providers = providers
      store.lastRunAt = startedAt
      store.lastRunReason = reason
      store.history = [...store.history, entry].slice(-HISTORY_LIMIT)
      writeStore(store)
      logger?.info?.(`get-it-for-free: 模型同步完成（${reason}）：${ids.length} 个渠道，新增 ${totals.added}、下线 ${totals.removed}、变更 ${totals.changed}，用时 ${entry.durationMs}ms`)
      return entry
    })().finally(() => { running = null })
    return running
  }
  return { status, run }
}