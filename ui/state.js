export const NS = 'settings.getItForFree'
export const inject = ['slots', 'locale', 'modelDirectories']

// 非根路径宿主或非常规 base 时退回根路径原值
export const API = (() => {
  try { return new URL('api/get-it-for-free', document.baseURI).pathname } catch { return '/api/get-it-for-free' }
})()

// 0.3.x 的 /api 整片要求浏览器登录，只读接口改由插件自己发的 token 把门。
// 第一次请求前先去 /handshake 取一把，之后所有请求带上；失败就退回不带，
// 让后端按 401 处理，不至于整块面板卡住。
let apiToken
let tokenAt = 0
const TOKEN_RETRY_MS = 5_000

export function resetApiToken() {
  apiToken = undefined
}

export async function ensureToken() {
  // 拿不到 token 不能一劳永逸地缓存空串：插件热重载后旧 token 会失效，
  // 那一轮失败过一次，页面就再也不会重试。
  if (apiToken !== undefined && (apiToken !== '' || Date.now() - tokenAt < TOKEN_RETRY_MS)) return apiToken
  tokenAt = Date.now()
  try {
    const response = await fetch(`${API}/handshake`, { redirect: 'error', cache: 'no-store' })
    if (!response.ok) return (apiToken = '')
    const payload = await response.json()
    apiToken = typeof payload?.token === 'string' ? payload.token : ''
  } catch {
    apiToken = ''
  }
  return apiToken
}

function kilo(value) {
  const n = Math.round(Number(value) || 0)
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}K`
  return String(n)
}
function ago(ts, locale) {
  if (!ts) return '—'
  const seconds = Math.max(1, Math.round((Date.now() - ts) / 1000))
  const zh = String(locale ?? '').toLowerCase().startsWith('zh')
  if (seconds < 60) return zh ? `${seconds} 秒前` : `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`
  return zh ? `${Math.round(hours / 24)} 天前` : `${Math.round(hours / 24)}d ago`
}
export { kilo, ago }
