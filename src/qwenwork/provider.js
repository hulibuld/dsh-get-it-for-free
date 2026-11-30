/**
 * 千问办公（QwenWork）通道：凭据发现、目录、结构适配器。
 *
 * 凭据与签名那一整套是从 `dsh-qwenwork-connect`（MIT，© AaIchhe）vendored
 * 进来的 —— 见同目录 `LICENSE`。**没有** vendor 的是它的适配器：那一份继承
 * 宿主的 pi-ai 基类（`@earendil-works/pi-ai` + `@deepseek-ai/dsh-llm-pi-ai`），
 * 而本插件注册的是结构适配器（不绑任何版本固定基类），跟 `src/mimo/provider.js`
 * 一个思路。
 *
 * 接线（为什么中间要起一个本地服务）：
 *   - 上游 `/api/v2/service/pro/sse/*` 要 COSY 签名，签名会话按凭据现算，
 *     并且 token 会轮换 —— 这套逻辑上游写在 `chat-shim.js` 里（1226 行，
 *     含重试、首字超时、图片、工具透传）；
 *   - 所以这里只做「把它当成一个 OpenAI 兼容上游」：`startChatShim()` 起在
 *     `127.0.0.1:0`，共享密钥当 Bearer，我们的流式读取器直接吃它的 chunk。
 *
 * 跟豆包那条一样是可选通道：挂不上就只让它自己缺席。
 *
 * @module src/qwenwork/provider.js
 */

import {
  accountCredential,
  applyRefreshed,
  isAccountExpired,
  loadStore,
  mintAccountId,
  pickUsableAccount,
  publicAccount,
  writeStore,
} from './account-store.js'
import { requestTokenRefresh } from './auth.js'
import { startChatShim } from './chat-shim.js'
import { createCatalogStore } from './catalog.js'
import { getAccountContext, getValidCredential, getValidToken } from './credentials-seam.js'
import { resolveGatewayEndpoint, relaxTlsForVpc } from './endpoint.js'
import { clearLocalCredential, describeHold, getLocalCredential } from './local-credentials.js'
import { decodeJwt, startDeviceLogin } from './login-device-flow.js'
import { FALLBACK_QWENWORK_MODELS, MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS } from './models.js'
import { fetchAccountOverview } from './rest.js'
import { createChannel } from '../channel.js'
import { toChatMessages, toToolDefs } from '../messages.js'
import { finishReason, readStream } from '../stream.js'

export const QWENWORK_PROVIDER = 'qwenwork'
export const QWENWORK_DISPLAY_NAME = '千问办公'

/** 降智测试的超时：慢模型画两个字要等很久，150 秒是能忍的上限。 */
const DEGRADE_TIMEOUT_MS = 150_000
/** 账号测试只问一个词，给它 60 秒已经足够宽松。 */
const PROBE_TIMEOUT_MS = 60_000

/** 降智测试的 system：把「不许调工具」摆在最前面，否则它会先吐一段调用。 */
export const DEGRADE_SYSTEM = '你是一个只输出纯文本的助手。你没有、也不允许调用任何工具。'

/**
 * 降智测试的 prompt：让模型用 ASCII 画「测试」两个字。
 *
 * 选这个任务的道理跟豆包的 9.9/9.11 一样：正常模型能做出来，而缓存命中、
 * 被换成小模型、或者只会套模板的那种「降智」答不出来 —— 图形是没法背的。
 */
export const DEGRADE_PROMPT = [
  '不调用任何工具，只用纯文本把下面两个字画出来：测试',
  '',
  '要求：',
  '- 用 ASCII 字符（# | - 空格）拼成这两个汉字，左右并排；',
  '- 每个字至少 5 行高；',
  '- 不用 Unicode 制表符、不用 emoji、不用 markdown 表格；',
  '- 只输出图形本身，前后不要加任何解释。',
].join('\n')

/**
 * 第一条账号固定用这个 id：卡片里的旧代码（余额、用量）还写死着它，
 * 沿用下来就不用两边一起改。
 */
const LEGACY_ACCOUNT_ID = 'qwenwork'

/** 插件自己的状态（账号 + 关掉的模型），都存在 get-it-for-free/qwenwork.json。 */
function readState() {
  return loadStore()
}

/**
 * 只改一部分，其余原样写回。
 *
 * 以前这里是「整份 writeState({disabledModels})」—— 单份凭据时没事，多账号
 * 之后那样写会把 accounts 整个抹掉，所以一律走合并。
 */
function patchState(patch) {
  const current = readState()
  const merged = { ...current, ...(patch ?? {}) }
  const written = writeStore(merged)
  return written.ok === true ? written.store : merged
}

/** 目录里一条记录取 id：上游几个版本的字段名不一样，按顺序退。 */
function idOf(entry) {
  return String(entry?.key ?? entry?.id ?? entry?.model ?? entry?.modelKey ?? '').trim()
}

/** 目录里取显示名。 */
function nameOf(entry, id) {
  const raw = entry?.displayName ?? entry?.name ?? entry?.label
  const text = typeof raw === 'string' ? raw.trim() : ''
  return text === '' ? id : text
}

/**
 * 建立千问办公通道。
 *
 * 全程不主动联网：shim 是懒启动的（第一次真要发请求才监听），目录先用内置
 * 快照，所以没装 QwenWork 桌面端的机器也能把 provider 注册上、不拖累插件。
 *
 * @param options - 依赖。
 * @param options.logger - 日志（默认 console）。
 * @param options.onTopology - 目录/登录态变化时回调（用来重播选择器）。
 * @returns 运行时：`{ adapter, status, refresh, login, dispose }`。
 */
