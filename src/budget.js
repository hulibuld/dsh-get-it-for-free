// 用量预算的观察层：只算、只报，不做任何拦截。
//
// 为什么先只有观察层：上游限额到底按哪个口径计（input / cacheRead / output / 次数）还没判定，
// 口径没定就写拦截，等于用一个猜出来的单位去卡真实流量。所以这一版先把三个口径都算出来，
// 让「哪个口径先撞线」自己浮出来。
//
// 全部是纯函数，不读盘不联网；读文件与打印在调用方（scripts/probes/t67_budget_shadow.mjs）。

/** 预算默认占历史高位（九成分位）的比例。取 0.7 是为了在 429 触发点之前留出余量。 */
export const DEFAULT_RATIO = 0.7

/** 预算基准分位。用高位而不是中位数：限速要贴近「历史上撞线时的高度」，中位数反映的是常态。 */
export const BUDGET_QUANTILE = 0.9

/** 判定分档：到 70% 降并发、85% 只放小请求、95% 关闸。 */
export const LEVELS = [
  { at: 0.95, state: 'hard' },
  { at: 0.85, state: 'soft' },
  { at: 0.7, state: 'warn' },
]

/** 历史样本不足时不给预算，避免用一个噪声值当上限。 */
export const MIN_SAMPLES = 3

/** 三个口径。total 含缓存，noncache 不含，requests 按次数。 */
export const DIMENSIONS = ['total', 'noncache', 'requests']

const DAY_MS = 86_400_000
const TZ_OFFSET_MS = 8 * 3_600_000

/** 按 UTC+8 取日期键，与账本 days 的键一致。 */
export function dayKey(atMs = Date.now()) {
  return new Date(atMs + TZ_OFFSET_MS).toISOString().slice(0, 10)
}

/** 取最近 n 个日期键，升序。 */
export function recentDays(todayKey, n) {
  const base = Date.parse(`${todayKey}T00:00:00Z`)
  const out = []
  for (let i = n - 1; i >= 0; i -= 1) out.push(new Date(base - i * DAY_MS).toISOString().slice(0, 10))
  return out
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** 把账本某一天里属于 provider 的记录整理成 { 'accountId|model': {requests,total,noncache} }。 */
export function usageOf(ledgerDays, dayKeyValue, provider) {
  const rows = new Map()
  const day = ledgerDays?.[dayKeyValue]
  if (!day || typeof day !== 'object') return rows
  for (const [key, value] of Object.entries(day)) {
    const parts = key.split('|')
    if (parts.length < 4) continue
    const [, channelProvider, accountId, model] = parts
    if (channelProvider !== provider) continue
    const input = num(value.inputTokens)
    const cacheRead = num(value.cacheReadTokens)
    const output = num(value.outputTokens)
    const row = rows.get(`${accountId}|${model}`) ?? { accountId, model, requests: 0, total: 0, noncache: 0 }
    row.requests += num(value.requests)
    row.total += input + cacheRead + output
    row.noncache += input + output
    rows.set(`${accountId}|${model}`, row)
  }
  return rows
}

/** 某个账号×模型在过去若干天的三个口径序列（只取有使用的天）。 */
export function historyOf(ledgerDays, provider, accountId, model, todayKeyValue, days = 14) {
  const out = { total: [], noncache: [], requests: [] }
  for (const key of recentDays(todayKeyValue, days)) {
    const row = usageOf(ledgerDays, key, provider).get(`${accountId}|${model}`)
    if (!row) continue
    if (row.total > 0) {
      out.total.push(row.total)
      out.noncache.push(row.noncache)
    }
    if (row.requests > 0) out.requests.push(row.requests)
  }
  return out
}

export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/** 分位数（线性插值）。样本很少时退化成接近最大值。 */
export function quantile(values, q) {
  if (!Array.isArray(values) || values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0]
  const pos = Math.min(1, Math.max(0, q)) * (sorted.length - 1)
  const low = Math.floor(pos)
  const high = Math.ceil(pos)
  if (low === high) return sorted[low]
  return sorted[low] + (sorted[high] - sorted[low]) * (pos - low)
}

/** 由历史序列给预算；样本不足返回 null（不猜）。基准取高位分位，见 BUDGET_QUANTILE。 */
export function budgetFor(samples, ratio = DEFAULT_RATIO) {
  if (!Array.isArray(samples) || samples.length < MIN_SAMPLES) return null
  const value = quantile(samples, BUDGET_QUANTILE) * ratio
  return value > 0 ? Math.round(value) : null
}

/** 按使用量判定档位。 */
export function classify(used, budget) {
  if (!Number.isFinite(budget) || budget <= 0) return 'unknown'
  const pct = used / budget
  for (const level of LEVELS) if (pct >= level.at) return level.state
  return 'ok'
}

/**
 * 生成一张观察表。不拦截、不打标记，只回答「今天用了多少、离预算还有多远」。
 * 三个口径各算一行，便于看出哪个口径先撞线。
 */
export function report(ledgerDays, { provider, today = dayKey(), ratio = DEFAULT_RATIO, days = 14 } = {}) {
  const rows = []
  for (const row of usageOf(ledgerDays, today, provider).values()) {
    const history = historyOf(ledgerDays, provider, row.accountId, row.model, today, days)
    for (const dimension of DIMENSIONS) {
      const budget = budgetFor(history[dimension], ratio)
      const used = row[dimension]
      rows.push({
        accountId: row.accountId,
        model: row.model,
        dimension,
        used,
        budget,
        pct: budget === null ? null : used / budget,
        state: classify(used, budget),
        samples: history[dimension].length,
        peak: history[dimension].length > 0 ? Math.max(...history[dimension]) : 0,
      })
    }
  }
  rows.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1))
  return rows
}

