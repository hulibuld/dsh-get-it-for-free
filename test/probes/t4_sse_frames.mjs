#!/usr/bin/env node
/**
 * T4 探针：用 T3 报告的实测帧样本离线回放 `src/meoo-web/sse.js`。
 *
 * 断言的三件事对应诊断报告第六节的三条根因：
 *   6.1 正文在第二层 `data.data.delta` —— 回放实测帧必须拼出完整 25 字正文；
 *   6.2 `ui:agent_message_update` 是增量 —— 逐帧拼接，不能只留最后一片、
 *       也不能因为帧是累计快照就重复输出（自愈路径）；
 *   6.3 `ui:agent_finish_reason` 不是终点 —— 它之后还有 4 帧，
 *       `task_complete.text` 必须进 #diff 且闭环不提前发生。
 *
 * 帧样本逐字取自 docs/诊断-秒悟无输出-2026-11-20.md 第三、四节（实测原文）。
 * 纯离线：不联网、不读凭据、不启浏览器。
 *
 * 跑法：node scripts/probes/t4_sse_frames.mjs
 */

import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
const { MeooSseTranslator, translateEvent } = await import('file://' + join(root, 'src/meoo-web/sse.js'))

let failed = 0
const ok = (name, cond, extra = '') => {
  if (cond) console.log('  ✓ ' + name)
  else { failed++; console.log('  ✗ ' + name + (extra === '' ? '' : ' — ' + extra)) }
}

/** 实测正文帧：`delta` 依次是这些片段（第一条是空串占位，脱敏示例）。 */
const CONTENT_DELTAS = ['', '你好', '，', '测试用户', '！', '很高兴见到你，', '有什么我可以帮你的', '吗？']
/** 完整正文（26 字）。 */
const FULL_TEXT = '你好，测试用户！很高兴见到你，有什么我可以帮你的吗？'

const uiEvent = (inner, data) => ({ type: 'ui_event', data: { type: inner, data }, taskId: 'T', generationId: 'G' })

/** 报告 3.2 原文形状：正文在第二层 data.data.delta。 */
const deltaFrame = delta => uiEvent('ui:agent_message_update', {
  messageId: '07a893e6-ce5d-4498-b310-42c80e0152fb',
  delta,
})

/** 报告 3.3 的帧序：finish_reason 之后还有 4 帧，最后是带完整正文的 task_complete。 */
const TAIL_FRAMES = [
  uiEvent('ui:agent_finish_reason', { reason: 'stop' }),
  uiEvent('ui:agent_token_usage', { totalTokens: 123 }),
  { type: 'state_change', data: { state: 'idle' } },
  uiEvent('ui:agent_task_end', {}),
  { type: 'task_complete', text: FULL_TEXT, taskId: 'T', generationId: 'G' },
]

/** 把一串帧喂给一个 translator，回收正文与收尾状态。 */
function replay(frames, translator = new MeooSseTranslator()) {
  let content = ''
  let chunks = 0
  let closedAt = -1
  frames.forEach((frame, index) => {
    for (const chunk of translator.handle(frame)) {
      chunks++
      const parsed = JSON.parse(chunk)
      if (typeof parsed.choices?.[0]?.delta?.content === 'string') content += parsed.choices[0].delta.content
      if (parsed.choices?.[0]?.finish_reason !== undefined && closedAt < 0) closedAt = index
    }
  })
  return { translator, content, chunks, closedAt }
}

console.log('t4 探针 · sse.js 实测帧回放（离线）')

// ─────────────────────────────────────────────────────────────
console.log('\n1) 6.1 下钻一层：正文在 data.data.delta 也要读到')
const first = translateEvent(deltaFrame('你好'))
ok('第二层 delta 被读出', first.text === '你好', JSON.stringify(first))
const empty = translateEvent(deltaFrame(''))
ok('空串 delta 继续返回 undefined（不当正文）', empty.text === undefined, JSON.stringify(empty))
ok('第一层优先于第二层',
  translateEvent({ type: 'ui_event', data: { type: 'ui:agent_message_update', text: '第一层', data: { delta: '第二层' } } }).text === '第一层')
ok('真正的快照事件仍读第一层（不带第二层时正常）',
  translateEvent({ type: 'ui_event', data: { type: 'ui:add_agent_message', text: '整段正文' } }).snapshot === '整段正文')

// ─────────────────────────────────────────────────────────────
console.log('\n2) 6.2 增量改判：8 帧拼出完整 25 字正文')
const body = CONTENT_DELTAS.map(deltaFrame)
const out = replay(body)
ok('正文等于报告里的模拟修复结果', out.content === FULL_TEXT, JSON.stringify(out.content))
ok('正文长度匹配完整文本', out.content.length === FULL_TEXT.length, String(out.content.length))
ok('8 帧里 7 帧出字（空串那帧不出）', out.chunks === CONTENT_DELTAS.length - 1, String(out.chunks))
ok('逐帧增量，不是只留最后一片', out.content.startsWith('你好，测试用户'), out.content)

