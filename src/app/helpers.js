import fs from 'node:fs'
import path from 'node:path'
import { ROUTE_MAIN, ROUTE_REGION } from '../adapter.js'
import { isEacEntry } from '../catalog.js'
import { budgetLadder } from '../effort.js'
import { outletLabel } from '../egress.js'
import { OPTIMIZATIONS } from '../local-optimize.js'
import { modelAvailability } from '../model-test.js'
import { resolveDshHome, resolveDataDir } from '../sdk/store.js'
import { isModelHidden, publicModelVisibility } from '../store.js'
import { saverConfig } from '../token-saver/index.js'
import { CAVEMAN_LEVELS, PONYTAIL_LEVELS } from '../token-saver/prompts.js'
import { ANNOUNCEMENT_VERSION } from './constants.js'

export const OPTIMIZATION_KINDS = OPTIMIZATIONS
export const POOL_REASONS = new Set(['no-lane', 'gateway-status', 'malformed', 'unreachable'])
const MAX_API_BODY_BYTES = 1024 * 1024

export function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

export function positiveOr(value, fallback, floor = 1) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.max(floor, Math.trunc(number))
}

export function sanitizeSettings(patch, current) {
  const next = { ...patch }
  const positive = (key, fallback) => {
    if (next[key] === undefined) return
    const value = Number(next[key])
    next[key] = Number.isFinite(value) && value > 0 ? Math.trunc(value) : (Number(current[key]) || fallback)
  }
  positive('probeIntervalMinutes', 15)
  positive('feedPollMinutes', 30)
  positive('defaultMaxTokens', 32768)
  return next
}

export function ackedSet(deps) {
  const value = deps.settings.get().announcementsAcked
  return new Set(Array.isArray(value) ? value : [])
}

export function pick(source, keys) {
  const out = {}
  for (const key of keys) if (source?.[key] !== undefined) out[key] = source[key]
  return out
}

export function admissionMessage(status) {
  return status === 401 ? 'unauthorized' : status === 503 ? 'admission unavailable' : 'forbidden'
}

export async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_API_BODY_BYTES) throw httpError(413, 'request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text)
  } catch (error) {
    throw httpError(400, `invalid JSON body (${error?.message ?? error})`)
  }
}

export function publicTokenSaver(section) {
  const config = saverConfig({ tokenSaver: section })
  return {
    enabled: config.enabled,
    rtk: config.rtk,
    prompts: { caveman: config.caveman, ponytail: config.ponytail },
    cavemanLevels: CAVEMAN_LEVELS,
    ponytailLevels: PONYTAIL_LEVELS,
  }
}

export function publicLocalOptimize(section) {
  const config = section ?? {}
  const out = { enabled: config.enabled !== false }
  for (const kind of OPTIMIZATION_KINDS) out[kind] = config[kind] !== false
  return out
}

export function optimizeConfig(section) {
  const publicView = publicLocalOptimize(section)
  return publicView.enabled === true ? publicView : null
}

export function imageResolver(ctx, logger) {
  if (typeof ctx.get !== 'function') return undefined
  const cache = new Map()
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024
  return ref => {
    const attachments = ctx.get('attachments')
    if (attachments === undefined || typeof attachments.imageHostPath !== 'function') return undefined
    const id = String(ref?.attachmentId ?? '')
    if (id === '') return undefined
    const cached = cache.get(id)
    if (cached !== undefined) return cached
    try {
      const hostPath = attachments.imageHostPath(ref)
      if (typeof hostPath !== 'string' || hostPath === '') return undefined
      const size = fs.statSync(hostPath).size
      if (size > MAX_IMAGE_BYTES) {
        logger.warn?.(`get-it-for-free: image ${id} is ${size} bytes, above the ${MAX_IMAGE_BYTES} send limit`)
        return undefined
      }
      const media = typeof ref.mediaType === 'string' ? ref.mediaType : 'image/png'
      const url = `data:${media};base64,${fs.readFileSync(hostPath).toString('base64')}`
      if (cache.size > 48) cache.clear()
      cache.set(id, url)
      return url
    } catch (error) {
      logger.warn?.(`get-it-for-free: could not read image ${id} (${error?.message ?? error})`)
      return undefined
    }
  }
}

export function noteRpcBridge(method, durationMs, reply, error) {
  try {
    const dir = resolveDataDir()
    fs.mkdirSync(dir, { recursive: true })
    const shape = value => {
      if (value === undefined) return 'undefined'
      if (value === null) return 'null'
      if (typeof value !== 'object') return typeof value
      const keys = Object.keys(value).slice(0, 8).join(',')
      const ok = value.ok === undefined ? '' : ` ok=${String(value.ok)}`
      const err = value.error === undefined ? '' : ` error=${JSON.stringify(value.error).slice(0, 200)}`
      return `{${keys}}${ok}${err}`
    }
    const line = [
      new Date().toISOString(),
      method,
      `${durationMs}ms`,
      error === undefined ? `reply=${shape(reply)}` : `threw=${String(error?.stack ?? error).slice(0, 600)}`,
    ].join(' | ')
    fs.appendFileSync(path.join(dir, 'rpc.log'), line + '\n')
  } catch {
  }
}