/** 人读的一行。 */
export function formatRow(row) {
  const pct = row.pct === null ? ' -- ' : `${(row.pct * 100).toFixed(0).padStart(3)}%`
  const budget = row.budget === null ? '样本不足' : String(row.budget)
  const account = row.accountId.replace(/^buddy-/, '')
  return `${row.state.padEnd(7)} ${pct} ${account.padEnd(10)} ${row.model.slice(0, 22).padEnd(23)} ${row.dimension.padEnd(9)} 已用 ${String(Math.round(row.used)).padStart(9)} / 预算 ${budget.padStart(9)}（样本 ${row.samples}，峰值 ${Math.round(row.peak)}）`
}

/* ------------------------------------------------------------------ *
 * 429 现场快照的解释层
 *
 * pack.js 在写入限流标记的那一刻，把该模型当天所有账号的原始记账行原样落一行
 * （budget-429.jsonl）。这里负责把它解释成可比对的结构：自己用了多少、别人用了多少、
 * 自己在哪个维度上排第一。三个维度各自的排名，就是判「上游按什么计」的直接证据。
 * ------------------------------------------------------------------ */

const EMPTY = () => ({ requests: 0, total: 0, noncache: 0, input: 0, cacheRead: 0, output: 0 })

function addBucket(target, bucket) {
  const input = num(bucket.inputTokens)
  const cacheRead = num(bucket.cacheReadTokens)
  const output = num(bucket.outputTokens)
  target.requests += num(bucket.requests)
  target.input += input
  target.cacheRead += cacheRead
  target.output += output
  target.total += input + cacheRead + output
  target.noncache += input + output
}

/** 解释一条快照。返回自己与他人的用量，以及自己在三个维度上的排名（1 = 最高）。 */
export function interpretSnapshot(record) {
  const own = EMPTY()
  const others = {}
  const buckets = record && typeof record.buckets === 'object' && record.buckets !== null ? record.buckets : {}
  const model = typeof record?.model === 'string' ? record.model : ''
  for (const [key, bucket] of Object.entries(buckets)) {
    const parts = String(key).split('|')
    if (parts.length < 4) continue
    // 不信任写入端的过滤：快照文件可能来自旧版本或人工拼接，这里按模型再筛一次。
    if (model !== '' && parts[3] !== model) continue
    const accountId = parts[2]
    if (accountId === record.accountId) addBucket(own, bucket)
    else {
      others[accountId] = others[accountId] ?? EMPTY()
      addBucket(others[accountId], bucket)
    }
  }
  const ranks = {}
  for (const dimension of DIMENSIONS) {
    const all = [own, ...Object.values(others)].map(row => row[dimension])
    const higher = all.filter(value => value > own[dimension]).length
    ranks[dimension] = higher + 1
  }
  const sum = [own, ...Object.values(others)].reduce((acc, row) => acc + row.total, 0)
  return {
    ts: num(record?.ts),
    day: typeof record?.day === 'string' ? record.day : '',
    provider: typeof record?.provider === 'string' ? record.provider : '',
    accountId: typeof record?.accountId === 'string' ? record.accountId : '',
    model: typeof record?.model === 'string' ? record.model : '',
    cooldownMs: num(record?.cooldownMs),
    poolSize: num(record?.poolSize),
    peers: Object.keys(others).length,
    own,
    others,
    ranks,
    share: sum > 0 ? own.total / sum : 0,
  }
}

/** 读 jsonl 快照文件；坏行跳过，不抛。 */
export function parseSnapshots(text) {
  const out = []
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = JSON.parse(line)
      if (record && typeof record === 'object') out.push(record)
    } catch {
      // 半行（写入中断）直接跳过
    }
  }
  return out
}

/** 把多条快照汇总成「哪个维度最可能是触发维度」的计数。 */
export function rankTally(snapshots) {
  const tally = { total: 0, noncache: 0, requests: 0, samples: 0 }
  for (const record of snapshots) {
    const view = interpretSnapshot(record)
    if (view.peers === 0) continue
    tally.samples += 1
    for (const dimension of DIMENSIONS) if (view.ranks[dimension] === 1) tally[dimension] += 1
  }
  return tally
}

/** 人读的一行快照。 */
export function formatSnapshot(snapshot) {
  const account = snapshot.accountId.replace(/^buddy-/, '')
  const rank = DIMENSIONS.map(d => `${d}#${snapshot.ranks[d]}`).join(' ')
  const cool = Math.round(snapshot.cooldownMs / 36e5 * 10) / 10
  return `${account.padEnd(10)} ${snapshot.model.slice(0, 20).padEnd(21)} 锁 ${String(cool).padStart(5)}h  同伴 ${snapshot.peers}  占当日总量 ${(snapshot.share * 100).toFixed(0)}%  ${rank}`
}
