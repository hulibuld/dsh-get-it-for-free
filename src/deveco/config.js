// DevEco Code（华为 CodeGenie）通道的端点与静态兜底。
//
// 这条通道是 OpenAI 兼容的 chat/completions，但上游对请求形状有若干硬要求，
// 都在 normalize.js 里整形，这里只放「对谁说话」和「拉不到目录时说什么」。

export const DEVECO_PROVIDER = 'deveco'

export const DEVECO_DISPLAY_NAME = 'DevEco Code'

export const DEVECO_ORIGIN = 'https://cn.devecostudio.huawei.com'

const CHAT_PREFIX = '/sse/codeGenie/maas/v2'

export const ENDPOINTS = Object.freeze({
  chat: `${DEVECO_ORIGIN}${CHAT_PREFIX}/chat/completions`,
  exitQueue: `${DEVECO_ORIGIN}/sse/codeGenie/exitSessionQueue`,
  modelConfig: `${DEVECO_ORIGIN}/codeGenie/modelConfig`,
  tempTokenCheck: `${DEVECO_ORIGIN}/authrouter/auth/api/temptoken/check`,
  jwtCheck: `${DEVECO_ORIGIN}/authrouter/auth/api/jwToken/check`,
  loginPage: `${DEVECO_ORIGIN}/console/DevEcoIDE/apply`,
  loginSuccess: `${DEVECO_ORIGIN}/console/DevEcoCode/loginSuccess`,
  loginFailed: `${DEVECO_ORIGIN}/console/DevEcoCode/loginFailed`,
})

// 登录页只认这些回环端口里的空闲一个；第一个是首选。
export const CALLBACK_PORTS = Object.freeze([10101, 34567, 34568, 34569, 34570])

export const DEVECO_APP_ID = '1008'

// 客户端标识：上游按这个字符串判「是不是自家 IDE」，缺了会被拒。
export const CLIENT_TAG = 'deveco-code@1.5.0'

export const CLIENT_VERSION = '1.5.0'

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 上游 access token 有效期 30 分钟。
export const ACCESS_TOKEN_TTL_MS = 30 * 60 * 1000

// 一次回调最多等 10 分钟，超时按取消处理。
export const LOGIN_TIMEOUT_MS = 10 * 60 * 1000

// 刷新失败后的冷却：连续 401 会把账号打成风控，失败一次就先停手。
export const REFRESH_COOLDOWN_MS = 30_000

// 目录拉取失败时用这张表：宁可少几个模型，也不要让选择器空着。
export const FALLBACK_MODELS = Object.freeze([
  {
    id: 'GLM-5.3',
    name: 'GLM-5.3（DevEco）',
    contextWindow: 170_000,
    maxTokens: 32_000,
    vision: false,
    reasoning: true,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'GLM-5.1',
    name: 'GLM-5.1（DevEco）',
    contextWindow: 170_000,
    maxTokens: 32_000,
    vision: false,
    reasoning: true,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'DeepSeek-V4.1-Flash-1017',
    name: 'DeepSeek V4.1 Flash（DevEco）',
    contextWindow: 1_048_576,
    maxTokens: 32_000,
    vision: false,
    reasoning: true,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high',
  },
])

// 看图用的旁路模型：文本模型收到带图的请求时改走它。
export const VISION_FALLBACK_MODEL = 'Qwen3_5_397B_A17B_w8a8_single'

export const DEFAULT_CONTEXT_WINDOW = 32_768

export const DEFAULT_MAX_TOKENS = 8_192

export const MAX_CONCURRENCY = 1

export const MAX_QUEUE = 3

// 上游只在陆地区域提供服务，欧洲时区一律先拦。
const EUROPEAN_TIMEZONE_PREFIX = 'Europe/'

const EUROPEAN_TIMEZONES = new Set([
  'Atlantic/Azores', 'Atlantic/Canary', 'Atlantic/Faroe', 'Atlantic/Faeroe',
  'Atlantic/Madeira', 'Atlantic/Reykjavik', 'Arctic/Longyearbyen', 'Atlantic/Jan_Mayen',
  'Africa/Ceuta', 'Asia/Nicosia', 'Asia/Famagusta', 'America/Cayenne', 'America/Guadeloupe',
  'America/Marigot', 'America/Martinique', 'America/Miquelon', 'America/St_Barthelemy',
  'Indian/Kerguelen', 'Indian/Mayotte', 'Indian/Reunion', 'Pacific/Gambier', 'Pacific/Marquesas',
  'Pacific/Noumea', 'Pacific/Tahiti', 'Pacific/Wallis', 'Antarctica/DumontDUrville',
  'America/Danmarkshavn', 'America/Nuuk', 'America/Godthab', 'America/Scoresbysund',
  'America/Thule', 'America/Aruba', 'America/Curacao', 'America/Kralendijk',
  'America/Lower_Princes', 'America/Anguilla', 'America/Cayman', 'America/Grand_Turk',
  'America/Montserrat', 'America/Tortola', 'Atlantic/Bermuda', 'Atlantic/South_Georgia',
  'Atlantic/Stanley', 'Atlantic/St_Helena', 'Indian/Chagos', 'Pacific/Pitcairn',
  'Antarctica/Rothera', 'Antarctica/Troll', 'Asia/Yerevan', 'Asia/Baku', 'Asia/Tbilisi',
  'Asia/Almaty', 'Asia/Aqtau', 'Asia/Aqtobe', 'Asia/Atyrau', 'Asia/Oral', 'Asia/Qostanay',
  'Asia/Qyzylorda', 'Asia/Anadyr', 'Asia/Barnaul', 'Asia/Chita', 'Asia/Irkutsk',
  'Asia/Kamchatka', 'Asia/Khandyga', 'Asia/Krasnoyarsk', 'Asia/Magadan', 'Asia/Novokuznetsk',
  'Asia/Novosibirsk', 'Asia/Omsk', 'Asia/Sakhalin', 'Asia/Srednekolymsk', 'Asia/Tomsk',
  'Asia/Ust-Nera', 'Asia/Vladivostok', 'Asia/Yakutsk', 'Asia/Yekaterinburg',
  'CET', 'EET', 'WET', 'MET', 'GB', 'GB-Eire', 'Eire', 'Iceland', 'Poland', 'Portugal',
  'Turkey', 'Asia/Istanbul', 'W-SU',
])

export function isEuropeanTimezone(timezone) {
  if (typeof timezone !== 'string' || timezone === '') return false
  return timezone.startsWith(EUROPEAN_TIMEZONE_PREFIX) || EUROPEAN_TIMEZONES.has(timezone)
}

export function currentTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

export function regionBlocked() {
  return isEuropeanTimezone(currentTimezone())
}

export const REGION_MESSAGE = 'DevEco Code 只在陆地区域提供服务：这台机器的时区在服务区之外，请求发出前就被拦下了。'

export const REGION_ACCOUNT_MESSAGE = 'DevEco Code 只支持中国区账号：当前登录的账号不是中国区。'

export const OVER_LIMIT_HINT = 'DevEco 把这次请求判为超长。GLM 系列在这条通道上按 170,000 上下文 / 32,000 输出算，把历史压短再试。'

const OVER_LIMIT_PATTERNS = [/OverLimitRequestBody/i, /prompt length/i, /maximum input length/i, /context length/i, /too many tokens/i]

export function looksOverLimit(status, text) {
  if (status !== 400 && status !== 413) return false
  return OVER_LIMIT_PATTERNS.some(pattern => pattern.test(String(text ?? '')))
}