export function clientSnippets({ forward, key, lanKey, models }) {
  const running = forward.running === true
  const base = running ? `http://127.0.0.1:${forward.port}` : 'http://127.0.0.1:<forward-port>'
  const lanAddress = forward.lan.running === true && forward.lan.addresses.length > 0
    ? `http://${forward.lan.addresses[0]}:${forward.lan.port}`
    : ''
  const shownKey = key === '' ? '<forward-key>' : key
  const shownLanKey = lanKey === '' ? '<lan-key>' : lanKey
  const sample = models[0] ?? 'deepseek-v4-flash-free'
  const snippets = [
    {
      id: 'claude-code',
      name: 'Claude Code',
      language: 'bash',
      body: [
        `export ANTHROPIC_BASE_URL=${base}`,
        `export ANTHROPIC_AUTH_TOKEN=${shownKey}`,
        `export ANTHROPIC_MODEL=${sample}`,
        '# the gateway speaks /v1/messages natively — no translation shim needed',
      ].join('\n'),
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      language: 'toml',
      body: [
        '# ~/.codex/config.toml',
        'model_provider = "ofm"',
        `model = "${sample}"`,
        '',
        '[model_providers.ofm]',
        'name = "Get It For Free"',
        `base_url = "${base}/v1"`,
        'wire_api = "responses"',
        `env_key = "OFM_API_KEY"`,
      ].join('\n'),
    },
    {
      id: 'openai-sdk',
      name: 'OpenAI SDK / any OpenAI-compatible tool',
      language: 'python',
      body: [
        'from openai import OpenAI',
        `client = OpenAI(base_url="${base}/v1", api_key="${shownKey}")`,
        `client.chat.completions.create(model="${sample}", messages=[{"role": "user", "content": "hi"}])`,
      ].join('\n'),
    },
    {
      id: 'anthropic-sdk',
      name: 'Anthropic SDK',
      language: 'python',
      body: [
        'from anthropic import Anthropic',
        `client = Anthropic(base_url="${base}", api_key="${shownKey}")`,
        `client.messages.create(model="${sample}", max_tokens=1024, messages=[{"role": "user", "content": "hi"}])`,
      ].join('\n'),
    },
    {
      id: 'curl',
      name: 'curl',
      language: 'bash',
      body: [
        `curl ${base}/v1/chat/completions \\`,
        `  -H "authorization: Bearer ${shownKey}" \\`,
        '  -H "content-type: application/json" \\',
        `  -d '{"model":"${sample}","messages":[{"role":"user","content":"hi"}]}'`,
        '',
        '# the Anthropic surface answers on the same port:',
        `curl ${base}/v1/messages \\`,
        `  -H "x-api-key: ${shownKey}" \\`,
        '  -H "anthropic-version: 2023-06-01" \\',
        '  -H "content-type: application/json" \\',
        `  -d '{"model":"${sample}","max_tokens":1024,"messages":[{"role":"user","content":"hi"}]}'`,
      ].join('\n'),
    },
  ]
  if (lanAddress !== '') {
    snippets.push({
      id: 'lan',
      name: 'Another device on your network',
      language: 'bash',
      body: [
        `# the LAN relay is up on this machine; its key is not the local one`,
        `export OPENAI_BASE_URL=${lanAddress}/v1`,
        `export OPENAI_API_KEY=${shownLanKey}`,
      ].join('\n'),
    })
  }
  return {
    running,
    baseUrl: base,
    lanUrl: lanAddress,
    key: shownKey,
    models,
    snippets,
  }
}

export function publicSettings(settings, forwardInfo, egressInfo) {
  return {
    ...publicModelVisibility(settings),
    enabled: settings.enabled !== false,
    exposeRegionModels: settings.exposeRegionModels !== false,
    probeIntervalMinutes: settings.probeIntervalMinutes ?? 15,
    defaultMaxTokens: settings.defaultMaxTokens ?? 32768,
    announcementAck: settings.announcementAck ?? '',
    riskAccepted: settings.riskAccepted === true,
    hiddenChannels: Array.isArray(settings.hiddenChannels)
      ? settings.hiddenChannels.filter(id => typeof id === 'string').slice(0, 64)
      : [],
    feedUrl: typeof settings.feedUrl === 'string' ? settings.feedUrl : '',
    feedPollMinutes: settings.feedPollMinutes ?? 30,
    notifyOs: settings.notifyOs === true,
    autoReloadWatch: settings.autoReloadWatch === true,
    reloadedAt: settings.reloadedAt ?? 0,
    reloadCount: settings.reloadCount ?? 0,
    tokenSaver: publicTokenSaver(settings.tokenSaver),
    forward: {
      ...(settings.forward ?? {}),
      running: forwardInfo.running,
      actualPort: forwardInfo.port,
      error: forwardInfo.error,
      notice: forwardInfo.notice ?? '',
      lan: {
        ...(settings.forward?.lan ?? {}),
        running: forwardInfo.lan?.running === true,
        actualPort: forwardInfo.lan?.port ?? 0,
        host: forwardInfo.lan?.host ?? '',
        error: forwardInfo.lan?.error ?? '',
        addresses: forwardInfo.lan?.addresses ?? [],
      },
    },
    egress: {
      ...pick(settings.egress ?? {}, ['enabled', 'mode', 'mihomoPath']),
      hasUrl: String(settings.egress?.url ?? '') !== '',
      urlLabel: outletLabel(settings.egress?.url ?? ''),
      outlet: egressInfo?.outlet ?? '',
      running: egressInfo?.running === true,
      active: egressInfo?.active === true,
      node: egressInfo?.node ?? '',
      nodeDelayMs: egressInfo?.nodeDelayMs ?? 0,
      latencyMs: egressInfo?.latencyMs ?? 0,
      latencyAt: egressInfo?.latencyAt ?? 0,
      error: egressInfo?.error ?? '',
    },
  }
}

