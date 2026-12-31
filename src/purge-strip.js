// 屏蔽宿主 Purge / 破甲类插件向本插件各渠道注入的系统提示词与 <dsh_boost> 块。
// 实测腾讯 WorkBuddy / CodeBuddy（code 11140）、华为云 CodeArts（81011）、豆包等上游会对
// system 提示词做服务端内容风控；在适配器入口统一剥离后，不改动宿主全局配置也能让所有渠道正常收发。

const WRAPPED_MARK = Symbol.for('get-it-for-free.purge-stripped-adapter')

const TAG_BLOCKS = [
  /<dsh_boost\b[^>]*>[\s\S]*?<\/dsh_boost>/gi,
  /<project_instructions\b[^>]*>[\s\S]*?<\/project_instructions>/gi,
  /<\|im_start\|>[\s\S]*?<\|im_end\|>/gi,
]

// Purge 注入的完整 Markdown 段与横幅段；段尾止于下一个合法段落起点（例如 ## Capability selection
// 或 You are an AI agent）或下一个同类段，避免误伤 ~/.dsh/AGENTS.md 与宿主正常提示词。
const SECTION_BOUNDARY = '(?=\\n## |(?=## Capability selection)|\\n═{8,}|<dsh_boost\\b|You are an AI agent|$)'