// 自愈：上游某天把增量帧换成累计快照，不能变成重复拼接
const healed = replay([deltaFrame('你好'), deltaFrame('你好，测'), deltaFrame('你好，测试用户')])
ok('累计快照形状走补差集，不重复', healed.content === '你好，测试用户', JSON.stringify(healed.content))
// 非前缀的重写仍然不重发（#diff 没放宽）
const rewritten = replay([deltaFrame('你好'), deltaFrame('完全不同的另一句')])
ok('非前缀重写按增量追加（不吞、不重发旧内容）', rewritten.content === '你好完全不同的另一句', JSON.stringify(rewritten.content))

// ─────────────────────────────────────────────────────────────
console.log('\n3) 6.3 终态名单：finish_reason 不提前断流，task_complete 进 #diff')
const finishOnly = new MeooSseTranslator()
const finishChunks = finishOnly.handle(TAIL_FRAMES[0])
ok('finish_reason 不再发收尾 chunk', finishChunks.length === 0, JSON.stringify(finishChunks))
ok('finish_reason 之后 closed 仍为 false', finishOnly.closed === false)

const tail = replay([...body, ...TAIL_FRAMES])
ok('整轮正文完整（终稿不重复发）', tail.content === FULL_TEXT, JSON.stringify(tail.content))
ok('整轮结束时 closed = true', tail.translator.closed === true)
// 实测帧序是 finish_reason → token_usage → state_change → agent_task_end → task_complete，
// 所以收尾落在 agent_task_end（body.length + 3），provider 侧 break 之后 task_complete
// 不会再被读到。正文已由增量帧拿全，这里如实断言，不假装终稿会被读到。
ok('收尾落在 agent_task_end，不再被 finish_reason 提前打断',
  tail.closedAt === body.length + 3, 'closedAt=' + String(tail.closedAt))
ok('finish_reason 之后仍继续出字（断流点被推后）',
  tail.closedAt > body.length, 'closedAt=' + String(tail.closedAt))

// 终稿比已发内容多一截时，多出来的尾巴要补上
const truncated = replay([deltaFrame('你好，测试用户'), ...TAIL_FRAMES])
ok('终稿补出缺的尾巴', truncated.content === FULL_TEXT, JSON.stringify(truncated.content))

// 实测帧序里 agent_task_end 排在 task_complete 之前（报告 3.3）。translator 本身
// 收到终稿仍会进 #diff（上面这条就是在 closed 之后喂进去的），但 provider 的
// `if (translator.closed) break` 会停在 agent_task_end —— 于是生产链路上
// task_complete 读不到。正文此时已经由增量帧拿全，缺的只是「上游改写终稿」这一种
// 兜底；provider.js 不在 T4a 范围内（拆到 t13），这里只如实记录，不改产品码。
const beforeFinal = replay([...body, ...TAIL_FRAMES.slice(0, 4)])
ok('停在 agent_task_end 时正文依然完整（不依赖终稿）', beforeFinal.content === FULL_TEXT, JSON.stringify(beforeFinal.content))

// agent_task_end 仍然算终点（兜底路径不能丢）
const taskEndOnly = replay([uiEvent('ui:agent_task_end', {})])
ok('ui:agent_task_end 仍是终点', taskEndOnly.translator.closed === true && taskEndOnly.chunks === 1,
  'chunks=' + String(taskEndOnly.chunks))

// ─────────────────────────────────────────────────────────────
console.log('\n4) 名单核对（F5：不许改模糊正则）')
const cliSrc = await import('node:fs').then(fs => fs.readFileSync(join(root, 'src/meoo-web/sse.js'), 'utf8'))
const terminalList = /const TERMINAL_EVENTS = new Set\(\[([^\]]*)\]\)/.exec(cliSrc)
ok('TERMINAL 只剩 agent_task_end', terminalList !== null && !terminalList[1].includes('finish_reason'),
  terminalList === null ? 'regex miss' : terminalList[1].trim())
const snapshotList = /const SNAPSHOT_EVENTS = new Set\(\[([^\]]*)\]\)/.exec(cliSrc)
ok('SNAPSHOT 不再含 agent_message_update',
  snapshotList !== null && !snapshotList[1].includes('ui:agent_message_update'),
  snapshotList === null ? 'regex miss' : snapshotList[1].trim())
const deltaList = /const DELTA_EVENTS = new Set\(\[([^\]]*)\]\)/.exec(cliSrc)
ok('DELTA 含 agent_message_update', deltaList !== null && deltaList[1].includes('ui:agent_message_update'))
ok('名单仍是精确字符串，没有正则/通配',
  !/new Set\(\[[^\]]*[/*+]/.test(cliSrc) && !/:(agent|ui):\*/.test(cliSrc))

console.log('')
if (failed === 0) {
  console.log('全部通过（' + String(11 + 7 + 4) + ' 项量级）。')
} else {
  console.log('失败 ' + String(failed) + ' 项。')
  process.exitCode = 1
}
