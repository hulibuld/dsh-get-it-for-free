// 页面拿不到浏览器登录 cookie（0.3.x 的 /api 走 required 鉴权，插件无法复用），
// 所以插件自己发一把进程内 token：宿主启动时生成一次，随页面注入，页面每次请求带上。
// 只读路由用它换掉"完全没有鉴权"，写路由照旧走宿主 required。

import crypto from 'node:crypto'

const TOKEN_BYTES = 32

// 每次进程启动换一把。不落盘：落盘就等于把凭据写在用户目录里，
// 而它的生命周期本来就只应该等于这个宿主进程。
let current = ''

export function launchToken() {
  if (current === '') current = crypto.randomBytes(TOKEN_BYTES).toString('base64url')
  return current
}

export function rotateLaunchToken() {
  current = crypto.randomBytes(TOKEN_BYTES).toString('base64url')
  return current
}

// 定长比较，避免按前缀猜。长度不同直接 false，timingSafeEqual 不接受不等长。
export function tokenMatches(presented) {
  const expected = launchToken()
  const actual = typeof presented === 'string' ? presented.trim() : ''
  if (actual === '') return false
  const a = Buffer.from(actual, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}