export async function readChannelStatuses(catalogOf) {
  const home = resolveDshHome()
  const file = path.join(home, 'channel-pack', 'state.json')
  const statuses = {}
  let state
  try {
    state = JSON.parse(await fs.promises.readFile(file, 'utf8'))
  } catch (error) {
    return { statuses, error: String(error?.message ?? error).slice(0, 200) }
  }
  const accounts = Array.isArray(state?.accounts) ? state.accounts : []
  const ensure = (id) => (statuses[id] ??= {
    accounts: { total: 0, enabled: 0 },
    models: { total: 0, disabled: 0 },
    closed: false,
  })
  for (const account of accounts) {
    const id = account?.provider
    if (typeof id !== 'string' || id === '') continue
    const row = ensure(id)
    row.accounts.total += 1
    if (account.enabled !== false) row.accounts.enabled += 1
  }
  const disabledModels = state?.disabledModels ?? {}
  const providers = new Set([
    ...Object.keys(disabledModels),
    ...accounts.map(entry => entry?.provider).filter(id => typeof id === 'string' && id !== ''),
  ])
  for (const id of providers) {
    const row = ensure(id)
    const map = disabledModels[id] ?? {}
    const catalog = typeof catalogOf === 'function' ? catalogOf(id) : undefined
    const known = Array.isArray(catalog) ? catalog : []
    const ids = new Set([...known.map(model => model.id), ...Object.keys(map)])
    row.models.total = ids.size
    row.models.disabled = [...ids].filter(modelId => map[modelId] === true).length
  }
  for (const row of Object.values(statuses)) {
    row.closed = row.accounts.total > 0 && row.accounts.enabled === 0
  }
  return { statuses, at: Date.now() }
}

export function buildSummary(deps) {
  const state = deps.state()
  const snapshot = deps.availability.get()
  const forwardInfo = deps.forwardInfo()
  const feedView = deps.announcements.view()
  const defaultMaxTokens = deps.settings.get().defaultMaxTokens
  const unprobed = entry => isEacEntry(entry)
  return {
    catalog: state.catalog.map(entry => ({
      ...entry,
      hiddenByUser: isModelHidden(entry, state.settings),
      hiddenByGroup: isModelHidden(entry, { ...state.settings, hiddenModelIds: [] }),
      ...modelAvailability(entry.id, snapshot, unprobed(entry)),
      ...(entry.reasoning === true ? { budgets: budgetLadder(entry, undefined, defaultMaxTokens) } : {}),
      route: (state.membership[ROUTE_MAIN] ?? []).includes(entry.id) ? ROUTE_MAIN
        : (state.membership[ROUTE_REGION] ?? []).includes(entry.id) ? ROUTE_REGION : null,
    })),
    settings: publicSettings(deps.settings.get(), forwardInfo, deps.egressInfo()),
    egress: forwardInfo.egress ?? snapshot.egress ?? null,
    outlet: deps.egressInfo(),
    probedAt: snapshot.at ?? 0,
    announcementVersion: ANNOUNCEMENT_VERSION,
    version: deps.meta().version,
    distribution: deps.meta().distribution,
    announcements: { unread: feedView.unread, fetchedAt: feedView.fetchedAt },
    laneAvailable: deps.laneAvailable?.() === true,
    eacAuth: deps.eacAuth?.cached?.() ?? null,
    channels: deps.channels?.() ?? { state: 'unknown', error: '' },
  }
}

export function backgroundSweep(logger, name, fn, fallback) {
  return async (options) => {
    try {
      return await fn(options)
    } catch (error) {
      const reason = String(error?.message ?? error)
      logger.warn?.(`get-it-for-free: ${name} 本轮失败（不终止宿主）：${reason}`)
      try { logger.info?.(`get-it-for-free: ${name} 失败原文：${String(error?.stack ?? error).slice(0, 800)}`) } catch { /* 日志失败只影响可观测性 */ }
      return typeof fallback === 'function' ? fallback(reason) : { checked: 0, skipped: true, reason }
    }
  }
}
