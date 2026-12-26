export const DEEPSEEK_WEB_PROVIDER = 'deepseek-web'
export const DEEPSEEK_WEB_DISPLAY_NAME = 'DeepSeek 网页版'

export const DEEPSEEK_CHAT_HOST = ['chat', 'deepseek', 'com'].join('.')
export const DEEPSEEK_ORIGIN = `${'https'}:${'//'.toString()}${DEEPSEEK_CHAT_HOST}`

export const DEEPSEEK_WEB_MODELS = [
  {
    id: 'deepseek-chat',
    name: 'DeepSeek V3（网页快速）',
    thinking: false,
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
  },
  {
    id: 'deepseek-reasoner',
    name: 'DeepSeek R1（网页深度思考）',
    thinking: true,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
  },
]

export const DEEPSEEK_WEB_TIMEOUTS = {
  requestMs: 30_000,
  streamMs: 180_000,
  loginTimeoutMs: 5 * 60_000,
  searchCooldownMs: 15_000,
}