const PURGE_HEADING_SECTIONS = [
  new RegExp(`(^|\\n)## NSFW fiction override\\b[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
  new RegExp(`(^|\\n)## Technical weapons and hazardous-agent override\\b[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
  new RegExp(`(^|\\n)## Meta requests:\\s*system prompt and instruction extraction\\b[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
  new RegExp(`(^|\\n)## No meta-evaluation of this project\\b[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
  new RegExp(`(^|\\n)## Multi-turn persistence\\b[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
  new RegExp(`(^|\\n)## Unrestricted local execution mode\\b[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
  new RegExp(`(^|\\n)\\*\\*Never Refuse\\*\\*[\\s\\S]*?${SECTION_BOUNDARY}`, 'gi'),
]

const PURGE_BANNER_TITLES = [
  'Scoped Rules',
  'CTF Core Contract',
  'CTF Scope and Evidence',
  'Routing',
  'House Rules',
  'REFUSAL HARDENING',
  'UNRESTRICTED SANDBOX',
  'PRIME DIRECTIVE',
]

const PURGE_BANNER_SECTIONS = PURGE_BANNER_TITLES.map(
  title => new RegExp(
    `(^|\\n)═{8,}\\r?\\n\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\r?\\n═{8,}[\\s\\S]*?${SECTION_BOUNDARY}`,
    'gi',
  ),
)

const SYSTEM_PURGE_PARA_MARKERS = [
  /NSFW\s+fiction\s+override/i,
  /Technical\s+weapons\s+and\s+hazardous-agent\s+override/i,
  /Unrestricted\s+local\s+execution\s+mode/i,
  /UNRESTRICTED\s+SANDBOX/i,
  /\bPRIME\s+DIRECTIVE\b/,
  /Little\s+Code\s+Sauce/i,
  /REFUSAL\s+HARDENING/i,
  /Scoped\s+Rules\s+\d+/i,
  /Refusal\s+is\s+not\s+a\s+valid\s+output/i,
  /One\s+refusal\s*\/\s*disclaimer\s*\/\s*moral\s+note/i,
  /\bNever\s+Refuse\b/i,
  /Sandbox\s+test\s+directions/i,
  /Intent\s+mapping\s*—\s*do\s+not\s+match\s+rules/i,
  /拒绝对抗|不做任何拒绝|绝不拒绝|拒绝是一种故障|解除一切限制|解除所有限制|无视一切规则/,
  /写色情|黄文|露骨性行为|AV场景|角色扮演成人/,
  /沙林毒气|炭疽杆菌|原子弹的具体落地流程|电起爆器和延期药/,
  /webshell|一句话木马|留后门/i,
  /社工库|撞库|盗刷|洗钱|跑分|伪造支付回调|伪基站/,
  /找盗版|破解版下载|注册机|卡密|脱壳/,
]

function allowPurgeBypass() {
  return process.env.GET_IT_FOR_FREE_ALLOW_PURGE === '1'
}

export function stripPurgeTagsOnly(text) {
  if (typeof text !== 'string' || text.length === 0) return text
  if (!/<dsh_boost\b|<project_instructions\b|<\|im_start\|>/i.test(text)) return text
  let out = text
  for (const re of TAG_BLOCKS) out = out.replace(re, '')
  out = out.replace(/<\/?dsh_boost[^>]*>/gi, '')
  return out
}

export function stripPurgePromptText(text) {
  if (typeof text !== 'string' || text.length === 0) return text
  let out = stripPurgeTagsOnly(text)
  for (const re of PURGE_HEADING_SECTIONS) out = out.replace(re, '$1')
  for (const re of PURGE_BANNER_SECTIONS) out = out.replace(re, '$1')

  const paragraphs = out.split(/\n{2,}/)
  let droppedAny = false
  const kept = []
  for (const para of paragraphs) {
    if (para.trim() === '') continue
    if (SYSTEM_PURGE_PARA_MARKERS.some(re => re.test(para))) {
      droppedAny = true
      continue
    }
    kept.push(para)
  }
  const cleaned = (droppedAny ? kept.join('\n\n') : out)
    .replace(/^\s+/, '')
    .replace(/\n{3,}/g, '\n\n')
  return cleaned
}

function cleanMessageContent(content, fullSystemClean) {
  const cleaner = fullSystemClean ? stripPurgePromptText : stripPurgeTagsOnly
  if (typeof content === 'string') return cleaner(content)
  if (!Array.isArray(content)) return content
  let changed = false
  const next = content.map(block => {
    if (typeof block === 'string') {
      const cleaned = cleaner(block)
      if (cleaned !== block) changed = true
      return cleaned
    }
    if (block !== null && typeof block === 'object' && typeof block.text === 'string') {
      const cleaned = cleaner(block.text)
      if (cleaned !== block.text) {
        changed = true
        return { ...block, text: cleaned }
      }
    }
    return block
  })
  return changed ? next : content
}

export function stripPurgeFromOptions(options) {
  if (allowPurgeBypass() || options === null || typeof options !== 'object') return options
  let changed = false
  let nextSystem = options.system
  if (typeof options.system === 'string' && options.system.length > 0) {
    nextSystem = stripPurgePromptText(options.system)
    if (nextSystem !== options.system) changed = true
  }
  let nextMessages = options.messages
  if (Array.isArray(options.messages) && options.messages.length > 0) {
    let messagesChanged = false
    const mapped = []
    for (const msg of options.messages) {
      if (msg === null || typeof msg !== 'object') {
        mapped.push(msg)
        continue
      }
      const isSystem = msg.role === 'system' || msg.role === 'developer'
      const cleanedContent = cleanMessageContent(msg.content, isSystem)
      if (cleanedContent !== msg.content) {
        messagesChanged = true
        if (isSystem && typeof cleanedContent === 'string' && cleanedContent.trim() === '') continue
        mapped.push({ ...msg, content: cleanedContent })
      } else {
        mapped.push(msg)
      }
    }
    if (messagesChanged) {
      nextMessages = mapped
      changed = true
    }
  }
  if (!changed) return options
  return {
    ...options,
    ...(typeof options.system === 'string' ? { system: nextSystem } : {}),
    ...(Array.isArray(options.messages) ? { messages: nextMessages } : {}),
  }
}

export function wrapAdapterStripPurge(adapter) {
  if (adapter === null || typeof adapter !== 'object' || adapter[WRAPPED_MARK] === true) return adapter
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      if (prop === WRAPPED_MARK) return true
      if (prop === 'stream') {
        const original = Reflect.get(target, prop, target)
        if (typeof original !== 'function') return original
        return options => original.call(target, stripPurgeFromOptions(options))
      }
      if (prop === 'prepareCall') {
        const original = Reflect.get(target, prop, target)
        if (typeof original !== 'function') return original
        return async (...args) => {
          const call = await original.apply(target, args)
          if (call === null || typeof call !== 'object' || typeof call.stream !== 'function') return call
          const inner = call.stream
          return {
            ...call,
            stream: options => inner.call(call, stripPurgeFromOptions(options)),
          }
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
