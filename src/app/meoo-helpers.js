import { CLI_HEADERS, apiKeyPath, clearApiKey, createAgentClient, readApiKey, writeApiKey } from '../meoo-web/agent.js'
import { MEEO_WEB_PROVIDER } from '../meoo-web/provider.js'
import { resolveSecret } from '../meoo-web/session.js'

export const MEOO_AK_PREFIX = 'meoo_ak_'
export const MEOO_API_KEY_SCOPES = [
  'user.read', 'project.read', 'project.write', 'credit.read', 'entitlement.read',
  'cloud.read', 'cloud.write', 'cloud.credentials.read',
  'cloud.database.read', 'cloud.database.write', 'cloud.storage.read', 'cloud.storage.write',
  'cloud.function.read', 'cloud.function.write', 'cloud.secret.read', 'cloud.secret.write',
  'agent.read', 'agent.run', 'source.read', 'source.write', 'release.read', 'release.write',
  'cli.compat',
]

export function meooApiKeyState() {
  const key = readApiKey()
  return { has: key !== '', prefix: key === '' ? '' : key.slice(0, 14), length: key.length, path: apiKeyPath() }
}

async function meooApiKeyProjectId(apiKey) {
  const fromEnv = String(process.env.MEOO_PROJECT ?? process.env.MEOO_T27_PROJECT ?? '').trim()
  if (fromEnv !== '') return fromEnv
  let response
  try {
    response = await fetch('https://meoo.com/open/v1/cli-compat/projects', {
      headers: { ...CLI_HEADERS, authorization: `Bearer ${apiKey}`, accept: 'application/json' },
    })
  } catch (error) {
    throw new Error(`连不上秒悟控制面：${String(error?.message ?? error).slice(0, 160)}`)
  }
  const text = await response.text()
  let payload
  try { payload = JSON.parse(text) } catch { payload = undefined }
  if (response.ok !== true) {
    const detail = payload?.detail ?? payload?.message ?? text.slice(0, 160)
    throw new Error(`秒悟开放平台 HTTP ${response.status}：${detail}`)
  }
  if (payload?.success === false) {
    throw new Error(`秒悟开放平台：${payload?.errCode ?? ''} ${payload?.message ?? '请求失败'}`)
  }
  const list = payload?.data?.list ?? payload?.data?.items ?? payload?.items
  if (!Array.isArray(list) || list.length === 0) throw new Error('这个 key 名下没有项目：先去 meoo.com 建一个，A 路才有地方跑')
  const row = list.find(item => item?.status === 'active') ?? list[0]
  const id = String(row?.url_id ?? row?.urlId ?? '').trim()
  if (id === '') throw new Error('秒悟项目列表里没有 url_id，控制面的形状变了')
  return id
}

export async function meooApiKeySet(text) {
  const key = String(text ?? '').trim()
  if (key === '') return { ok: false, error: 'API Key 是空的：把 meoo_ak_ 开头那一串贴进来' }
  if (!key.startsWith(MEOO_AK_PREFIX)) return { ok: false, error: 'API Key 应该以 meoo_ak_ 开头（这是控制面 key，不是项目服务 AK）' }
  let models
  try {
    const projectId = await meooApiKeyProjectId(key)
    const caps = await createAgentClient({ apiKey: key }).capabilities(projectId)
    const rows = Array.isArray(caps?.models) ? caps.models : []
    models = rows
      .map(row => ({ id: String(row?.id ?? ''), name: String(row?.name ?? row?.id ?? '') }))
      .filter(row => row.id !== '')
    if (models.length === 0) return { ok: false, error: '这个 key 能过鉴权，但 capabilities 里一个模型都没有：确认它是控制面 API Key' }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
  }
  try { writeApiKey(key) } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
  }
  return { ok: true, models, ...meooApiKeyState() }
}

export async function meooApiKeyAuto() {
  let secret
  try { secret = resolveSecret() } catch (error) {
    return { ok: false, error: `读不到秒悟登录态：${String(error?.message ?? error).slice(0, 160)}` }
  }
  if (secret === null) return { ok: false, error: '还没有秒悟登录态：先在卡片里登录一次，或点「开登录窗」登一次' }
  if (secret.kind !== 'cookie') return { ok: false, error: '当前凭据是 CLI 令牌，不是网页 cookie；这条路只认 cookie，请在卡片里用登录窗登一次' }
  let key = ''
  try {
    const response = await fetch('https://meoo.com/api/v1/user/api-keys', {
      method: 'POST',
      headers: {
        cookie: secret.value,
        'content-type': 'application/json',
        origin: 'https://meoo.com',
        referer: 'https://meoo.com/',
      },
      body: JSON.stringify({ name: 'get-it-for-free', description: 'DSH 插件用的开放平台 key', scopes: MEOO_API_KEY_SCOPES }),
    })
    const text = await response.text()
    if (response.ok !== true) {
      return { ok: false, error: `建 key 失败 HTTP ${response.status}：${text.slice(0, 200)}（登录态过期就重新登录一次）` }
    }
    let payload
    try { payload = JSON.parse(text) } catch { payload = undefined }
    const value = payload?.data?.key ?? payload?.data?.api_key ?? payload?.data?.apiKey ?? payload?.key ?? ''
    key = typeof value === 'string' ? value.trim() : ''
    if (!key.startsWith(MEOO_AK_PREFIX)) return { ok: false, error: `响应里没有 meoo_ak_ 开头的 key：${text.slice(0, 200)}` }
  } catch (error) {
    return { ok: false, error: `连不上秒悟：${String(error?.message ?? error).slice(0, 200)}` }
  }
  try { writeApiKey(key) } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
  }
  return { ok: true, ...meooApiKeyState() }
}

