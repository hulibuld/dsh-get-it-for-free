// 会话维护：把一个 live session 里指定 tool/result 的图片块从「模型可见的 surface」中移除。
//
// 只为“图片撑爆上下文导致会话再也发不出去”这种可恢复故障设计：
//   - 只改 live Session（ctx.sessions.get(id) / agent.session），不碰磁盘上的 zstd；
//     宿主自己把事件 append 进日志并同步刷新 projection cache。
//   - 只做一种改写：tool/result 的 message.content 换成纯文本占位，其余字段逐字保留
//     （宿主 assertToolResultRewrite 只允许改 content）。
//   - 走 surfaceOp:"replace" 覆盖恰好那一个节点，旧事件留在 append-only 日志里可审计。
//   - 先 dry-run，返回替换后的 surface/模型可见消息统计；apply 必须显式 confirm。
import { randomUUID } from 'node:crypto'

const PLACEHOLDER_PREFIX = '[图片已从上下文移除'

function collectImageBlocks(content, out = []) {
  if (!Array.isArray(content)) return out
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    if (block.type === 'image') out.push(block)
    else if (block.type === 'tool-result' && Array.isArray(block.content)) collectImageBlocks(block.content, out)
  }
  return out
}

function attachmentsInMessages(messages) {
  const seen = new Set()
  let total = 0
  const visit = (content) => {
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue
      if (block.type === 'image') {
        total += 1
        const id = block.attachment?.attachmentId
        if (typeof id === 'string') seen.add(id)
      } else if (block.type === 'tool-result' && Array.isArray(block.content)) visit(block.content)
    }
  }
  for (const message of messages) visit(message?.content)
  return { images: total, attachments: [...seen] }
}

function placeholderFor(images) {
  const first = images[0]?.attachment ?? {}
  const dims = Number.isFinite(first.width) && Number.isFinite(first.height) ? ` ${first.width}×${first.height}` : ''
  const id = typeof first.attachmentId === 'string' ? first.attachmentId : ''
  const more = images.length > 1 ? ` 等 ${images.length} 张` : ''
  return `${PLACEHOLDER_PREFIX}：原图${dims}${more} 已从模型上下文移除，以免撑爆请求；原附件仍在磁盘上${id ? `（${id}）` : ''}。如需再看，请重新读取对应文件。]`
}

/**
 * 找出 surface 上带图片的 tool/result 节点。
 * @returns {Array<{seq:number, images:number, dims:string}>}
 */
export function findImageToolResults(session) {
  const found = []
  for (const seq of session.surface.nodes) {
    const event = session.log[seq]
    if (event?.type !== 'tool/result') continue
    const images = collectImageBlocks(event.data?.message?.content)
    if (images.length === 0) continue
    const width = images[0]?.attachment?.width
    const height = images[0]?.attachment?.height
    found.push({ seq, images: images.length, dims: Number.isFinite(width) && Number.isFinite(height) ? `${width}×${height}` : '?' })
  }
  return found
}

/**
 * 把工具结果消息的内容换成占位文本。
 * @returns 新 content 数组（原 content 不变）。
 */
export function replacementContentFor(event) {
  const content = event.data.message.content
  const images = collectImageBlocks(content)
  const placeholder = placeholderFor(images)
  if (!Array.isArray(content) || content.every(block => typeof block === 'object' && block !== null && block.type === 'image')) {
    return [{ type: 'text', text: placeholder }]
  }
  const out = []
  let placed = false
  for (const block of content) {
    if (typeof block === 'object' && block !== null && block.type === 'image') {
      if (!placed) { out.push({ type: 'text', text: placeholder }); placed = true }
      continue
    }
    if (typeof block === 'object' && block !== null && block.type === 'tool-result' && Array.isArray(block.content)) {
      out.push({ ...block, content: replacementContentFor({ data: { message: { content: block.content } } }) })
      continue
    }
    out.push(block)
  }
  return out
}

function summarize(session) {
  const messages = session.deriveMessages()
  const stats = attachmentsInMessages(messages)
  const last = [...session.log].reverse()[0]
  return { seq: session.seq, surfaceNodes: session.surface.nodes.length, visibleMessages: messages.length, ...stats, tailType: last?.type ?? null, tailSeq: last?.seq ?? null }
}

/**
 * live 会话维护入口。
 * @param {{ getSession: (id:string)=>Session | undefined, getAgent: (id:string)=>Agent | undefined }} hooks
 */
export function createSessionMaintenance({ getSession, getAgent }) {
  function need(id) {
    if (typeof id !== 'string' || !/^session-[0-9a-f-]{36}$/i.test(id)) throw new Error('sessionId must look like session-<uuid>')
    const session = getSession(id)
    if (session === undefined) throw new Error(`session ${id} is not live in this process`)
    return session
  }

  return {
    inspect(id) {
      const session = need(id)
      const withImages = findImageToolResults(session)
      return { ok: true, sessionId: id, surfaceImageNodes: withImages, ...summarize(session) }
    },
    /**
     * @param {{ sessionId:string, confirm?:boolean, seqs?:number[] }} input
     */
    stripImages(input) {
      const session = need(input?.sessionId)
      const before = summarize(session)
      const withImages = findImageToolResults(session)
      if (withImages.length === 0) return { ok: true, changed: false, dryRun: input?.confirm !== true, before, after: before, plan: [] }
      const plan = withImages.map(({ seq, images, dims }) => ({ seq, images, dims }))
      const beforePreview = attachmentsInMessages(session.deriveMessages())
      if (input?.confirm !== true) {
        return { ok: true, changed: false, dryRun: true, before, wouldRemove: plan, note: 'pass confirm:true to append the replacement events' }
      }
      const written = []
      for (const { seq } of plan) {
        const current = session.log[seq]
        if (current?.type !== 'tool/result') throw new Error(`seq ${seq} is no longer a tool/result`)
        const images = collectImageBlocks(current.data.message.content)
        if (images.length === 0) continue
        const nextData = {
          ...current.data,
          message: { ...current.data.message, content: replacementContentFor(current) }
        }
        const event = session.append('tool/result', nextData, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
        written.push({ replacedSeq: seq, newSeq: event.seq })
      }
      const after = summarize(session)
      return { ok: true, changed: written.length > 0, dryRun: false, before, after, written, beforeVisibleImages: beforePreview.images }
    },
    /**
     * 给会话注入一条普通用户消息并唤醒 agent。
     */
    continue(id, text) {
      const session = need(id)
      const body = typeof text === 'string' && text.trim() !== '' ? text.trim().slice(0, 4000) : '继续'
      const agent = getAgent(id)
      if (agent === undefined) throw new Error(`agent ${id} is not live in this process`)
      if (agent.status === 'running') throw new Error(`agent ${id} is busy (status=running)`)
      agent.followup(createUserMessage({ content: [{ type: 'text', text: body }], source: { kind: 'user', rpcId: randomUUID() } }))
      return { ok: true, sessionId: id, injected: body, agentStatus: agent.status }
    }
  }
}

let createUserMessage = input => ({ id: randomUUID(), role: 'user', source: { kind: 'user' }, ...input })
/** 由 index.js 在装配时注入宿主导出的 createUserMessage。 */
export function configureSessionMaintenance({ createUserMessage: make }) {
  if (typeof make === 'function') createUserMessage = make
}
