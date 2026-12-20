#!/usr/bin/env node
/**
 * abort 回调不许抛（t46，离线）。
 *
 * 现场（2026-11-28 13:28 闪退）：
 *   dsh: fatal load failure: DOMException [AbortError]: This operation was aborted
 *     at signal.addEventListener.once (…/src/qwenwork/provider.js:529:62)
 *     at runAbort / abortSignal / AbortController.abort
 *     at ServerResponse.onClose (…/vendor/channel-pack/pack.js:66987:47)
 *
 * 链路：客户端关掉页面 → pack 的 `onClose` 调 `controller.abort()` → abort 事件派发 →
 * qwenwork 注册的 `() => controller.abort()` 在派发过程中抛了 DOMException →
 * 宿主把它当作未捕获异常 → process.exit。
 *
 * 这条探针做两件事：
 *   ① 静态断言四处裸写法（qwenwork ×2、doubao、pack onClose）都已包 try/catch；
 *   ② 行为断言：用会在 abort 时抛的假 controller 复刻同一条链，证明「包了就不冒泡、
 *      不包就会冒到 dispatchEvent 外面」。
 */
import { readFileSync } from 'node:fs'

const root = new URL('../../', import.meta.url).pathname
const read = rel => readFileSync(root + rel, 'utf8')

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `：${detail}` : ''}`)
  if (!ok) failed += 1
}

/* ① 静态 */
const qwen = read('src/qwenwork/provider.js')
check('qwenwork 的 abort 转发已包 try/catch',
  /signal\.addEventListener\('abort', \(\) => \{ try \{ controller\.abort\(\) \} catch/.test(qwen))
check('qwenwork 不再有裸 `() => controller.abort()`',
  !/addEventListener\('abort', \(\) => controller\.abort\(\)/.test(qwen))
check('qwenwork 的 signal.aborted 分支也包了',
  /if \(signal\.aborted === true\) \{ try \{ controller\.abort\(\) \} catch/.test(qwen))

const doubao = read('src/doubao/client.js')
check('doubao 的 abort 转发已包 try/catch',
  /addEventListener\('abort', \(\) => \{ try \{ controller\.abort\(\) \} catch/.test(doubao))

const pack = read('vendor/channel-pack/pack.js')
check('pack 的 onClose 已包 try/catch',
  /const onClose = \(\) => \{[\s\S]{0,400}?try \{\s*controller\.abort\(\);\s*\} catch/.test(pack))

/* ② 行为：复刻派发链 */
/**
 * 复刻派发链。
 *
 * 关键事实（Node 26 实测）：事件监听器里抛异常**不会**同步冒到 `dispatchEvent` 的
 * 调用处，而是转成 `uncaughtException`。宿主装了那层 handler 然后 `process.exit(1)`
 * —— 崩溃日志里 `dsh: fatal load failure: DOMException [AbortError]` 就是这么来的。
 * 所以判据要盯 uncaughtException，不能盯 try/catch 外面。
 */
async function scenario(guarded) {
  const outer = new AbortController()
  const inner = {
    abort() { throw new Error('下游 shim 在 abort 时抛了') },
  }
  outer.signal.addEventListener('abort', () => {
    if (guarded) { try { inner.abort() } catch { /* 已经断了 */ } } else { inner.abort() }
  }, { once: true })

  let escaped = null
  const handler = error => { escaped = error }
  process.once('uncaughtException', handler)
  try {
    outer.abort()
    await new Promise(resolve => setImmediate(resolve))
  } catch (error) {
    escaped = error
  } finally {
    process.removeListener('uncaughtException', handler)
  }
  return escaped
}

const bare = await scenario(false)
const guarded = await scenario(true)
check('不包时异常会转成 uncaughtException（复现宿主 exit 的那条路）', bare !== null, String(bare?.message ?? ''))
check('包了以后不会产生 uncaughtException', guarded === null)

console.log(failed === 0 ? '\n→ 全部通过' : `\n→ ${failed} 条不符`)
process.exit(failed === 0 ? 0 : 1)
