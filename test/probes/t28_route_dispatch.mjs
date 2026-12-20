#!/usr/bin/env node
/**
 * 双通道分派探针（t28，离线为主 / 不花钱）。
 *
 * 用户 2026-11-25 的分工：**Kimi / GLM 走网页 cookie（B），其余走开放平台 Agent API（A）**。
 * 这条探针只查「模型 → 哪条路」这一步，不真发对话、不扣积分：
 *
 *   ① `pickRoute` 对三个代表性 id 的裁决（kimi-k3 / glm-5.3-flash / qwen3.8-flash）；
 *   ② 没有 API Key 时一律回落 B 路（A 路不能凭空存在）；
 *   ③ `--live`：问一次真实目录，核对 provider 给每个模型标的 route 与 `pickRoute` 一致。
 *
 * 用法：
 *   node scripts/probes/t28_route_dispatch.mjs          # 只跑离线断言
 *   node scripts/probes/t28_route_dispatch.mjs --live   # 再核对一遍真实目录（一次 GET）
 */
import { pickRoute, readApiKey } from '../../src/meoo-web/agent.js'

let failures = 0
const check = (name, actual, expected) => {
  const ok = actual === expected
  if (!ok) failures += 1
  console.log(`${ok ? '✓' : '✗'} ${name}：${actual}${ok ? '' : `（期望 ${expected}）`}`)
}

/* ── ① 有 key 时的分派 ─────────────────────────────────────────────── */

console.log('======== ① 有 API Key 时的分派 ========')
check("pickRoute('kimi-k3', true)", pickRoute('kimi-k3', true), 'cookie')
check("pickRoute('glm-5.3-flash', true)", pickRoute('glm-5.3-flash', true), 'cookie')
check("pickRoute('qwen3.8-flash', true)", pickRoute('qwen3.8-flash', true), 'agent')

/* 开放平台侧的 id 形状也得分对：它是同一批模型的另一个写法。 */
console.log('-------- 开放平台侧 id 形状 --------')
check("pickRoute('moonshot/kimi-k3', true)", pickRoute('moonshot/kimi-k3', true), 'cookie')
check("pickRoute('bigmodel/glm-5.3', true)", pickRoute('bigmodel/glm-5.3', true), 'cookie')
check("pickRoute('MiniMax/MiniMax-M3.1-Flash', true)", pickRoute('MiniMax/MiniMax-M3.1-Flash', true), 'cookie')
check("pickRoute('qwen4-max', true)", pickRoute('qwen4-max', true), 'agent')
check("pickRoute('deepseek-v4-pro-0813', true)", pickRoute('deepseek-v4-pro-0813', true), 'agent')
// auto 是默认档占位符，固定回网页侧（2026-11-25 队长裁决：A 路每轮起 Agent Run，
// 不该当默认通道）。
check("pickRoute('auto', true)", pickRoute('auto', true), 'cookie')

/* ── ② 没有 key：一律 B 路 ─────────────────────────────────────────── */

console.log('\n======== ② 没有 API Key 时的兜底 ========')
check("pickRoute('qwen3.8-flash', false)", pickRoute('qwen3.8-flash', false), 'cookie')
check("pickRoute('kimi-k3', false)", pickRoute('kimi-k3', false), 'cookie')
check("pickRoute('', false)", pickRoute('', false), 'cookie')

/* ── ③ --live：核对 provider 真目录上的 route ─────────────────────── */

if (process.argv.includes('--live')) {
  console.log('\n======== ③ 真实目录上的 route 标注 ========')
  const apiKey = readApiKey()
  console.log(`API Key：${apiKey === '' ? '未配置（全部应走 cookie）' : `${apiKey.slice(0, 11)}…（长度 ${apiKey.length}）`}`)
  const { createMeooWeb } = await import('../../src/meoo-web/provider.js')
  const provider = createMeooWeb({ logger: { info: () => {}, warn: (...args) => console.log('[warn]', ...args) } })
  const rows = await provider.adapter.listModels('meoo-web')
  if (rows.length === 0) {
    failures += 1
    console.log('✗ 目录为空：两条路都没拿到模型')
  }
  for (const row of rows) {
    const named = row.name.toLowerCase()
    // 期望值按名字判，而不是拿 provider 自己的结果自证：Kimi / GLM / MiniMax 走 B。
    const expected = /kimi|glm|minimax/.test(named) ? 'cookie' : (apiKey === '' ? 'cookie' : 'agent')
    check(`${row.name}（${row.id}）`, row.route, expected)
  }
  const status = await provider.status()
  const marked = Object.entries(status.route ?? {})
  check('status.route 覆盖目录行', marked.length >= rows.length, true)
  console.log(`status.apiKey = ${JSON.stringify(status.apiKey)}；status.route 条目 ${marked.length} 个`)

  // 上面那份是 `adapter.listModels`（已按用户的模型开关过滤）。卡片的完整投放看
  // `status().modelList`：它不做开关过滤，能一次看清**两条路合并后的全量目录**。
  const full = Array.isArray(status.modelList) ? status.modelList : []
  console.log(`\n-------- 全量目录（status().modelList，不受模型开关影响）--------`)
  const off = full.filter(row => row.disabled === true).map(row => row.id)
  console.log(`全量 ${full.length} 行；用户关掉 ${off.length} 行（${off.join('、') || '无'}）；listModels 投放 ${rows.length} 行`)
  check('全量目录 = 16 个模型', full.length, 16)
  const expectedRouteOf = name => (/kimi|glm|minimax|^auto$/.test(String(name).toLowerCase()) ? 'cookie' : (apiKey === '' ? 'cookie' : 'agent'))
  let mismatch = 0
  for (const row of full) {
    const expected = expectedRouteOf(row.name)
    if (row.route !== expected) {
      mismatch += 1
      console.log(`✗ ${row.name}（${row.id}）：${row.route}（期望 ${expected}）`)
    }
  }
  check('全量目录每一行的路都对（Kimi/GLM/MiniMax/auto = cookie，其余 agent）', mismatch, 0)
  check('auto 走 cookie', full.find(row => row.id === 'auto')?.route, 'cookie')
  check('status.route 覆盖全量目录', marked.length >= full.length, true)
  console.log(full.map(row => `${row.name}→${row.route}${row.disabled === true ? '(关)' : ''}`).join('、'))
}

console.log(failures === 0 ? '\n→ 分派全部正确' : `\n→ ${failures} 条不符`)
process.exit(failures === 0 ? 0 : 1)