export function meooApiKeyClear() {
  clearApiKey()
  return { ok: true, ...meooApiKeyState() }
}

const MEOO_DAILY_AMOUNT = 2000
const MEOO_DAILY_RESULTS = new Set(['granted', 'alreadyGranted', 'failed'])

function meooDayKey(when) {
  const pad = value => String(value).padStart(2, '0')
  return `${when.getUTCFullYear()}-${pad(when.getUTCMonth() + 1)}-${pad(when.getUTCDate())}`
}

export function meooToday() {
  return meooDayKey(new Date(Date.now() + 8 * 3600_000))
}

function meooDayOf(stamp) {
  const text = typeof stamp === 'string' ? stamp.trim() : ''
  if (text === '') return ''
  const when = new Date(text)
  if (!Number.isFinite(when.getTime())) return ''
  return meooDayKey(new Date(when.getTime() + 8 * 3600_000))
}

function meooDailyRecord(raw) {
  if (raw === null || typeof raw !== 'object') return null
  if (typeof raw.result !== 'string' || !MEOO_DAILY_RESULTS.has(raw.result)) return null
  const result = raw.result
  const day = typeof raw.day === 'string' ? raw.day.trim() : ''
  return {
    day: result === 'failed' ? '' : day,
    result,
    at: typeof raw.at === 'string' ? raw.at : '',
    error: typeof raw.error === 'string' ? raw.error.trim().slice(0, 200) : '',
  }
}

export async function meooDailyLoginState(meooWeb) {
  const today = meooToday()
  if (typeof meooWeb?.dailyLogin !== 'function') return { supported: false, auto: false, last: null, today }
  let status = {}
  try { status = (await meooWeb.status()) ?? {} } catch { status = {} }
  const daily = status?.dailyLogin !== null && typeof status?.dailyLogin === 'object' ? status.dailyLogin : {}
  const amount = Number(daily?.amount)
  return {
    supported: true,
    auto: daily?.auto === true,
    autoWritable: typeof meooWeb?.setDailyLoginAuto === 'function',
    amount: Number.isFinite(amount) && amount > 0 ? amount : MEOO_DAILY_AMOUNT,
    last: meooDailyRecord(daily?.last ?? null),
    today,
  }
}

export async function meooDailyLoginRun(meooWeb) {
  if (typeof meooWeb?.dailyLogin !== 'function') return { ok: false, unsupported: true }
  const today = meooToday()
  let raw
  try {
    raw = (await meooWeb.dailyLogin()) ?? {}
  } catch (error) {
    const reason = String(error?.message ?? error).slice(0, 200)
    return { ok: false, result: 'failed', error: reason, last: { day: '', result: 'failed', at: '', error: reason }, today, amount: MEOO_DAILY_AMOUNT }
  }
  const ok = raw.ok !== false
  const result = !ok ? 'failed' : raw.granted === true ? 'granted' : 'alreadyGranted'
  const granted = Number(raw.amount)
  const amount = Number.isFinite(granted) && granted > 0 ? granted : MEOO_DAILY_AMOUNT
  const error = !ok ? String(raw.error ?? '').trim().slice(0, 200) || '秒悟没说原因' : ''
  return {
    ok,
    result,
    amount,
    error,
    last: { day: result === 'failed' ? '' : (meooDayOf(raw.at) || today), result, at: typeof raw.at === 'string' ? raw.at : '', error },
    today,
  }
}

export async function meooDailyLoginAuto(meooWeb, enabled) {
  if (typeof meooWeb?.setDailyLoginAuto !== 'function') return { ok: false, unsupported: true }
  try {
    const value = await meooWeb.setDailyLoginAuto(enabled === true)
    return { ok: true, auto: value?.dailyLoginAuto === true, last: meooDailyRecord(value?.last ?? null) }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 200) }
  }
}

export function createMeooWebBridgeFallback() {
  return {
    status: async () => ({
      provider: MEEO_WEB_PROVIDER,
      displayName: '秒悟 · 网页版',
      signedIn: false,
      account: null,
      accounts: [],
      activeAccountId: '',
      models: 0,
      modelNames: [],
      modelList: [],
      disabledModels: [],
      secret: null,
      login: { mode: 'paste' },
      error: '秒悟网页通道未挂载',
    }),
    login: async () => ({ ok: false, stored: false, error: '秒悟网页通道未挂载' }),
    logout: async () => ({ signedIn: false, removed: false }),
    accounts: async () => ({ accounts: [], activeAccountId: '' }),
    credits: async () => ({ accounts: [], activeAccountId: '' }),
    accountCreate: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    accountUse: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    accountUpdate: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    accountRemove: async () => ({ ok: false, error: '秒悟网页通道未挂载', accounts: [], activeAccountId: '' }),
    models: async () => ({ models: [] }),
    refresh: async () => [],
    test: async () => ({ ok: false, ms: 0, message: '秒悟网页通道未挂载', models: 0 }),
    setModelDisabled: () => ({ disabledModels: [] }),
    setAllModelsDisabled: () => ({ disabledModels: [] }),
    loginWindow: async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    loginWindowAvailable: () => ({ available: false, staging: '' }),
    'apikey.status': async () => ({ has: false, prefix: '', length: 0, path: '', error: '秒悟网页通道未挂载' }),
    'apikey.set': async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    'apikey.clear': async () => ({ ok: false, has: false, prefix: '', length: 0, path: '', error: '秒悟网页通道未挂载' }),
    'apikey.auto': async () => ({ ok: false, error: '秒悟网页通道未挂载' }),
    'dailyLogin.state': async () => ({ supported: false, auto: false, last: null, today: meooToday() }),
    'dailyLogin.run': async () => ({ ok: false, unsupported: true }),
    'dailyLogin.auto': async () => ({ ok: false, unsupported: true }),
  }
}
