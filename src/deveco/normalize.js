// DevEco 上游对 chat/completions 的形状比标准 OpenAI 严格，发过去之前要整形。
//
// 每一条都是「不改就被上游 400 / 静默变慢」的硬要求：
//   - role 只认 system / assistant / user / tool / function，developer 要降成 system；
//   - tool_choice 是枚举，对象形式要折成 "required" + 收窄的 tools，或退回 "auto"；
//   - 只认 max_tokens（旧名），max_completion_tokens 会被忽略；
//   - GLM 会跟着 max_tokens 的上限走，得夹到通道声明的输出上限；
//   - 文本模型看不了图：最新一轮带图就改走视觉旁路，历史里的图换成占位文字；
//   - GLM 的思考写进 content 里，用孤立 </think> 收尾，请上游把思考分到 reasoning_content；
//   - reasoning_effort 只认云上声明的那几档，别的词落上去没有定义行为。

import { VISION_FALLBACK_MODEL } from './config.js'

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const THINK_CLOSE = '</think>'

function forcedToolName(choice) {
  if (typeof choice?.function === 'object' && choice.function !== null && typeof choice.function.name === 'string' && choice.function.name !== '') {
    return choice.function.name
  }
  if (typeof choice?.name === 'string' && choice.name !== '') return choice.name
  return ''
}

function hasImage(message) {
  if (!message || !Array.isArray(message.content)) return false
  return message.content.some(part => part !== null && typeof part === 'object' && part.type === 'image_url')
}

function stripImages(message) {
  if (!hasImage(message)) return message
  return {
    ...message,
    content: message.content.map(part => (part?.type === 'image_url'
      ? { type: 'text', text: '[图片]' }
      : part)),
  }
}

/**
 * 把一份 chat/completions 请求体整成 DevEco 认的形状。纯函数：不改入参，回新对象。
 *
 * @param {object} body
 * @param {{ textOnly?: boolean, outputLimit?: number, efforts?: string[], defaultEffort?: string }} model
 * @returns {{ body: object, rerouted: boolean, visionModel: string }}
 */
export function normalizeChatBody(body, model = {}) {
  const out = { ...body }
  let rerouted = false

  // 1. 历史里的思考痕迹：早些时候上游把思考写在 content 里，客户端回灌时又原样带回来。
  if (Array.isArray(out.messages)) {
    let messages = out.messages.map(message => {
      if (message?.role !== 'assistant' || typeof message.content !== 'string') return message
      const cut = message.content.lastIndexOf(THINK_CLOSE)
      if (cut < 0) return message
      return { ...message, content: message.content.slice(cut + THINK_CLOSE.length).trimStart() }
    })
    // 2. developer 角色 → system。
    messages = messages.map(message => (message?.role === 'developer' ? { ...message, role: 'system' } : message))
    // 3. 看图：文本模型的最新一轮里有图就整轮改走视觉旁路；只在历史里的图换成占位。
    if (model.textOnly === true) {
      let lastAssistant = -1
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'assistant') { lastAssistant = i; break }
      }
      const currentHasImage = messages.slice(lastAssistant + 1).some(hasImage)
      if (currentHasImage) {
        rerouted = true
        messages = messages.map(stripImages)
      } else {
        messages = messages.map(stripImages)
      }
    }
    out.messages = messages
  }

  // 4. max_completion_tokens 只认旧名。
  if (out.max_completion_tokens !== undefined) {
    if (out.max_tokens === undefined && typeof out.max_completion_tokens === 'number') {
      out.max_tokens = out.max_completion_tokens
    }
    delete out.max_completion_tokens
  }

  // 5. 输出上限夹到通道声明的值。
  if (typeof model.outputLimit === 'number' && model.outputLimit > 0
    && typeof out.max_tokens === 'number' && out.max_tokens > model.outputLimit) {
    out.max_tokens = model.outputLimit
  }

  // 6. 思考档位。
  if (out.reasoning_effort !== undefined) {
    const effort = typeof out.reasoning_effort === 'string' ? out.reasoning_effort.trim().toLowerCase() : ''
    const declared = Array.isArray(model.efforts) && model.efforts.length > 0 ? model.efforts : null
    if (effort === '') {
      delete out.reasoning_effort
    } else if (declared !== null) {
      if (declared.includes(effort)) {
        out.reasoning_effort = effort
      } else {
        const target = EFFORT_ORDER.indexOf(effort === 'off' ? 'none' : effort)
        // 同距时取更强的那一档：宁可多想，不能悄悄把请求降弱。
        let best = ''
        let bestDistance = Number.POSITIVE_INFINITY
        const goal = target < 0 ? EFFORT_ORDER.indexOf('high') : target
        for (const level of declared) {
          const index = EFFORT_ORDER.indexOf(level)
          if (index < 0) continue
          const distance = Math.abs(index - goal)
          if (distance < bestDistance || (distance === bestDistance && index > EFFORT_ORDER.indexOf(best))) {
            best = level
            bestDistance = distance
          }
        }
        if (best === '') delete out.reasoning_effort
        else out.reasoning_effort = best
      }
    } else if (effort === 'none' || effort === 'off') {
      delete out.reasoning_effort
      out.thinking = { type: 'disabled' }
    } else if (!EFFORT_ORDER.includes(effort)) {
      delete out.reasoning_effort
    } else {
      out.reasoning_effort = effort
    }
  }

  // 7. 请上游把思考写进 reasoning_content，而不是混在 content 里。
  //    已经明确要关思考（thinking.disabled）时别反着要求开。
  const thinkingOff = out.thinking !== null && typeof out.thinking === 'object' && out.thinking.type === 'disabled'
  if (rerouted || thinkingOff) {
    delete out.chat_template_kwargs
  } else if (out.chat_template_kwargs === undefined || (typeof out.chat_template_kwargs === 'object' && out.chat_template_kwargs !== null)) {
    const kwargs = out.chat_template_kwargs ?? {}
    if (!('enable_thinking' in kwargs)) out.chat_template_kwargs = { ...kwargs, enable_thinking: true }
  }

  // 8. tool_choice 只认枚举。
  const choice = out.tool_choice
  if (choice !== undefined && typeof choice === 'object' && choice !== null) {
    const type = typeof choice.type === 'string' ? choice.type : ''
    if (type === 'auto' || type === 'none' || type === 'required') {
      out.tool_choice = type
    } else {
      const name = forcedToolName(choice)
      const narrowed = Array.isArray(out.tools)
        ? out.tools.filter(tool => tool?.function?.name === name)
        : []
      if (name !== '' && narrowed.length > 0) {
        out.tool_choice = 'required'
        out.tools = narrowed
      } else {
        out.tool_choice = 'auto'
      }
    }
  }

  // 9. 改走视觉旁路的这一轮：旁路模型不出工具调用，就别给它喂 tools。
  if (rerouted) {
    delete out.tools
    delete out.tool_choice
    out.model = VISION_FALLBACK_MODEL
  }

  return { body: out, rerouted, visionModel: rerouted ? VISION_FALLBACK_MODEL : '' }
}
