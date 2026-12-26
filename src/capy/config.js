export const CAPY_PROVIDER = 'capy'
export const CAPY_DISPLAY_NAME = 'Capy'

export const ALLOW_COUNTRIES = new Set(['US', 'CA', 'GB', 'AU', 'NZ', 'IE'])

export const CAPY_APP_HOST = 'capy.ai'
export const CAPY_CLERK_HOST = 'clerk.capy.ai'
export const CAPY_ORIGIN = `https://${CAPY_APP_HOST}`
export const CAPY_CLERK_ORIGIN = `https://${CAPY_CLERK_HOST}`

export const CAPY_TIMEOUTS = {
  requestMs: 30_000,
  delayTestMs: 5_000,
  countryProbeMs: 8_000,
  turnPollInitialMs: 600,
  turnPollMaxMs: 1_000,
  turnMaxMs: 180_000,
  cleanupMs: 5_000,
  loginTimeoutMs: 5 * 60_000,
}

export const CAPY_CACHE_TTL = {
  catalogMs: 8 * 60_000,
  projectMs: 15 * 60_000,
  nodesMs: 10 * 60_000,
  jwtMarginMs: 20_000,
  nodeErrorCooldownMs: 10 * 60_000,
  geoRejectCooldownMs: 60 * 60_000,
}

export const CAPY_LIMITS = {
  maxPromptChars: 120_000,
  maxToolSchemaChars: 32_000,
  maxConcurrency: 1,
  delayConcurrency: 6,
  countryProbeTopK: 8,
}

export const META_NOISE_RE = /剩余流量|套餐到期|官网|重置|Expire|Traffic|Subscribe|群组|频道|距离下次/i

export const EXCLUDED_REGION_RE = new RegExp(
  [
    '🇭🇰|香港|Hong\\s*Kong',
    '🇸🇬|新加坡|狮城|Singapore',
    '🇯🇵|日本|东京|大阪|Japan|Tokyo|Osaka',
    '🇹🇼|台湾|台北|Taiwan',
    '🇰🇷|韩国|首尔|Korea|Seoul',
    '🇵🇭|菲律宾|马尼拉|Philippines',
    '🇻🇳|越南|Vietnam',
    '🇹🇭|泰国|Thailand',
    '🇲🇾|马来西亚|Malaysia',
    '🇮🇳|印度|India',
    '🇮🇩|印尼|Indonesia',
    '🇩🇪|德国|法兰克福|Germany',
    '🇫🇷|法国|巴黎|France',
    '🇳🇱|荷兰|阿姆斯特丹|Netherlands',
    '🇷🇺|俄罗斯|Russia',
    '🇹🇷|土耳其|Turkey',
    '🇦🇷|阿根廷|Argentina',
    '🇧🇷|巴西|Brazil',
    '🇦🇪|阿联酋|迪拜|Dubai',
    '🇨🇭|瑞士|Switzerland',
    '🇮🇹|意大利|Italy',
    '🇪🇸|西班牙|Spain',
    '🇵🇱|波兰|Poland',
    '🇺🇦|乌克兰|Ukraine',
  ].join('|'),
  'i',
)

// Strict uppercase 2-letter ISO codes to avoid matching English words ("in", "id") or lowercase tokens.
export const EXCLUDED_CODE_RE = /(?<![A-Za-z])(?:HK|SG|JP|TW|KR|PH|VN|TH|MY|IN|ID|DE|FR|NL|RU|TR|AR|BR|AE|CH|IT|ES|PL|UA)(?![A-Za-z])/

export const PRIORITY_REGION_RE = new RegExp(
  [
    '🇺🇸|美国|美西|美东|洛杉矶|硅谷|圣何塞|西雅图|纽约|芝加哥|达拉斯|United\\s*States|USA',
    '🇨🇦|加拿大|多伦多|温哥华|蒙特利尔|Canada',
    '🇬🇧|英国|伦敦|United\\s*Kingdom',
    '🇦🇺|澳大利亚|澳洲|悉尼|墨尔本|Australia',
    '🇳🇿|新西兰|奥克兰|New\\s*Zealand',
    '🇮🇪|爱尔兰|都柏林|Ireland',
  ].join('|'),
  'i',
)

export const PRIORITY_CODE_RE = /(?<![A-Za-z])(?:US|USA|CA|UK|GB|AU|NZ|IE)(?![A-Za-z])/

export { redactSecrets } from '../sdk/redact.js'
