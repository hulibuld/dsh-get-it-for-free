import { readFileSync } from 'node:fs'

const SRC = new URL('../../src/doubao/', import.meta.url).pathname
let fail = 0
const rows = []
const ok = (n, got, want) => { const p = JSON.stringify(got) === JSON.stringify(want); if (!p) fail++; rows.push([p ? 'PASS' : 'FAIL', n, got, want]) }

const clientSrc = readFileSync(SRC + 'client.js', 'utf8')
const adapterSrc = readFileSync(SRC + 'adapter.js', 'utf8')

// ① 目录分类：default_mode '3' 与 conversation_mode_list 不含 chat 的条目都是工作任务通道（含 person-*）
const a = clientSrc.indexOf('function readModelItem(item) {')
const b = clientSrc.indexOf('export async function fetchModels(')
const { readModelItem } = new Function(`
function nonEmpty(v){return v}
const MODEL_KEY_SHAPE = /^[\\w.-]{1,64}$/
${clientSrc.slice(a, b).replace('export function', 'function')}
return { readModelItem };
`)()

// 2026-12-20 实测目录：person-deepseek-v4-1-flash 的 default_mode 是 '3'，conversation_mode_list 只有 office/creation
const personModel = readModelItem({
  model_item_key: 'person-deepseek-v4-1-flash-261017',
  name: 'DeepSeek V4.1 Flash',
  default_mode: '3',
  conversation_mode_list: ['office', 'creation'],
  tag_list: [{ text: '1214 更新 0.01x' }],
  model_extra_params: { total_window_size: 300000 },
  reasoning_effort_config: { option_list: [{ level: 5, name: '高' }] },
})
ok('default_mode=3 的 person-* 判为工作任务通道（不能发送）', personModel.isTaskMode, true)
ok('模型 id 仍然正确', personModel.id, 'person-deepseek-v4-1-flash-261017')
ok('倍率仍然解析', personModel.ratio, '0.01x')
ok('上下文窗口仍然解析', personModel.contextWindow, 300000)
ok('保留 default_mode 原始值供诊断', personModel.defaultMode, '3')

const onlyOffice = readModelItem({ model_item_key: 'x-1', name: '某模型', default_mode: '2', conversation_mode_list: ['office', 'creation'] })
ok('conversation_mode_list 不含 chat → 判为工作任务通道', onlyOffice.isTaskMode, true)

const chatModel = readModelItem({ model_item_key: '0', name: '快速', default_mode: '1', conversation_mode_list: ['chat', 'creation'] })
ok('default_mode=1 且含 chat → 对话类，可发送', chatModel.isTaskMode, false)
const expert = readModelItem({ model_item_key: '3', name: '专家', default_mode: '1' })
ok('default_mode=1 无 mode 列表 → 对话类', expert.isTaskMode, false)
const namedTask = readModelItem({ model_item_key: 'task-x', name: '工作任务-专业版', default_mode: '1' })
ok('名字写着「工作任务」→ 仍判任务通道', namedTask.isTaskMode, true)

// ② 两个码各自独立
const errBlock = clientSrc.slice(clientSrc.indexOf('export const ERROR = {'), clientSrc.indexOf('}', clientSrc.indexOf('INVALID_PARAM')))
ok('SYSTEM_ERROR = 710020702', /SYSTEM_ERROR:\s*'710020702'/.test(errBlock), true)
ok('710010702 仍然单独存在', /RUNTIME_UNAVAILABLE:\s*'710010702'/.test(errBlock), true)

// ③ adapter：发请求前拦截任务通道、绝不发 taskMode:true；对 1806/710020702 给出准确说明
ok('stream 内对任务通道先抛可行动错误', /entry\.isTaskMode === true \|\| looksTaskOnlyModel\(modelId\)/.test(adapterSrc), true)
ok('buildChatBody 固定 taskMode:false', /taskMode:\s*false,\s*\n\s*reasoningLevel: reasoningLevelOf/.test(adapterSrc), true)
ok('person-* 有兜底拦截', /function looksTaskOnlyModel\(id\)/.test(adapterSrc) && /\/\^person-\//.test(adapterSrc), true)
ok('adapter 区分任务模式与对话模式的 710020702 说明', /if \(error\.taskMode === true\)/.test(adapterSrc) && /本次按对话模式发送，不是工作任务模式/.test(adapterSrc), true)
ok('任务模式说明仍说换模型换账号重试都一样', /换模型、换账号、重试都一样/.test(adapterSrc), true)
ok('listModels 隐藏任务专用条目', /entries\.filter\(entry => entry\.isTaskMode !== true\)/.test(adapterSrc), true)

// ④ 静态常量注释记录了为什么不能走任务模式
ok('client.js 记录了 agent_mode 的取值与限制', /2 = 普通对话.*1 = 工作任务|`2 = 普通对话`/.test(clientSrc) || /CUA/.test(clientSrc), true)

for (const [s, n, got, want] of rows) console.log(`${s}  ${n}${s === 'FAIL' ? `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}` : ''}`)
console.log(fail === 0 ? `\nALL PASS (${rows.length})` : `\n${fail} FAILURE(S)`)
process.exit(fail === 0 ? 0 : 1)