export function createQwenWork({ logger = console, onTopology = () => {}, readImage } = {}) {
  const catalog = createCatalogStore(FALLBACK_QWENWORK_MODELS)
  let shim = null
  let starting = null
  let disposed = false
  let lastError = ''
  /**
   * 「模型目录」这一类失败的原因，与 {@link lastError} **分开存**。
   *
   * 为什么不共用一个字段（2026-11-28 用户报障）：`reload()`（卡片上的「刷新模型」）
   * 失败时会写 `lastError`，而 `status()` 把它当作 `error` 交出去，卡片的
   * `login.poll` 又拿 `status.error` 判「这次登录成没成」。于是**一次模型目录拉取
   * 失败被报成「登录未完成：model list returned no usable models」** —— 账号其实
   * 已经接上了（卡片上 2/2），只是目录那一下没拉到。两类失败必须分开：
   * 登录/凭据类留在 `lastError`，目录/刷新类进 `modelError`。
   */
  let modelError = ''

  /**
   * 把一条账号的 token 换新并写回账号库。
   *
   * 服务端的 refresh_token 是单代际轮换的：换到新的就必须立刻落盘，否则下一次
   * 用的还是旧的那一只，直接被拒。失败就把原因留在 lastError，凭据原样退回。
   *
   * @param account - 账号条目
   * @returns 换过（或没换成功）的账号条目
   */
  async function refreshAccount(account) {
    const refreshToken = typeof account?.refreshToken === 'string' ? account.refreshToken : ''
    if (refreshToken === '') return account
    try {
      const refreshed = await requestTokenRefresh(refreshToken)
      const next = applyRefreshed(readState(), account.id, refreshed)
      if (next.account !== null) {
        writeStore(next.store)
        return next.account
      }
    } catch (error) {
      // 换不动不算致命：可能只是这台机器暂时没网，带着旧 token 先试一次。
      lastError = error?.message ?? String(error)
      logger.warn?.(`get-it-for-free: 千问办公账号续期失败（${account.nickname}）：${lastError}`)
    }
    return account
  }

  /**
   * 按 id 取账号；不给 id 就是当前 active 那一条。
   *
   * @param accountId - 指定账号（测试、查额度时用）
   */
  function findAccount(accountId) {
    const store = readState()
    if (typeof accountId === 'string' && accountId.trim() !== '') {
      return store.accounts.find(row => row.id === accountId.trim()) ?? null
    }
    return pickUsableAccount(store)
  }

  /**
   * 拿一份凭据：账号库里 active（或指定）的那一条，过期就顺手续期。
   *
   * 只有一种情况会去问接缝：这台机器还从没进过多账号形态、账号库里一条都没有
   * —— 那是 Windows 上靠桌面端登过录的老用户，白捡一份凭据。**一旦迁移过，
   * 账号库就是唯一真源**，删空也不再回退，否则删掉的号会自己复活。
   */
  async function resolveCredential(accountId) {
    const store = readState()
    let account = findAccount(accountId)
    if (account !== null && isAccountExpired(account) === true) {
      account = await refreshAccount(account)
    }
    if (account !== null) return accountCredential(account)

    if (store.managed === true) return undefined

    // 迁移前的老路：本地 device flow 文件 → Windows 桌面端凭据。
    const local = await getLocalCredential()
    if (local !== undefined) return local
    try {
      const fromApp = await getValidCredential()
      if (fromApp !== undefined && fromApp !== null) return fromApp
    } catch (error) {
      const message = error?.message ?? String(error)
      // 这两个词只说明「这台机器上没有 Windows 桌面端凭据」，不是故障。
      lastError = /APPDATA|DPAPI/.test(message) ? '还没登录千问办公' : message
    }
    return undefined
  }

  /** 正在进行的 device flow 登录（同一次只跑一个）。 */
  let loginRun = null

  /**
   * 起一次 device flow 登录：返回要给用户打开的地址，后台轮询到凭据落盘。
   *
   * 不 await 到登录完成 —— 卡片拿到 URL 就能显示，用户在浏览器里授权完，
   * 下一次 `status()` 自然就 signedIn 了。
   */
  function login() {
    if (loginRun !== null) return { url: loginRun.url, pending: true, accountId: loginRun.accountId }
    const state = { url: '', pending: true, error: '', accountId: '' }
    loginRun = state
    void startDeviceLogin({
      onUrl: url => {
        state.url = url
        logger.info?.('get-it-for-free: 千问办公登录地址已生成')
      },
    })
      .then(result => {
        state.url = state.url === '' ? result.url : state.url
        state.pending = false
        lastError = ''
        // 登录只负责把 token 拿回来，落到哪条账号由账号库决定。
        const added = admitAccount(result.credential, result.claims)
        state.accountId = added?.id ?? ''
        onTopology()
      })
      .catch(error => {
        state.pending = false
        state.error = error?.message ?? String(error)
        lastError = state.error
        logger.warn?.(`get-it-for-free: 千问办公登录失败：${state.error}`)
      })
      .finally(() => {
        if (loginRun === state) loginRun = null
      })
    return { url: state.url, pending: true }
  }

  /**
   * 一条凭据进账号库：同一个用户（uid 相同，退到 token 相同）就算已经在了，
   * 只更新 token —— 反复点登录不该在卡片上堆出一串自己。
   *
   * @param credential - device flow 回来的凭据
   * @param claims - 可选，JWT 载荷（没有就从 token 里解）
   */
  function admitAccount(credential, claims) {
    if (credential === undefined || credential === null) return null
    const jwt = claims ?? (typeof credential.token === 'string' ? decodeJwt(credential.token) : {})
    const user = credential.user ?? {}
    const uid = String(user.uid ?? user.id ?? jwt.user_id ?? jwt.sub ?? '')
    const store = readState()
    const existing = store.accounts.find(row => {
      const rowUid = String(row?.user?.uid ?? row?.user?.id ?? '')
      if (uid !== '' && rowUid !== '') return rowUid === uid
      return row.token === credential.token
    })
    const seed = {
      id: existing?.id ?? (store.accounts.length === 0 ? LEGACY_ACCOUNT_ID : mintAccountId()),
      nickname: existing?.nickname ?? user.name ?? user.username ?? jwt.username ?? jwt.email ?? '',
      token: credential.token,
      refreshToken: credential.refreshToken,
      expiresAt: credential.expiresAt,
      user: { ...(existing?.user ?? {}), ...user },
      loginDeviceId: credential.loginDeviceId ?? existing?.loginDeviceId ?? '',
      enabled: true,
      addedAt: existing?.addedAt ?? Date.now(),
      lastUsedAt: Date.now(),
    }
    const accounts = existing === undefined
      ? store.accounts.concat([seed])
      : store.accounts.map(row => (row.id === existing.id ? seed : row))
    const next = writeStore({
      ...store,
      accounts,
      activeAccountId: store.activeAccountId === '' ? seed.id : store.activeAccountId,
    })
    return next.store.accounts.find(row => row.id === seed.id) ?? null
  }

  /**
   * 换账号 = 换 token，所以 shim 里那条签名会话必须跟着重建。
   *
   * signer-session 自己只在 token 变化时重建（chat-shim.js 的 getSession），
   * 但那是「下一次请求」的事；账号这一侧换了之后旧 shim 还握着上一个账号的
   * 签名缓存，主动关掉最省心。
   */
  function recycleShim() {
    const closing = shim?.close
    shim = null
    if (typeof closing === 'function') Promise.resolve(closing()).catch(() => {})
  }

  /** 账号列表：只给前端看该看的字段，token 一个字母都不出去。 */
  function accountList() {
    const store = readState()
    return {
      accounts: store.accounts.map(row => publicAccount(row, store.activeAccountId)),
      activeAccountId: store.activeAccountId,
    }
  }

  /**
   * 新增账号：起一次 device flow，等用户在浏览器里授权。
   *
   * 跟 login() 的区别只是「多账号之后它有个明确的语义」：返回的那条 url 授完
   * 权就多一条账号，原来那条不动。
   */
  function accountCreate() {
    return login()
  }

  /**
   * 切换使用的账号。
   *
   * @param body - `{ accountId }`
   */
  async function accountUse(body) {
    const wanted = String(body?.accountId ?? '').trim()
    if (wanted === '') return { ok: false, error: '缺少 accountId' }
    const store = readState()
    const account = store.accounts.find(row => row.id === wanted)
    if (account === undefined) return { ok: false, error: '没有这个账号' }
    if (account.enabled === false) return { ok: false, error: '这个账号已被停用' }
    const next = writeStore({ ...store, activeAccountId: wanted })
    recycleShim()
    onTopology()
    // 顺手把 lastUsedAt 记上：卡片按它排序时「刚切过去的那个」要在最上面。
    return { ok: true, status: await status(), accounts: accountList().accounts, activeAccountId: next.store.activeAccountId }
  }

  /**
   * 改一条账号：昵称、启停。
   *
   * 停用的如果是当前账号，active 会自己退到下一条（写盘时 pickActiveId 干这事）。
   */
  async function accountUpdate(body) {
    const wanted = String(body?.accountId ?? '').trim()
    const patch = body?.patch ?? {}
    const store = readState()
    const account = store.accounts.find(row => row.id === wanted)
    if (account === undefined) return { ok: false, error: '没有这个账号' }
    const updated = { ...account }
    const nickname = typeof patch.nickname === 'string' ? patch.nickname.trim() : ''
    if (nickname !== '') updated.nickname = nickname.slice(0, 64)
    if (typeof patch.enabled === 'boolean') updated.enabled = patch.enabled
    const next = writeStore({
      ...store,
      accounts: store.accounts.map(row => (row.id === wanted ? updated : row)),
    })
    recycleShim()
    onTopology()
    return { ok: true, accounts: accountList().accounts, activeAccountId: next.store.activeAccountId }
  }

  /**
   * 删一条账号。
   *
   * 删的是当前账号时，active 自动落到下一条；删成空的话顺手把那份老的
   * 单份凭据文件也清掉 —— 不然它会在下次重启时把刚删的号带回来。
   */
  async function accountDelete(body) {
    const wanted = String(body?.accountId ?? '').trim()
    if (wanted === '') return { ok: false, error: '缺少 accountId' }
    const store = readState()
    if (store.accounts.some(row => row.id === wanted) !== true) {
      return { ok: false, error: '没有这个账号' }
    }
    const accounts = store.accounts.filter(row => row.id !== wanted)
    const next = writeStore({ ...store, accounts })
    if (accounts.length === 0 && wanted === LEGACY_ACCOUNT_ID) {
      // 迁移过来的那条就是那份旧文件本身，一起清掉，别留复活的口子。
      try {
        clearLocalCredential()
      } catch {
        /* 删不掉也就算了，反正账号库已经空 */
      }
    }
    recycleShim()
    onTopology()
    return { ok: true, accounts: accountList().accounts, activeAccountId: next.store.activeAccountId }
  }

  /** 懒启动本地 shim：失败就是失败，下次再试。 */
  async function ensureShim() {
    if (disposed) return null
    if (shim !== null) return shim
    if (starting !== null) return starting
    starting = (async () => {
      try {
        const started = await startChatShim({
          // 走接缝而不是直读磁盘：接缝内部处理 token 过期刷新与轮换回写，
          // 否则会和宿主里 t1 那一侧形成两套凭据代际。
          getCredential: () => resolveCredential(),
          logger,
        })
        shim = started
        lastError = ''
        logger.info?.(`get-it-for-free: 千问办公 shim 监听 127.0.0.1:${started.port}`)
        return started
      } catch (error) {
        lastError = error?.message ?? String(error)
        logger.warn?.(`get-it-for-free: 千问办公 shim 启动失败：${lastError}`)
        return null
      } finally {
        starting = null
      }
    })()
    return starting
  }

  /**
   * 拉一次目录。失败不算错：内置快照继续用。
   *
   * @param force - 忽略 TTL 强制拉。
   */
  async function refresh(force = false) {
    if (disposed || catalog.shouldRefresh(force) !== true) return catalog.models()
    try {
      const credential = await resolveCredential()
      if (credential === undefined || credential === null) return catalog.models()
      const next = await catalog.refresh({ credential })
      if (Array.isArray(next) && next.length > 0) onTopology()
    } catch (error) {
      logger.warn?.(`get-it-for-free: 千问办公模型目录刷新失败：${error?.message ?? error}`)
    }
    return catalog.models()
  }

  /** 关掉的模型集合：每次现读，用户在另一处改完立刻生效。 */
  function disabledSet() {
    return new Set(readState().disabledModels)
  }

  /**
   * 该模型接受的输入模态。
   *
   * 两个条件同时成立才声明 `image`：**目录说它支持视觉**（`is_vl`）**且真的能读
   * 附件字节**（宿主给了 `readImage`）。只满足前者会让 DSH 在附件准入阶段放行、
   * 再由下游报「image input requires the attachment service」，比直接声明不支持
   * 更难查；只满足后者又会给纯文本模型塞图。任一不成立就退回 `['text']`。
   */
  function modalitiesOf(entry) {
    return typeof readImage === 'function' && entry?.supportsImages === true ? ['text', 'image'] : ['text']
  }

  /**
   * 该模型的上下文窗口。
   *
   * 目录里每个模型都带自己的 `max_input_tokens`（`context_config` 兜底）；
   * 以前这里对所有模型硬给 1M，目录里只声明 200K 的模型也会被 DSH 认定成
   * 1M —— 于是超长上下文照发，上游按 200K 校验后拒绝。
   */
  function contextWindowOf(entry) {
    const value = Number(entry?.contextWindow)
    return Number.isFinite(value) && value > 0 ? value : MAX_INPUT_TOKENS
  }

  /** 卡片要的只读状态。 */
  async function status() {
    let signedIn = false
    let account = null
    try {
      const credential = await resolveCredential()
      signedIn = credential !== undefined && credential !== null
      if (signedIn) account = describeHold(credential) ?? null
    } catch (error) {
      lastError = error?.message ?? String(error)
    }
    const models = catalog.models()
    const disabled = disabledSet()
    const list = accountList()
    return {
      provider: QWENWORK_PROVIDER,
      displayName: QWENWORK_DISPLAY_NAME,
      signedIn,
      account,
      // 卡片上的账号块读这两项：accounts 里没有 token，可以放心落缓存。
      accounts: list.accounts,
      activeAccountId: list.activeAccountId,
      models: models.length,
      modelNames: models.map(entry => nameOf(entry, idOf(entry))).filter(name => name !== ''),
      // ChannelCard 读这一份：modelNames 保留给旧调用（它没有开关状态）。
      modelList: models
        .map(entry => {
          const id = idOf(entry)
          if (id === '') return null
          return {
            id,
            name: nameOf(entry, id),
            disabled: disabled.has(id),
            dead: false,
            // 上游把这条标了 `enable: false` = 这个账号当前用不了它（实测就是
            // 免费额度耗尽，见 catalog.js 的实测记录）。照样列出、只标不关：
            // 额度恢复了上游自己会改回 true，我们没有理由替它把模型藏起来。
            ...(entry?.upstreamDisabled === true ? { quotaBlocked: true } : {}),
          }
        })
        .filter(row => row !== null),
      shimPort: shim?.port ?? null,
      login: loginRun === null ? null : { url: loginRun.url, pending: loginRun.pending },
      // 登录/凭据类失败。卡片的 login.poll 只读这一项判「这次登录成没成」。
      error: lastError === '' ? undefined : lastError,
      // 模型目录/刷新类失败。与上面分开，免得一次目录拉取失败被报成「登录未完成」。
      refreshError: modelError === '' ? undefined : modelError,
    }
  }

  /**
   * 思考强度的落点：输出上限。
   *
   * 上游（gateway.qwenwork.cn）对 `reasoning_effort` / `enable_thinking` /
   * `is_reasoning` 一律无视（2026-11-08 实测，见 models.js 的注释）。这条线路
   * 唯一真生效的控制量是 `parameters.max_tokens`：思考量与它同向变化
   * （src/effort.js 2026-09-24 的对照实验：64 token 上限把 reasoning 从
   * 约 397 压到约 63）。所以档位映射成上限，而不是往请求里塞假字段。
   *
   * 未选档位时保持历史行为（整窗给答案），不让菜单反过来削减默认额度。
   */
  const EFFORT_CEILING = { low: 4096, medium: 8192, high: MAX_OUTPUT_TOKENS }
  // 宿主只认对象数组：normalizeModelInfo 逐条校验 effort.id / effort.name，
  // 字符串数组会让 id 变成 undefined，整组模型报
  // "adapter returned invalid or duplicate reasoning effort metadata"。
  const EFFORT_IDS = Object.keys(EFFORT_CEILING)
  const EFFORT_MENU = EFFORT_IDS.map(id => ({ id, name: id }))

  function outputCeiling(effort, requested) {
    const key = typeof effort === 'string' ? effort.trim().toLowerCase() : ''
    const rung = EFFORT_CEILING[key] ?? MAX_OUTPUT_TOKENS
    const asked = Number(requested)
    const bounded = Number.isFinite(asked) && asked > 0 ? Math.min(rung, asked) : rung
    return Math.max(1024, Math.trunc(bounded))
  }

  /**
   * 这一轮消息里引用到的图片，读成 `attachmentId → data URL` 表。
   *
   * 为什么要有这一趟：`toChatMessages` 的第二个参数是**同步**的
   * `resolveImage(attachment)`（见 src/messages.js 的 `imageDataUrl`），而附件
   * 字节只能异步取（宿主的 attachments 服务）。不先读成表就只能传 `undefined`，
   * 于是图被静默丢掉 —— 宿主以为发出去了，模型一个字都没看到。
   */
  async function readImageDataUrls(messages) {
    const urls = new Map()
    if (typeof readImage !== 'function') return urls
    const refs = new Map()
    const walk = content => {
      for (const block of Array.isArray(content) ? content : []) {
        if (block === null || typeof block !== 'object') continue
        if (block.type === 'image' && block.offloaded !== true && typeof block.attachment?.attachmentId === 'string') {
          refs.set(block.attachment.attachmentId, block.attachment)
          continue
        }
        if (block.type === 'tool-result' && Array.isArray(block.content)) walk(block.content)
      }
    }
    for (const message of messages ?? []) walk(message?.content)
    for (const [id, ref] of refs) {
      try {
        const image = await readImage(ref)
        if (image?.data !== undefined && image.data !== null) {
          const mediaType = typeof image.mediaType === 'string' && image.mediaType !== '' ? image.mediaType : 'image/png'
          urls.set(id, `data:${mediaType};base64,${Buffer.from(image.data).toString('base64')}`)
        }
      } catch (error) {
        // 读不出来就让这一张图缺席，不能把整轮打掉：`toChatMessages` 会记
        // image-dropped，模型至少知道「这里本来有图」。
        logger.warn?.(`get-it-for-free: 千问办公读图失败（${id}）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return urls
  }

  /**
   * 把宿主的一轮请求翻成 shim 的 OpenAI 请求体。
   *
   * 工具必须一并透传：不透传模型收不到 schema，会自己编一段自由文本冒充调用。
   */
  async function buildBody(options, modelId) {
    const images = await readImageDataUrls(options?.messages)
    const body = {
      model: modelId,
      messages: toChatMessages(options?.messages, attachment => images.get(String(attachment?.attachmentId ?? '')), []),
      stream: true,
      max_tokens: outputCeiling(options?.reasoningEffort, options?.maxTokens),
    }
    const tools = toToolDefs(options?.tools, 'chat')
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools
      body.tool_choice = 'auto'
    }
    return body
  }

  /** 一次真实的流式回合。 */
  async function* stream(options, modelId) {
    const running = await ensureShim()
    if (running === null) {
      throw new Error(
        `千问办公还没接上：先在本机 QwenWork 桌面端登录一次（${lastError === '' ? '未找到凭据' : lastError}）`,
      )
    }
    const channel = createChannel()
    const controller = new AbortController()
    const signal = options?.signal
    if (signal !== undefined && signal !== null) {
      if (signal.aborted === true) { try { controller.abort() } catch { /* 已经断了 */ } }
      // abort 回调里不能抛：宿主对未捕获异常直接 process.exit（2026-11-28 闪退
      // `dsh: fatal load failure: DOMException [AbortError]` 就是从这一行出去的）。
      // `controller.abort()` 会同步派发事件，下游 shim fetch 里若有 throwIfAborted
      // 一类的代码，异常会穿过这里一路冒到 event_target，再被 Node 当成未捕获。
      else signal.addEventListener('abort', () => { try { controller.abort() } catch { /* 已经断了 */ } }, { once: true })
    }

    void (async () => {
      let response
      try {
        response = await fetch(running.baseUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${running.sharedSecret}`,
            accept: 'text/event-stream',
          },
          body: JSON.stringify(await buildBody(options, modelId)),
          signal: controller.signal,
        })
      } catch (error) {
        channel.push(new Error(`千问办公：本地 shim 请求失败（${error?.message ?? error}）`))
        return
      }
      if (!response.ok || response.body === null) {
        const text = await response.text().catch(() => '')
        channel.push(new Error(`千问办公：上游返回 ${response.status} ${text.slice(0, 200)}`))
        return
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done === true) break
          buffer += decoder.decode(value, { stream: true })
          let cut = buffer.indexOf('\n\n')
          while (cut !== -1) {
            const frame = buffer.slice(0, cut)
            buffer = buffer.slice(cut + 2)
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data:')) continue
              const payload = line.slice(5).trim()
              if (payload === '') continue
              if (payload === '[DONE]') {
                channel.push(undefined)
                return
              }
              channel.push(payload)
            }
            cut = buffer.indexOf('\n\n')
          }
        }
        channel.push(undefined)
      } catch (error) {
        channel.push(error instanceof Error ? error : new Error(String(error)))
      } finally {
        try {
          reader.cancel()
        } catch {
          /* 已经关了 */
        }
      }
    })()

    // readStream 只把上游的 finish 记进快照，不产出 finish 块 —— 而宿主的块协议
    // 靠 finish 块收尾。以前这里直接结束，网关于是判定「流没结束就断了」，
    // 统一回 502 incomplete_stream（即使正文已经正常吐完）。
    const outcome = yield* readStream(channel.read(), 'chat', new Map(), () => Date.now(), {})
    if (outcome.sawUsage === true) yield { type: 'usage', usage: outcome.usage }
    yield { type: 'finish', reason: outcome.brokenToolCall === true ? { kind: 'max-tokens' } : finishReason(outcome.finish) }
  }

  async function resolveModel(provider, model) {
    const id = String(model ?? '')
    // 关掉的模型不进目录：这里同样按「没这个条目」处理，名字退回裸 id。
    // 不直接抛错 —— 已经选中它的会话还在一轮里，替换它的应该是选择器
    // 里的消失，而不是回合中途的 TypeError。
    const disabled = disabledSet()
    const entry = disabled.has(id) ? undefined : catalog.models().find(row => idOf(row) === id)
    const name = entry === undefined ? id : nameOf(entry, id)
    return {
      provider,
      id,
      name,
      inputModalities: modalitiesOf(entry),
      context: { contextWindow: contextWindowOf(entry) },
      defaultMaxTokens: MAX_OUTPUT_TOKENS,
      // 思考强度菜单：档位只在 max_tokens 上落地（见 outputCeiling）。
      reasoning: { efforts: EFFORT_MENU, defaultEffort: 'medium' },
    }
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: QWENWORK_DISPLAY_NAME }
    },

    // 这几个宿主会无守卫地调用：缺一个就是 TypeError，路由整体挂不上。
    /**
     * 重试策略。
     *
     * 以前这里回 `undefined`，等于告诉宿主「这类失败都别重试」。代价在千问办公
     * 身上特别明显：上游的**排队**（`10605`）和**模型池打满**（`All models
     * failed`）都长成一枚 503，`upstream-errors.js` 也已经把它们归一成
     * `QUEUED` / `MODEL_POOL_BUSY`，但没人把这些码报给宿主，宿主第一下就放弃
     * —— 现象是「多轮跑到一半突然停」，而账号额度还充足。
     *
     * 码集合与 `src/adapter.js` 的同款策略保持一致（那份是实测过的形状：
     * 策略对象是**已解析的完整对象**，退避字段必须在顶层，塞进 `backoff` 里
     * 会让每次调度延迟变成 NaN，durable 日志直接拒收）。
     *
     * `RATE_LIMIT` 刻意不在里面：429 对我们只有一个来源 —— 额度真的用完了，
     * 重试只会把同一面墙撞三次。
     */
    providerRetryPolicy() {
      return Object.freeze({
        mode: 'normal',
        maxRetries: 2,
        retryableCodes: Object.freeze(['EMPTY_RESPONSE', 'SERVER', 'TIMEOUT', 'TRANSPORT']),
        initialDelayMs: 700,
        maxDelayMs: 8000,
        jitterRatio: 0.2,
      })
    },

    imageRequestPricing() {
      return undefined
    },

    imageRequestTarget(provider, model, image) {
      return { width: image.width, height: image.height }
    },

    async listModels(provider) {
      const models = catalog.models()
      const disabled = disabledSet()
      return models
        .map(entry => {
          const id = idOf(entry)
          if (id === '' || disabled.has(id)) return null
          return {
            provider,
            id,
            name: nameOf(entry, id),
            description: '千问办公 · 桌面端额度',
            // 与 resolveModel 同源：两处不一致会让选择器和真实请求对不上
            // （目录说能看图、请求时又说不能，图在准入阶段就被拦）。
            inputModalities: modalitiesOf(entry),
            context: { contextWindow: contextWindowOf(entry) },
            reasoning: { efforts: EFFORT_MENU, defaultEffort: 'medium' },
          }
        })
        .filter(row => row !== null)
    },

    resolveModel,

    stream(options) {
      return stream(options, String(options?.model ?? ''))
    },

    async prepareCall(provider, model) {
      return {
        model: await resolveModel(provider, model),
        stream: options => stream(options, model),
      }
    },
  }

  // 挂载后补一次目录与 shim：宿主挂载那一问只能吃内置快照。
  /**
   * 卡片「刷新余额」：一次问清额度、用量、套餐。
   *
   * 千问办公的额度只在服务端：本机只有 device token，没有余额副本。所以这条
   * 路径必须真的发一次请求。失败也回一条能读的原因，让卡片自己说明白，而不是
   * 空着——空着的时候用户只能猜是没登录还是接口挂了。
   */
  async function quota(accountId) {
    // 失败也要带上 accountId：卡片按账号分行显示，出错的那一行得能对上号。
    const asked = findAccount(accountId)
    try {
      const store = readState()
      const account = asked
      if (account === null) {
        // 还没进多账号形态：交给接缝，它会自己读那份单份凭据并处理刷新。
        if (store.managed === true) {
          return { signedIn: false, error: '还没登录千问办公', at: Date.now() }
        }
        const overview = await getAccountContext({})
        return {
          signedIn: true,
          accountId: null,
          quota: overview?.quota ?? null,
          usage: overview?.usage ?? null,
          plan: overview?.plan ?? null,
          degraded: overview?.degraded === true,
          at: Date.now(),
        }
      }

      // 多账号之后额度必须按「这一条账号的 token」问：接缝读的是那份单份
      // 凭据文件，问出来的永远是它自己那个号，卡片上就会张冠李戴。
      const credential = accountCredential(
        isAccountExpired(account) === true ? await refreshAccount(account) : account,
      )
      const baseUrl = resolveGatewayEndpoint(credential)
      const overview = await fetchAccountOverview(credential.token, {
        baseUrl,
        fetchImpl: relaxTlsForVpc(baseUrl),
      })
      return {
        signedIn: true,
        accountId: account.id,
        quota: overview?.quota ?? null,
        usage: overview?.usage ?? null,
        plan: overview?.plan ?? null,
        degraded: overview?.degraded === true,
        at: Date.now(),
      }
    } catch (error) {
      return {
        signedIn: false,
        accountId: asked?.id ?? null,
        error: error?.message ?? String(error),
        at: Date.now(),
      }
    }
  }

  /**
   * 卡片「续期」：强制用 refresh_token 换一次新 token。
   *
   * 和额度查询分开的理由：服务端的 refresh_token 是单代际轮换的，换一次就把
   * 旧的不认了。这种事只该在用户明确点「续期」时发生，不能藏在定时任务里。
   */
  async function renew(accountId) {
    const account = findAccount(accountId)
    if (account === null) {
      // 老路：只有那份单份凭据时，续期还是交给接缝去刷。
      try {
        await getValidToken({ forceRefresh: true })
        return { ok: true, refreshed: true, status: await status() }
      } catch (error) {
        return { ok: false, error: error?.message ?? String(error), status: await status() }
      }
    }
    if (String(account.refreshToken ?? '') === '') {
      return { ok: false, error: '这条账号没有 refresh token，需要重新登录一次', status: await status() }
    }
    const next = await refreshAccount(account)
    const refreshed = next.token !== account.token
    return {
      ok: refreshed,
      refreshed,
      accountId: account.id,
      error: refreshed ? undefined : (lastError === '' ? '续期没有换到新 token' : lastError),
      status: await status(),
    }
  }

  /**
   * 模型开关：改状态文件后重播选择器。
   *
   * 千问办公的上游一次请求就带一个 model key，所以「关掉」只等于「不在面板
   * 和选择器里列它」，不动别的东西。返回新的一份黑名单给调用方回显。
   */
  function setModelDisabled(modelId, disabled = true) {
    const id = String(modelId ?? '').trim()
    if (id === '') return { disabledModels: readState().disabledModels }
    const current = new Set(readState().disabledModels)
    if (disabled === true) current.add(id)
    else current.delete(id)
    // 只合 disabledModels：整份覆盖会把 accounts 一起抹掉。
    patchState({ disabledModels: [...current] })
    onTopology()
    return { disabledModels: [...current] }
  }

  /** 一键全关 / 全开：名单取自当前目录，别关掉一个不存在的 id。 */
  function setAllModelsDisabled(disabled = true) {
    const current = new Set(readState().disabledModels)
    if (disabled === true) {
      for (const entry of catalog.models()) {
        const id = idOf(entry)
        if (id !== '') current.add(id)
      }
    } else {
      for (const entry of catalog.models()) current.delete(idOf(entry))
    }
    patchState({ disabledModels: [...current] })
    onTopology()
    return { disabledModels: [...current] }
  }

  /** 账号显示名：只为卡片上那一行「账号 xxx」，失败就当没有。 */
  async function accountName() {
    try {
      const credential = await resolveCredential()
      const hold = describeHold(credential)
      return typeof hold?.name === 'string' ? hold.name : ''
    } catch {
      return ''
    }
  }

  /**
   * 发一次不带工具的请求，收完整段文本。
   *
   * 为什么不复用 `stream()`：那条路要走宿主的 transcript 结构（工具、附件、
   * 块索引），而这里要的就是「一个字一个字吐出来的原文」+ 两个时间点。
   * 走同一份 shim，只是请求体更瘦。
   */
  async function runPlain({ modelId, messages, maxTokens, timeoutMs }) {
    const running = await ensureShim()
    if (running === null) {
      return { ok: false, message: lastError === '' ? '千问办公还没接上：先登录一次' : lastError }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    const startedAt = Date.now()
    let firstMs = 0
    let text = ''
    try {
      const response = await fetch(running.baseUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${running.sharedSecret}`,
          accept: 'text/event-stream',
        },
        body: JSON.stringify({ model: modelId, messages, stream: true, max_tokens: maxTokens }),
        signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        const detail = await response.text().catch(() => '')
        return { ok: false, message: `上游返回 ${response.status} ${detail.slice(0, 200)}`.trim() }
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done === true) break
        buffer += decoder.decode(value, { stream: true })
        let cut = buffer.indexOf('\n\n')
        while (cut !== -1) {
          const frame = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (payload === '' || payload === '[DONE]') continue
            let parsed
            try {
              parsed = JSON.parse(payload)
            } catch {
              continue
            }
            const delta = parsed?.choices?.[0]?.delta?.content
            if (typeof delta === 'string' && delta !== '') {
              if (firstMs === 0) firstMs = Date.now() - startedAt
              text += delta
            }
          }
          cut = buffer.indexOf('\n\n')
        }
      }
      try {
        // 看完就松手：上游可能还挂着连接，别让 readLoop 陪它到最后。
        void reader.cancel().catch(() => {})
      } catch {
        /* 已经关了 */
      }
      return { ok: true, text, firstMs, totalMs: Date.now() - startedAt }
    } catch (error) {
      const aborted = controller.signal.aborted === true
      return {
        ok: false,
        firstMs,
        totalMs: Date.now() - startedAt,
        message: aborted
          ? `等了 ${Math.round(timeoutMs / 1000)} 秒还没回完`
          : `请求失败：${error?.message ?? error}`,
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 卡片上的「降智测试」：真发一次请求，让模型画 ASCII 的「测试」。
   *
   * 图形背不出来，所以能画出像样两个字的就是正常模型；只回一段解释、
   * 或者干脆调工具的，一眼就知道这次被降智了。
   */
  async function degrade(modelId) {
    const id = String(modelId ?? '').trim()
    if (id === '') return { ok: false, modelId: id, message: '没指定要测哪个模型' }
    const nickname = await accountName()
    const result = await runPlain({
      modelId: id,
      messages: [
        { role: 'system', content: DEGRADE_SYSTEM },
        { role: 'user', content: DEGRADE_PROMPT },
      ],
      maxTokens: 2048,
      timeoutMs: DEGRADE_TIMEOUT_MS,
    })
    if (result.ok !== true) {
      return { ok: false, modelId: id, message: String(result.message ?? '失败') }
    }
    const answer = {
      ok: result.text !== '',
      modelId: id,
      nickname,
      text: result.text,
      firstMs: result.firstMs,
      totalMs: result.totalMs,
    }
    // 空回复也是「不 ok」，但要带上已经花掉的时间，别让卡片显示 0 毫秒。
    if (answer.ok !== true) answer.message = '模型一个字都没吐'
    return answer
  }

  /**
   * 卡片上的「账号测试」：比降智测试轻一个量级，只确认这条路还通。
   *
   * 拿不到 shim 或没有凭据都不算异常，回一条能读的原因给卡片。
   */
  async function test(accountId) {
    const startedAt = Date.now()
    const wanted = typeof accountId === 'string' ? accountId.trim() : ''
    // 卡片可以对**任意一条**账号点测试。当前账号走真发一次消息（下面的老路）；
    // 别的账号不能换 shim ——「切过去」是用户的决定，不是点测试的副作用 ——
    // 所以只用它自己的 token 问一次账号接口，确认这条还活着。
    const active = pickUsableAccount(readState())
    if (wanted !== '' && active?.id !== wanted) {
      let other = findAccount(wanted)
      if (other === null) return { ok: false, ms: Date.now() - startedAt, message: '没有这个账号' }
      if (isAccountExpired(other) === true) other = await refreshAccount(other)
      const boxed = accountCredential(other)
      const base = resolveGatewayEndpoint(boxed)
      try {
        await fetchAccountOverview(boxed.token, { baseUrl: base, fetchImpl: relaxTlsForVpc(base) })
        return { ok: true, ms: Date.now() - startedAt, message: 'token 有效（非当前账号，只验了鉴权）' }
      } catch (error) {
        return { ok: false, ms: Date.now() - startedAt, message: String(error?.message ?? error).slice(0, 120) }
      }
    }
    let credential
    try {
      credential = await resolveCredential()
    } catch (error) {
      credential = undefined
      lastError = error?.message ?? String(error)
    }
    if (credential === undefined || credential === null) {
      return { ok: false, ms: Date.now() - startedAt, message: '还没有登录千问办公' }
    }
    const models = catalog.models().filter(entry => idOf(entry) !== '')
    if (models.length === 0) {
      return { ok: false, ms: Date.now() - startedAt, message: '目录里一个模型都没有' }
    }
    const disabled = disabledSet()
    const pick = models.find(entry => !disabled.has(idOf(entry))) ?? models[0]
    const result = await runPlain({
      modelId: idOf(pick),
      messages: [{ role: 'user', content: '只回两个字：在的' }],
      maxTokens: 64,
      timeoutMs: PROBE_TIMEOUT_MS,
    })
    const ms = result.ok === true ? result.totalMs : Date.now() - startedAt
    return {
      ok: result.ok === true && result.text !== '',
      ms,
      message: result.ok === true
        ? (result.text === '' ? '回来了但一个字都没有' : String(result.text).slice(0, 80))
        : String(result.message ?? '失败'),
    }
  }

  const prime = setTimeout(() => {
    void refresh(false)
    void ensureShim()
  }, 3_000)
  if (typeof prime.unref === 'function') prime.unref()

  return {
    adapter,
    status,
    refresh,
    login,
    quota,
    renew,
    setModelDisabled,
    setAllModelsDisabled,
    degrade,
    test,

    /**
     * 退出登录：删掉「当前这条」账号，shim 也跟着重来。
     *
     * 多账号之后不能再一把清空 —— 用户点退出指的是卡片上正在用的那个号，
     * 其他号还得在。库空了才顺手清那份老的单份凭据文件。
     */
    async logout() {
      const store = readState()
      const account = pickUsableAccount(store)
      if (account === null) {
        clearLocalCredential()
        recycleShim()
        onTopology()
      } else {
        // accountDelete 里已经关过 shim、重播过拓扑了，不重复做。
        await accountDelete({ accountId: account.id })
      }
      return status()
    },

    // 账号面板要的那几个动作。全部只吃纯数据（前端 fetch 过来的 body），
    // 不摸 fs、不碰 token：token 只在这一层里进出。
    accounts() {
      return accountList()
    },
    accountCreate,
    accountUse,
    accountUpdate,
    accountDelete,

    /**
     * 让卡片上的「刷新模型」走同一条路径。
     *
     * 这里必须等目录真的拉回来：原来 catalog.refresh 是 fire-and-forget，
     * 点击后立刻返回旧目录，用户看到的就是「点了没反应」。拉失败也只记在
     * modelError 里，不把整张卡弹成失败。
     */
    async reload() {
      // 先清空上一次的失败原因：卡片读 status.refreshError 判断这次到底成没成，
      // 留着旧错误会让一次成功的刷新继续弹红。
      //
      // ⚠️ 只清 `modelError`，**不动** `lastError`：后者是登录/凭据类失败的槽位，
      // 点「刷新模型」不该把一条真实的登录报错抹掉（也不该把自己写进去伪装成
      // 登录失败 —— 这正是 2026-11-28 那次「登录未完成」的成因）。
      modelError = ''
      try {
        const credential = await resolveCredential()
        if (credential === undefined || credential === null) {
          // 没凭据时这次点击什么都没发生。留空 refreshError 会让卡片判成「已刷新」，
          // 而模型列表一条都不会变。
          modelError = '千问办公还没接上：先在本机 QwenWork 桌面端登录一次'
          return status()
        }
        const next = await catalog.refresh({ credential })
        if (Array.isArray(next) && next.length > 0) onTopology()
        // 用真实目录说话：拉完还是 0 条就留原因，别回一句空 error 让卡片报成功。
        modelError = catalog.models().length === 0 ? '千问办公没有返回任何模型' : ''
      } catch (error) {
        modelError = error?.message ?? String(error)
        logger.warn?.(`get-it-for-free: 千问办公刷新模型失败：${modelError}`)
      }
      return status()
    },
    dispose() {
      disposed = true
      clearTimeout(prime)
      const closing = shim?.close
      shim = null
      if (typeof closing === 'function') Promise.resolve(closing()).catch(() => {})
    },
  }
}
