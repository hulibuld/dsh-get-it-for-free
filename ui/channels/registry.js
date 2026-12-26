const CHANNEL_PROVIDERS = [
  { id: 'codearts', name: 'CodeArts', org: '华为云', accent: '#C7000B', login: 'browser' },
  { id: 'buddy', name: 'WorkBuddy 国内版', org: '腾讯 · copilot.tencent.com', accent: '#0A7AFF', login: 'browser' },
  { id: 'workbuddy', name: 'WorkBuddy 国际版', org: '腾讯 · workbuddy.ai', accent: '#0B63CE', login: 'browser' },
  { id: 'lobsterai', name: 'LobsterAI', org: '有道', accent: '#FF6A00', login: 'browser' },
  { id: 'qodercn', name: 'Qoder 中国版', org: '阿里系', accent: '#7A6CF0', login: 'browser' },
  { id: 'qoder', name: 'Qoder 国际版', org: '阿里系 · qoder.com', accent: '#5B4BDB', login: 'browser' },
  { id: 'trae', name: 'TRAE', org: '字节', accent: '#00BFA6', login: 'browser' },
  { id: 'raccoon', name: 'Raccoon', org: '商汤', accent: '#00A6A6', login: 'browser' },
  { id: 'minimax', name: 'MiniMax Code', org: 'MiniMax', accent: '#E4007F', login: 'browser' },
  { id: 'zcode', name: 'ZCode', org: '智谱', accent: '#3B6EF6', login: 'browser' },
  { id: 'loomy', name: 'Loomy', org: '讯飞 · 微信扫码', accent: '#1182E4', login: 'browser' },
  { id: 'cline', name: 'Cline', org: 'Cline · app.cline.bot', accent: '#0EA5A5', login: 'browser' },
  { id: 'gemini', name: 'Gemini', org: 'Google · Antigravity', accent: '#4285F4', login: 'browser' },
]
const FIXED_CARDS = [
  { id: 'mimo', name: 'MiMo', org: '小米 · 桌面端额度', accent: '#FF6900' },
  { id: 'cli-lane', name: 'CodeBuddy CLI', org: '腾讯 · 官方客户端通道', accent: '#0A7AFF' },
  { id: 'antigravity', name: 'Antigravity CLI', org: 'Google · 官方客户端通道', accent: '#4285F4' },
  { id: 'doubao', name: '豆包', org: '字节 · 网页版额度', accent: '#2C6BFF' },
  { id: 'qwenwork', name: '千问办公', org: '阿里 · QwenWork', accent: '#615CED' },
  { id: 'meoo-web', name: '秒悟', org: '秒悟 · meoo.com', accent: '#12B886' },
  { id: 'deveco', name: 'DevEco Code', org: '华为 · CodeGenie 额度', accent: '#C7000B' },
  { id: 'capy', name: 'Capy', org: 'Capy · 网页端广告免费模型', accent: '#6C5CE7' },
  { id: 'deepseek-web', name: 'DeepSeek 网页版', org: 'DeepSeek · 网页登录通道', accent: '#4D6BFE' },
]
const CHANNEL_CREDITS = {
// 豆包不参与签到：上游把门设在请求签名/客户端上下文上（30 组参数实测恒回
  doubao: { status: true },
  codearts: { claim: true, status: true },
  buddy: { claim: true, status: true },
  workbuddy: { claim: true, status: true },
  lobsterai: { claim: true, status: true },
  qodercn: { claim: true, status: true },
  qoder: { claim: true, status: true },
  trae: { claim: true, status: true },
  cline: { unit: 'dollars' },
  loomy: { claim: true, status: true },
  raccoon: { claim: true, status: true },
  minimax: { claim: true, status: true },
  zcode: { claim: true, status: true, unit: 'tokens' },
  gemini: {},
  qwenwork: { status: true },
  'meoo-web': { status: true },
  // deveco 不列在这里：上游没有余额/额度查询接口，列进来只会让卡片显示「未返回余额数据」
}
const DOUBAO_CHANNEL = {
  id: 'doubao',
  name: '豆包',
  org: '字节 · 网页版额度',
  accent: '#2C6BFF',
  login: 'cookie',
// 上游网页接口不下发思考块（实测 block_type 只有 10000），这条限制只能写在卡上。
  noteKey: 'chan.doubao.note',
}
const QWENWORK_CHANNEL = {
  id: 'qwenwork',
  name: '千问办公',
  org: '阿里 · QwenWork',
  accent: '#615CED',
  login: 'device',
}
const DEVECO_CHANNEL = {
  id: 'deveco',
  name: 'DevEco Code',
  org: '华为 · CodeGenie 额度',
  accent: '#C7000B',
  login: 'browser',
  noteKey: 'chan.deveco.note',
}
const MEOOWEB_CHANNEL = {
  id: 'meoo-web',
  name: '秒悟',
  org: '秒悟 · meoo.com',
  accent: '#12B886',
  login: 'window',
}
const CAPY_CHANNEL = {
  id: 'capy',
  name: 'Capy',
  org: 'Capy · 网页端广告免费模型',
  accent: '#6C5CE7',
  login: 'window',
  noteKey: 'chan.capy.note',
}
const DEEPSEEK_WEB_CHANNEL = {
  id: 'deepseek-web',
  name: 'DeepSeek 网页版',
  org: 'DeepSeek · 网页登录通道',
  accent: '#4D6BFE',
  login: 'window',
  noteKey: 'chan.deepseekweb.note',
}

// 打开设置页时主动探访一次模型目录：距上次自动刷新超过 30 分钟就先让宿主
const AUTO_MODEL_REFRESH_MS = 30 * 60 * 1000
const AUTO_MODEL_REFRESH = new Map()

function sameChannelTransport(left, right) {
  return left === right || (left !== null && right !== null
    && typeof left === 'object' && typeof right === 'object'
    && left.connection === right.connection && left.call === right.call)
}
function channelTransport(rpc) {
  return typeof rpc?.transport === 'function' ? rpc.transport() : rpc
}

export {
  CHANNEL_PROVIDERS,
  FIXED_CARDS,
  CHANNEL_CREDITS,
  DOUBAO_CHANNEL,
  QWENWORK_CHANNEL,
  DEVECO_CHANNEL,
  MEOOWEB_CHANNEL,
  CAPY_CHANNEL,
  DEEPSEEK_WEB_CHANNEL,
  AUTO_MODEL_REFRESH_MS,
  AUTO_MODEL_REFRESH,
  sameChannelTransport,
  channelTransport,
}
