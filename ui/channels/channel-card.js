import { h, Fragment, useState, useEffect, useRef, useCallback } from '../react.js'
import { ago, kilo } from '../state.js'
import { post } from '../rpc.js'
import {
  CHANNEL_CREDITS,
  AUTO_MODEL_REFRESH_MS,
  AUTO_MODEL_REFRESH,
  sameChannelTransport,
  channelTransport,
} from './registry.js'
import { DailyLoginRow } from './meoo-web-rpc.js'

function closeLoginPopup(popup) {
  try { if (popup && !popup.closed) popup.close() } catch { /* best effort */ }
}
function expiryText(entry, t) {
  if (!Number.isFinite(entry?.expiresAt) || entry.expiresAt <= 0) return t('chan.expires.never')
  return ago(entry.expiresAt, t.locale)
}
function authExpiryBadge(entry, t) {
// 续期被上游判为已失效（refresh_token 已作废或已被用掉）时，JWT 里的 exp 还没到也不代表还能用。
  if (entry?.needsRelogin === true || entry?.dead === true) {
    return h('span', {
      className: 'ofm_tagpill authdanger',
      title: t('chan.auth.needsRelogin'),
    }, t('chan.auth.needsRelogin'))
  }
  const days = entry?.authDaysLeft
  if (!Number.isFinite(days)) return null
  const at = typeof entry?.authExpiresAt === 'string' ? Date.parse(entry.authExpiresAt) : Number.NaN
  const date = Number.isFinite(at) ? new Date(at).toLocaleDateString(t.locale) : '—'
  if (days <= 0) return h('span', { className: 'ofm_tagpill authdanger', title: t('chan.auth.hint') }, t('chan.auth.expired').replace('{date}', date))
  const text = t(days <= 7 ? 'chan.auth.expiring' : 'chan.auth.expiry').replace('{date}', date).replace('{days}', String(days))
  const cls = days <= 3 ? 'ofm_tagpill authdanger' : days <= 7 ? 'ofm_tagpill authwarn' : 'ofm_tagpill'
  return h('span', { className: cls, title: t('chan.auth.hint') }, text)
}
function ChannelCard(props) {
  const { channel, status, rpc, t, onError, onChanged, onRemove, autoLogin = false, onAutoSettled } = props
// 账号区默认展开。折叠着的时候，每行账号的「测试 / 刷新 / 停用 / 删除」全被
  const [open, setOpen] = useState('accounts')
  const [apiKeyOpen, setApiKeyOpen] = useState(false)
  const [accounts, setAccounts] = useState(undefined)
  const [models, setModels] = useState(undefined)
  const [modelMeta, setModelMeta] = useState({})
  const [credits, setCredits] = useState(undefined)
  const [balances, setBalances] = useState(undefined)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef(null)
  const flashNotice = useCallback(text => {
    setNotice(text)
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null
// 只清自己写的那句：期间若被别的文案覆盖，不能把别人的话删掉。
      setNotice(current => current === text ? '' : current)
    }, 4000)
  }, [])
  useEffect(() => () => {
    if (noticeTimer.current !== null) { clearTimeout(noticeTimer.current); noticeTimer.current = null }
  }, [])
  const [login, setLogin] = useState(null)
// 但 hooks 不能写在条件里，所以状态挂在这张卡上，拉取按 channel.id 自己收手。
  const [apiKeyState, setApiKeyState] = useState(undefined)
  const [apiKeyText, setApiKeyText] = useState('')
  const [apiKeyNote, setApiKeyNote] = useState('')
  const [apiKeyBusy, setApiKeyBusy] = useState('')
  useEffect(() => {
    if (channel.id !== 'meoo-web' || typeof rpc !== 'function') return undefined
    let alive = true
    Promise.resolve()
      .then(() => rpc('apikey.status', { provider: channel.id }))
      .then(value => { if (alive) setApiKeyState(value) })
      .catch(() => { if (alive) setApiKeyState({ has: false, prefix: '', length: 0, path: '', error: '' }) })
    return () => { alive = false }
  }, [channel.id, rpc])
// 下面那句人话里（宿主已经翻好了），不弹「操作失败」把理由吞掉。
  const runApiKeyAction = useCallback(async (action, payload) => {
    if (apiKeyBusy !== '') return
    setApiKeyBusy(action); setApiKeyNote('')
    try {
      const value = await rpc(action, { provider: channel.id, ...(payload ?? {}) }, action === 'apikey.auto' ? 120_000 : 90_000)
      if (value?.ok === false || value?.needsText === true) {
        const reason = typeof value?.error === 'string' && value.error !== ''
          ? value.error
          : value?.needsText === true ? t('chan.meooweb.apikey.empty') : '—'
        setApiKeyNote(t('chan.meooweb.apikey.failed').replace('{reason}', reason))
        return
      }
      setApiKeyState(value)
      setApiKeyText('')
      if (action === 'apikey.auto') setApiKeyNote(t('chan.meooweb.apikey.autoDone').replace('{prefix}', String(value?.prefix ?? '')))
      else if (action === 'apikey.clear') setApiKeyNote(t('chan.meooweb.apikey.cleared'))
      else setApiKeyNote(t('chan.meooweb.apikey.saved').replace('{count}', String(Array.isArray(value?.models) ? value.models.length : 0)))
      onChanged()
    } catch (error) {
      setApiKeyNote(t('chan.meooweb.apikey.failed').replace('{reason}', String(error?.message ?? error).slice(0, 160)))
    } finally { setApiKeyBusy('') }
  }, [apiKeyBusy, rpc, channel.id, t, onChanged])
// 每日登录积分那一行：只在 meoo-web 上取状态。宿主没有这件事时 supported:false，
  const [daily, setDaily] = useState(undefined)
  const [dailyBusy, setDailyBusy] = useState('')
  useEffect(() => {
    if (channel.id !== 'meoo-web' || typeof rpc !== 'function') return undefined
    let alive = true
    Promise.resolve()
      .then(() => rpc('dailyLogin.state', { provider: channel.id }))
      .then(value => { if (alive) setDaily(value) })
      .catch(() => { if (alive) setDaily({ supported: false, auto: false, last: null }) })
    return () => { alive = false }
  }, [channel.id, rpc])
  const runDailyLogin = useCallback(async () => {
    if (dailyBusy !== '') return
    setDailyBusy('run')
    try {
      const value = await rpc('dailyLogin.run', { provider: channel.id }, 120_000)
// 老宿主：方法缺失。整行收起，不留一句「操作失败」。
      if (value?.unsupported === true) { setDaily({ supported: false, auto: false, last: null }); return }
      setDaily(current => ({
        ...(current ?? { supported: true, auto: false, amount: 2000 }),
        ...(Number.isFinite(Number(value?.amount)) ? { amount: Number(value.amount) } : {}),
        last: value?.last ?? current?.last ?? null,
        today: typeof value?.today === 'string' ? value.today : current?.today,
      }))
    } catch (error) {
      setDaily(current => ({
        ...(current ?? { supported: true, auto: false, amount: 2000 }),
        last: { day: '', result: 'failed', at: '', error: String(error?.message ?? error).slice(0, 160) },
      }))
    } finally { setDailyBusy('') }
  }, [dailyBusy, rpc, channel.id])
// 只有真写失败才冒到卡片顶上的错误条 —— 老宿主缺方法算 unsupported，不算失败。
  const toggleDailyAuto = useCallback(async enabled => {
    if (dailyBusy !== '') return
    setDailyBusy('auto')
    try {
      const value = await rpc('dailyLogin.auto', { provider: channel.id, enabled }, 30_000)
      if (value?.unsupported === true) setDaily(current => ({ ...(current ?? {}), autoWritable: false }))
      else if (value?.ok === false) onError(channel, new Error(String(value?.error ?? '自动领取开关没写进去')))
      else setDaily(current => ({ ...(current ?? {}), auto: value?.auto === true }))
    } catch (error) { onError(channel, error) } finally { setDailyBusy('') }
  }, [dailyBusy, rpc, channel.id, channel, onError])
// 不看它嘴上说自己是什么，看它到底能不能照着简单指令动手。
  const [degrade, setDegrade] = useState(null)
  const runDegrade = useCallback(async (model) => {
    const name = model.name ?? model.id
    setDegrade({ modelId: model.id, name, running: true })
    try {
      const value = await rpc('degrade.test', { provider: channel.id, modelId: model.id }, 240_000)
      setDegrade({ modelId: model.id, name, running: false, value })
    } catch (error) {
      setDegrade({ modelId: model.id, name, running: false, value: { ok: false, message: String(error?.message ?? error) } })
    }
  }, [rpc, channel.id])
  const modelBatchPending = useRef(false)
  const [balanceError, setBalanceError] = useState('')
  const [balanceLoading, setBalanceLoading] = useState(false)
  const balancePending = useRef(null)
  const balanceGeneration = useRef(0)
  const claimPending = useRef(false)
  const creditCapability = CHANNEL_CREDITS[channel.id]
  const zcodeProvider = 'bigmodel'
  const loginAttempt = useRef(null)
  const balanceLabel = creditCapability?.unit === 'tokens' ? t('chan.credits.tokens')
    : creditCapability?.unit === 'dollars' ? t('chan.credits.dollars')
      : creditCapability?.quota ? t('chan.credits.quota') : t('chan.credits.left')
  const accountsCount = status?.accounts?.total ?? 0
  const enabledCount = status?.accounts?.enabled ?? 0
  const modelsTotal = status?.models?.total ?? 0
  const modelsOff = status?.models?.disabled ?? 0
  const catalogue = Array.isArray(models) ? models : models === null ? null : undefined
  const catalogueTotal = Array.isArray(catalogue) ? catalogue.length : undefined
  const catalogueOn = Array.isArray(catalogue) ? catalogue.filter(row => row?.disabled !== true).length : undefined
  const modelsLabel = Array.isArray(catalogue)
    ? (catalogueTotal === 0 ? '—' : `${catalogueOn}/${catalogueTotal}`)
    : modelsTotal > 0 ? `${modelsTotal - modelsOff}/${modelsTotal}` : '…'
  const connected = enabledCount > 0
// 判据直接从这里算，不再读 status.closed：宿主 REST 与兜底 RPC 两条取数
  const closedByAccounts = accountsCount > 0 && enabledCount === 0
  const chanState = connected ? 'on' : closedByAccounts ? 'off' : 'idle'
  const stateText = connected ? t('chan.state.on') : closedByAccounts ? t('chan.state.closed') : t('chan.state.off')
  const loadAccounts = useCallback(async () => {
    try {
      const value = await rpc('account.list', { provider: channel.id })
      setAccounts(value?.accounts ?? [])
    } catch (error) { setAccounts([]); onError(channel, error) }
  }, [rpc, channel.id, onError])
  const loadModels = useCallback(async () => {
    try {
      if (rpc) {
        const stamp = AUTO_MODEL_REFRESH.get(channel.id) ?? 0
        if (Date.now() - stamp > AUTO_MODEL_REFRESH_MS) {
          AUTO_MODEL_REFRESH.set(channel.id, Date.now())
          try { await rpc('model.refresh', { provider: channel.id }, 60_000) } catch { /* keep old catalog */ }
        }
      }
      const value = await rpc('model.list', { provider: channel.id })
      setModels(value?.models ?? [])
      setModelMeta({
        catalogFallback: value?.catalogFallback === true,
        lastFetchedAt: Number(value?.lastFetchedAt ?? 0),
      })
    } catch (error) { setModels(null); onError(channel, error) }
  }, [rpc, channel.id, onError])
// qwenwork 卡片上的「重新获取模型」：直接打 /qwenwork/reload，与账号区的「测试 / 续期」分开。
  const reloadQwenModels = useCallback(async () => {
    if (busy !== '' || !rpc) return
    setBusy('refreshModels')
    setNotice('')
    try {
      const value = await post('/qwenwork/reload', {}, 180_000)
      await loadModels()
      const reason = typeof value?.refreshError === 'string' ? value.refreshError
        : (typeof value?.error === 'string' ? value.error : '')
      flashNotice(reason === '' ? t('chan.models.refreshed') : `重新获取模型失败：${reason}`)
    } catch (error) { onError(channel, error) } finally { setBusy('') }
  }, [busy, rpc, loadModels, channel, t, flashNotice, onError])
  const loadCredits = useCallback(async () => {
    if (!CHANNEL_CREDITS[channel.id]?.status) return
    try {
      const value = await rpc('credits.status', { provider: channel.id })
      setCredits(value?.accounts ?? [])
    } catch { setCredits([]) }
  }, [rpc, channel.id])
  const loadBalances = useCallback((afterWrite = false) => {
    if (!CHANNEL_CREDITS[channel.id] || !rpc) return Promise.resolve()
    const pending = balancePending.current
    if (!afterWrite && pending?.provider === channel.id && pending.rpc === rpc) return pending.promise
    const generation = ++balanceGeneration.current
    const request = { provider: channel.id, rpc }
    balancePending.current = request
    setBalanceLoading(true); setBalanceError('')
    request.promise = (async () => {
      try {
        const value = await rpc('credits.balances', { provider: channel.id, ...afterWrite ? { force: true } : {} }, 90_000)
        if (generation === balanceGeneration.current) setBalances(value?.accounts ?? [])
      } catch (error) {
        if (generation === balanceGeneration.current) {
          setBalances([])
          setBalanceError(String(error?.message ?? error))
        }
      } finally {
        if (generation === balanceGeneration.current) setBalanceLoading(false)
        if (balancePending.current === request) balancePending.current = null
      }
    })()
    return request.promise
  }, [rpc, channel.id])
  useEffect(() => {
    setBalances(undefined); setBalanceError('')
    void loadBalances()
    return () => { balanceGeneration.current++; balancePending.current = null }
  }, [loadBalances])
  useEffect(() => {
    if (!CHANNEL_CREDITS[channel.id]) return undefined
    const timer = setInterval(() => { void loadBalances() }, 90_000)
    return () => clearInterval(timer)
  }, [channel.id, loadBalances])
  const balanceOf = accountId => {
    const row = (balances ?? []).find(entry => entry.accountId === accountId)
    return row?.balance === null || row?.balance === undefined ? null : row.balance
  }
  const balancesTotal = (balances ?? []).reduce((sum, row) => sum + (Number.isFinite(row.balance?.total) ? row.balance.total : 0), 0)
  const balancesKnown = (balances ?? []).some(row => Number.isFinite(row.balance?.total))
  const balanceFailures = (balances ?? []).filter(row => row.error || !Number.isFinite(row.balance?.total)).length
  useEffect(() => {
    const onEvent = () => {
      if (open === 'accounts') { void loadAccounts(); void loadCredits() }
      if (open === 'models') void loadModels()
      void loadBalances()
    }
    window.addEventListener('ofm:channels', onEvent)
    return () => window.removeEventListener('ofm:channels', onEvent)
  }, [open, loadAccounts, loadModels, loadCredits, loadBalances])
  useEffect(() => {
    const timer = setTimeout(() => { void loadModels() }, 120)
    return () => clearTimeout(timer)
  }, [loadModels])

// 账号区默认是展开的，所以进页面就得把账号拉一次：只有点折叠开关的那条
  useEffect(() => {
    if (open !== 'accounts') return
    if (accounts !== undefined) return
    void loadAccounts()
    void loadCredits()
  }, [open, accounts, loadAccounts, loadCredits])
  const autoClosed = useRef(false)
  useEffect(() => {
    if (autoClosed.current) return
// 必须确认渠道状态真的加载过：status 还没到时 accountsCount 也是 0
    if (!status || !status.accounts || typeof status.accounts.total !== 'number') return
    if (!Array.isArray(catalogue) || accountsCount !== 0) return
    if (!catalogue.some(row => row?.disabled !== true)) { autoClosed.current = true; return }
    autoClosed.current = true
    void (async () => {
      try {
        await rpc('model.setAllDisabled', { provider: channel.id, disabled: true })
        await loadModels()
        onChanged()
      } catch (error) {
        onError(channel, error)
      }
    })()
  }, [status, catalogue, accountsCount, rpc, channel.id, loadModels, onChanged, onError])
  const toggle = async fold => {
    if (open === fold) { setOpen(null); return }
    setOpen(fold)
    if (fold === 'accounts') { setAccounts(undefined); await loadAccounts(); void loadCredits(); void loadBalances() }
    if (fold === 'models') { setModels(undefined); await loadModels() }
  }
  useEffect(() => {
    if (loginAttempt.current?.cancelled) {
      loginAttempt.current = null
      setBusy(value => value === 'add' ? '' : value)
    }
    return () => {
      const attempt = loginAttempt.current
      if (attempt) { attempt.cancelled = true; closeLoginPopup(attempt.popup) }
    }
  }, [channel.id])
  useEffect(() => {
    const attempt = loginAttempt.current
    if (!attempt || sameChannelTransport(attempt.transport, channelTransport(rpc))) return
    attempt.cancelled = true
    closeLoginPopup(attempt.popup)
    loginAttempt.current = null
    setBusy(value => value === 'add' ? '' : value)
  }, [rpc])
  const startLogin = async () => {
    if (channel.login === 'window') {
      if (busy !== '') return
      setBusy('add'); setNotice(t('chan.login.window')); setOpen('accounts')
      try {
        const value = await rpc('login.window', {}, 360_000)
        if (value?.ok === true) {
          setNotice(t('chan.paste.done'))
          onChanged()
          await loadAccounts(); void loadModels(); void loadCredits(); void loadBalances(true)
        } else {
          setNotice(t('chan.login.failed').replace('{reason}', String(value?.error ?? '登录窗没完成')))
        }
      } catch (error) {
        setNotice(t('chan.login.failed').replace('{reason}', String(error?.message ?? error)))
      } finally { setBusy('') }
      return
    }
    if (loginAttempt.current && !loginAttempt.current.cancelled) return
    const attempt = { popup: null, cancelled: false, transport: channelTransport(rpc) }
    const current = () => !attempt.cancelled && sameChannelTransport(attempt.transport, channelTransport(rpc))
    loginAttempt.current = attempt
    setBusy('add'); setNotice('')
    try {
      attempt.popup = window.open('about:blank', '_blank')
      if (attempt.popup) attempt.popup.opener = null
    } catch { closeLoginPopup(attempt.popup); attempt.popup = null }
    try {
      const value = await rpc('account.create', {
        provider: channel.id,
        ...channel.id === 'zcode' ? { zcodeProvider } : {},
      }, 90_000)
      if (!current()) { attempt.cancelled = true; closeLoginPopup(attempt.popup); return }
      const accountId = value?.accountId
      const url = value?.loginUrl
      if (typeof accountId !== 'string' || accountId === '') throw new Error('bad-answer')
      if (typeof url === 'string' && url !== '') {
        const target = new URL(url)
        if (url.length > 2048 || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('bad-login-url')
        let opened = false
        try {
          if (attempt.popup && !attempt.popup.closed) {
            attempt.popup.location.replace(url)
            opened = true
            attempt.popup = null
          }
        } catch { /* the host can open it instead */ }
        closeLoginPopup(attempt.popup); attempt.popup = null
        if (!opened) {
          try { opened = (await post('/open-external', { url }, 15_000))?.opened === true } catch { /* manual link remains available */ }
        }
        if (!current()) { attempt.cancelled = true; return }
        if (!opened) {
          try { window.open(url, '_blank', 'noopener') } catch { /* the modal offers the link too */ }
        }
      } else { closeLoginPopup(attempt.popup); attempt.popup = null }
      setLogin({ accountId, url: typeof url === 'string' ? url : '', startedAt: Date.now() })
      setOpen('accounts')
    } catch (error) {
      closeLoginPopup(attempt.popup)
      if (current()) onError(channel, error)
    } finally {
      if (loginAttempt.current === attempt && !attempt.cancelled) {
        loginAttempt.current = null
        setBusy('')
      }
    }
  }
  const autoRan = useRef(false)
  const autoRunning = useRef(false)
  const autoSettled = useRef(false)
  const [autoTick, setAutoTick] = useState(0)
  useEffect(() => {
    if (autoLogin !== true || autoRan.current) return
    autoRan.current = true
    autoRunning.current = true
    Promise.resolve()
      .then(() => startLogin())
      .catch(() => { /* 失败原因已由 startLogin 走 onError */ })
      .finally(() => { autoRunning.current = false; setAutoTick(value => value + 1) })
// 只认第一次 autoLogin=true；startLogin 每次渲染都是新函数，不能进依赖。
  }, [autoLogin])
  useEffect(() => {
    if (autoRan.current !== true || autoSettled.current || typeof onAutoSettled !== 'function') return
    if (login !== null) return
    if (autoRunning.current || busy === 'add') return
    if ((status?.accounts?.enabled ?? 0) > 0) { autoSettled.current = true; onAutoSettled(); return }
    const timer = setTimeout(() => {
      if (autoSettled.current) return
      autoSettled.current = true
      onAutoSettled()
    }, 1200)
    return () => clearTimeout(timer)
  }, [login, busy, status, autoTick, onAutoSettled])
  useEffect(() => {
    if (login === null) return undefined
    let alive = true
    const timer = setInterval(async () => {
      if (Date.now() - login.startedAt > 10 * 60_000) {
        if (alive) { setLogin(null); setNotice(t('chan.login.expired')) }
        return
      }
      try {
        const value = await rpc('login.poll', { accountId: login.accountId, provider: channel.id })
        if (!alive) return
        if (value?.done === true) {
          setLogin(null)
          if (value.success === false) {
            setNotice(t('chan.login.failed').replace('{reason}', value.error ?? '未知原因'))
          } else {
            setNotice(t('chan.login.done').replace('{login}', value.login ?? ''))
            onChanged()
            void loadAccounts()
            void loadCredits()
            void loadBalances(true)
          }
        } else if (typeof value?.error === 'string' && value.error !== '') {
          setLogin(null)
          setNotice(t('chan.login.failed').replace('{reason}', value.error))
        }
      } catch { /* the link may still complete; keep polling */ }
    }, 3000)
    return () => { alive = false; clearInterval(timer) }
  }, [login, rpc, channel.id, t, onChanged, loadAccounts, loadCredits, loadBalances])
  const accountAction = async (key, accountId, fn) => {
    setBusy(key); setNotice('')
    try { await fn() } catch (error) { onError(channel, error) } finally { setBusy('') }
  }
  const setAllModels = async disabled => {
    if (busy !== '' || modelBatchPending.current || !rpc || !models?.length) return
    modelBatchPending.current = true
    try {
      await accountAction(disabled ? 'models:hide' : 'models:show', '', async () => {
        await rpc('model.setAllDisabled', { provider: channel.id, disabled })
        await loadModels()
        onChanged()
      })
    } finally { modelBatchPending.current = false }
  }
  const removeAccount = async accountId => {
    const entry = (accounts ?? []).find(row => row.id === accountId)
    if (typeof window !== 'undefined' && typeof window.confirm === 'function'
      && !window.confirm(t('chan.confirm.delete').replace('{name}', entry?.nickname ?? accountId))) return
    await accountAction('del:' + accountId, accountId, async () => {
      await rpc('account.delete', { accountId })
      onChanged(); await loadAccounts(); void loadBalances(true)
    })
  }
  const claim = async () => {
    if (!creditCapability?.claim || busy !== '' || claimPending.current) return
    claimPending.current = true
    setBusy('claim'); setNotice('')
    try {
      const value = await rpc('credits.claimAll', { provider: channel.id }, 180_000)
      const summary = value?.summary ?? value
      const claimed = Number(summary?.claimed ?? 0)
      const credit = Number(summary?.totalCredit ?? 0)
      const failed = (value?.results ?? []).filter(row => row.outcome?.kind === 'failed')
// 官方政策取消资格（qoder 体验版 2026-11-19 起）不是失败也不是「没活动」，
      const ineligible = (value?.results ?? []).filter(row => row.outcome?.kind === 'ineligible')
      const successText = t('chan.claim.result').replace('{count}', String(claimed)).replace('{credit}', String(credit))
      const failureText = t('chan.claim.failed').replace('{reason}', failed.map(row => row.outcome.message).join('；'))
      const ineligibleText = t('chan.claim.ineligible').replace('{count}', String(ineligible.length)).replace('{reason}', ineligible[0]?.outcome?.message ?? '')
      const parts = []
      if (claimed > 0) parts.push(successText)
      if (failed.length > 0) parts.push(failureText)
      if (ineligible.length > 0) parts.push(ineligibleText)
      setNotice(parts.length > 0 ? parts.join('；') : t('chan.claim.none'))
      void loadCredits(); void loadBalances(true)
    } catch (error) { onError(channel, error) } finally { claimPending.current = false; setBusy('') }
  }
  const creditFor = accountId => (credits ?? []).find(row => row.accountId === accountId)?.status ?? null
  const card = h('article', {
    className: `ofm_chan ofm_glass${chanState === 'off' ? ' off' : ''}`,
    'data-state': chanState,
    style: { '--chan-accent': channel.accent },
  },
    h('div', { className: 'ofm_chanhead' },
      h('span', { className: 'ofm_chanid' },
        h('b', null, channel.name),
        h('span', null, channel.org)),
      h('span', { className: 'ofm_chanstate' },
        h('span', { className: `ofm_dot ${connected ? 'ok' : closedByAccounts ? 'err' : ''}` }),
        stateText),
      typeof onRemove === 'function'
        ? h('button', {
          type: 'button',
          className: 'ofm_chanclose',
          title: t('chan.hide'),
          'aria-label': t('chan.hide'),
          onClick: () => onRemove(channel),
        }, '×')
        : null),
    h('div', { className: 'ofm_chanmeta' },
      h('span', null, `${t('chan.meta.accounts')} `, h('b', null, `${enabledCount}/${accountsCount}`)),
      h('span', null, `${t('chan.meta.models')} `, h('b', null, modelsLabel)),
      creditCapability ? h('span', { className: 'ofm_credittotal' },
        `${balanceLabel} `,
        h('b', null, balanceLoading ? '…' : balancesKnown
          ? creditCapability.quota ? t('chan.credits.loaded').replace('{count}', String((balances ?? []).filter(row => Number.isFinite(row.balance?.total)).length)) : kilo(balancesTotal)
          : balances === undefined ? '…' : '—')) : null),
    h('div', { className: 'ofm_chanacts' },
      channel.id === 'trae' ? h('button', {
        type: 'button', className: 'ofm_btn', disabled: busy !== '' || !rpc, 'aria-busy': busy === 'traeDesktopImport' ? 'true' : undefined,
        title: t('chan.trae.desktop.import'),
        onClick: () => accountAction('traeDesktopImport', '', async () => {
          const value = await rpc('trae.desktop.import', {}, 30_000)
          const added = Number(value?.added ?? 0), updated = Number(value?.updated ?? 0)
          setNotice(added + updated > 0
            ? t('chan.trae.desktop.done').replace('{added}', String(added)).replace('{updated}', String(updated))
            : t('chan.trae.desktop.none'))
          if (added + updated > 0) { onChanged(); await loadAccounts(); await loadModels(); void loadBalances(true) }
        }),
      }, busy === 'traeDesktopImport' ? '…' : t('chan.trae.desktop.import')) : null,
      channel.id === 'workbuddy' ? h('button', {
        type: 'button', className: 'ofm_btn', disabled: busy !== '' || !rpc, 'aria-busy': busy === 'wbDesktopImport' ? 'true' : undefined,
        title: t('chan.wb.desktop.import'),
        onClick: () => accountAction('wbDesktopImport', '', async () => {
          const value = await rpc('workbuddy.desktop.import', {}, 30_000)
          const added = Number(value?.added ?? 0), updated = Number(value?.updated ?? 0)
          setNotice(added + updated > 0
            ? t('chan.wb.desktop.done').replace('{added}', String(added)).replace('{updated}', String(updated))
            : t('chan.wb.desktop.none'))
          if (added + updated > 0) { onChanged(); await loadAccounts(); await loadModels(); void loadBalances(true) }
        }),
      }, busy === 'wbDesktopImport' ? '…' : t('chan.wb.desktop.import')) : null,
      h('button', { type: 'button', className: 'ofm_btn', disabled: busy !== '' || !rpc, 'aria-busy': busy === 'add' ? 'true' : undefined, onClick: startLogin }, busy === 'add' ? '…' : t('chan.act.add')),
      accountsCount > 0 ? h('button', {
        type: 'button', className: 'ofm_btn ghost', disabled: busy !== '' || !rpc, 'aria-busy': busy === 'refreshAll' ? 'true' : undefined,
        onClick: () => accountAction('refreshAll', '', async () => {
          for (const row of accounts ?? await rpc('account.list', { provider: channel.id }).then(v => v?.accounts ?? [])) {
            try { await rpc('account.refresh', { accountId: row.id }, 90_000) } catch (error) { onError(channel, error) }
          }
          onChanged(); await loadAccounts(); void loadBalances(true)
        }),
      }, busy === 'refreshAll' ? '…' : t('chan.act.refresh')) : null,
      creditCapability ? h('button', {
        type: 'button', className: 'ofm_btn ghost', disabled: balanceLoading || busy !== '' || !rpc,
        'aria-busy': balanceLoading ? 'true' : undefined, onClick: () => void loadBalances(true),
      }, balanceLoading ? t('chan.credits.loading') : t('chan.credits.refresh')) : null,
      h('button', {
        type: 'button', className: 'ofm_btn ghost', disabled: busy !== '' || !rpc,
        'aria-busy': busy === 'refreshModels' ? 'true' : undefined,
        onClick: async () => {
          setBusy('refreshModels')
          setNotice('')
          try {
            await rpc('model.refresh', { provider: channel.id }, 60_000)
            await loadModels()
            flashNotice(t('chan.models.refreshed'))
          } catch (error) { onError(channel, error) } finally { setBusy('') }
        },
      }, busy === 'refreshModels' ? '…' : t('chan.models.refresh')),
      creditCapability?.claim ? h('button', {
        type: 'button', className: 'ofm_btn ghost', disabled: busy !== '' || !rpc, 'aria-busy': busy === 'claim' ? 'true' : undefined,
        onClick: claim,
      }, busy === 'claim' ? '…' : t('chan.act.claim')) : null,
      h('button', { type: 'button', className: 'ofm_foldtoggle', 'data-open': open === 'accounts' ? 'true' : 'false', onClick: () => void toggle('accounts') },
        h('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, h('path', { d: 'M3 1.5l6 4.5-6 4.5z' })),
        t('chan.fold.accounts'), accounts === undefined ? null : ` (${accounts.length})`),
      h('button', { type: 'button', className: 'ofm_foldtoggle', 'data-open': open === 'models' ? 'true' : 'false', onClick: () => void toggle('models') },
        h('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, h('path', { d: 'M3 1.5l6 4.5-6 4.5z' })),
        t('chan.fold.models'), models === undefined ? null : ` (${models.length})`)),
    channel.id === 'meoo-web' ? h('div', { className: 'ofm_apikey' },
      h('button', {
        type: 'button',
        className: 'ofm_apikeyhead ofm_foldtoggle',
        'data-open': apiKeyOpen ? 'true' : 'false',
        'aria-expanded': apiKeyOpen ? 'true' : 'false',
        onClick: () => setApiKeyOpen(value => value !== true),
      },
        h('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, h('path', { d: 'M3 1.5l6 4.5-6 4.5z' })),
        h('b', null, t('chan.meooweb.apikey.title')),
        h('span', { className: `ofm_dot ${apiKeyState?.has === true ? 'ok' : ''}` }),
        h('span', null, apiKeyState === undefined ? '…' : apiKeyState?.has === true
          ? t('chan.meooweb.apikey.on').replace('{prefix}', String(apiKeyState?.prefix ?? ''))
          : t('chan.meooweb.apikey.off'))),
      apiKeyOpen ? h('div', { className: 'ofm_apikeybox' },
        h('p', { className: 'ofm_note ofm_apikeyhint' }, t('chan.meooweb.apikey.hint')),
        h('div', { className: 'ofm_apikeyrow' },
          h('input', {
            type: 'password',
            className: 'ofm_input',
            value: apiKeyText,
            placeholder: t('chan.meooweb.apikey.placeholder'),
            spellCheck: false,
            autoComplete: 'off',
            'aria-label': t('chan.meooweb.apikey.placeholder'),
            onChange: event => setApiKeyText(String(event.target.value ?? '')),
          }),
          h('button', {
            type: 'button', className: 'ofm_btn', disabled: apiKeyBusy !== '' || apiKeyText.trim() === '',
            'aria-busy': apiKeyBusy === 'apikey.set' ? 'true' : undefined,
            onClick: () => { void runApiKeyAction('apikey.set', { apiKey: apiKeyText.trim() }) },
          }, apiKeyBusy === 'apikey.set' ? '…' : t('chan.meooweb.apikey.save')),
          h('button', {
            type: 'button', className: 'ofm_btn ghost', disabled: apiKeyBusy !== '' || !rpc,
            'aria-busy': apiKeyBusy === 'apikey.auto' ? 'true' : undefined,
            title: t('chan.meooweb.apikey.autoHint'),
            onClick: () => { void runApiKeyAction('apikey.auto') },
          }, apiKeyBusy === 'apikey.auto' ? '…' : t('chan.meooweb.apikey.auto')),
          apiKeyState?.has === true ? h('button', {
            type: 'button', className: 'ofm_btn ghost', disabled: apiKeyBusy !== '' || !rpc,
            onClick: () => { void runApiKeyAction('apikey.clear') },
          }, t('chan.meooweb.apikey.clear')) : null),
        apiKeyNote !== '' ? h('p', { className: 'ofm_note', role: 'status' }, apiKeyNote) : null,
        typeof apiKeyState?.path === 'string' && apiKeyState.path !== ''
          ? h('p', { className: 'ofm_note ofm_mono' }, t('chan.meooweb.apikey.where').replace('{path}', apiKeyState.path))
          : null) : null)
      : null,
    channel.id === 'meoo-web' ? h(DailyLoginRow, {
      t,
      state: daily,
      busy: dailyBusy !== '',
      running: dailyBusy === 'run',
      onRun: () => { void runDailyLogin() },
      onAuto: enabled => { void toggleDailyAuto(enabled) },
    }) : null,
    typeof channel.noteKey === 'string' ? h('p', { className: 'ofm_note ofm_channote' }, t(channel.noteKey)) : null,
    notice !== '' ? h('p', { className: 'ofm_note' }, notice) : null,
    balanceError !== '' ? h('p', { className: 'ofm_balanceerror', role: 'alert' },
      t('chan.credits.failed').replace('{reason}', balanceError))
      : balanceFailures > 0 ? h('p', { className: 'ofm_balanceerror', role: 'status' },
        t('chan.credits.partial').replace('{count}', String(balanceFailures))) : null,
    open === 'accounts' ? h('div', { className: 'ofm_chanfold' },
      accounts === undefined ? h('div', { className: 'ofm_skel', style: { minHeight: 44 } })
        : accounts.length === 0 ? h('p', { className: 'ofm_note' }, t('chan.noAccount'))
          : h('div', { className: 'ofm_acctlist' }, accounts.map(row => {
            const credit = creditFor(row.id)
            const pending = row.refreshable !== true && !Number.isFinite(row.expiresAt)
            const multi = row.active !== undefined
            return h('div', { className: 'ofm_acct' + (pending ? ' pending' : '') + (multi && row.active ? ' current' : ''), key: row.id },
              h('span', { className: 'ofm_acctname', title: row.nickname ?? row.id }, row.nickname ?? row.id),
              multi && row.active === true ? h('span', { className: 'ofm_creditbadge current' }, t('chan.act.inuse')) : null,
              multi && row.active !== true && row.enabled !== false ? h('button', {
                type: 'button', className: 'ofm_minibtn', disabled: busy !== '' || !rpc,
                onClick: () => accountAction('use:' + row.id, row.id, async () => {
                  await rpc('account.use', { accountId: row.id })
                  onChanged(); await loadAccounts(); void loadBalances(true)
                }),
              }, t('chan.act.use')) : null,
              h('span', { className: 'ofm_acctmeta' }, row.enabled === false ? t('chan.disabled') : t('chan.enabled'), ' · ', expiryText(row, t)),
              authExpiryBadge(row, t),
// 只有授权类失败才会被标死，断网、超时、5xx 都不算。
              row.dead === true ? h('span', {
                className: 'ofm_tagpill dead',
                title: typeof row.deadReason === 'string' ? row.deadReason : '',
              }, t('chan.acct.dead')) : null,
              credit?.todayCheckedIn === true ? h('span', { className: 'ofm_creditbadge' },
                Number.isFinite(credit.todayCredit) && credit.todayCredit > 0
                  ? t('chan.credit.today').replace('{credit}', String(credit.todayCredit))
                  : t('chan.credit.todayPlain')) : null,
              credit?.ineligible === true ? h('span', {
                className: 'ofm_tagpill',
                title: typeof credit.message === 'string' ? credit.message : '',
              }, t('chan.credit.ineligible')) : null,
              (() => {
                const balance = balanceOf(row.id)
                if (!creditCapability) return null
                if (balanceLoading) return h('span', { className: 'ofm_note' }, t('chan.credits.loading'))
                const result = (balances ?? []).find(entry => entry.accountId === row.id)
                if (balance === null || !Number.isFinite(balance.total)) return h('span', { className: 'ofm_balanceerror' },
                  balanceError ? t('chan.credits.failed').replace('{reason}', balanceError)
                    : result?.error || t('chan.credits.unavailable'))
                const reading = creditCapability.quota
                  ? (balance.packages ?? []).map(pkg => `${pkg.name} ${pkg.remaining}%`).join(' · ') || '—'
                  : kilo(balance.total)
                return h('span', { className: 'ofm_creditbadge strong', title: balanceLabel },
                  `${balanceLabel} ${reading}`)
              })(),
              h('span', { className: 'ofm_acctacts' },
                row.dead === true ? h('button', {
                  type: 'button', className: 'ofm_minibtn', disabled: busy !== '' || !rpc,
                  onClick: () => accountAction('relogin:' + row.id, row.id, async () => {
// 否则按钮只是变灰，用户以为点坏了。
                    setNotice(t('chan.login.window'))
                    const value = await rpc('login.window', { accountId: row.id, clear: true }, 360_000)
                    if (value?.ok !== true) throw new Error(String(value?.error ?? '登录窗没完成'))
                    onChanged(); await loadAccounts(); void loadModels(); void loadCredits()
                  }),
                }, t('chan.acct.relogin')) : null,
                h('button', {
                  type: 'button', className: 'ofm_minibtn', disabled: busy !== '' || !rpc,
                  onClick: () => accountAction('test:' + row.id, row.id, async () => {
                    const value = await rpc('account.test', { accountId: row.id }, 90_000)
                    const reason = value?.message ?? value?.error ?? ''
                    setNotice(value?.ok === false
                      ? t('chan.test.failed').replace('{reason}', reason)
                      : t('chan.test.ok').replace('{ms}', String(value?.ms ?? value?.latencyMs ?? '—')))
                  }),
                }, t('chan.act.test')),
                h('button', {
                  type: 'button', className: 'ofm_minibtn', disabled: busy !== '' || !rpc,
                  onClick: () => accountAction('refresh:' + row.id, row.id, async () => {
                    await rpc('account.refresh', { accountId: row.id }, 90_000)
                    onChanged(); await loadAccounts(); void loadBalances(true)
                  }),
                }, t('chan.act.refresh')),
                h('button', {
                  type: 'button', className: 'ofm_minibtn', disabled: busy !== '' || !rpc,
                  onClick: () => accountAction('toggle:' + row.id, row.id, async () => {
                    await rpc('account.update', { accountId: row.id, patch: { enabled: row.enabled === false } })
                    onChanged(); await loadAccounts()
                  }),
                }, row.enabled === false ? t('chan.act.enable') : t('chan.act.disable')),
                h('button', {
                  type: 'button', className: 'ofm_minibtn danger', disabled: busy !== '' || !rpc,
                  onClick: () => void removeAccount(row.id),
                }, t('chan.act.delete'))))
          }))) : null,
    open === 'models' ? h('div', { className: 'ofm_chanfold' },
      channel.id === 'qwenwork' ? h('div', { className: 'ofm_row', style: { marginBottom: '6px' } },
        h('span', {
          className: 'ofm_badge ' + (modelMeta.catalogFallback !== false ? 'region-blocked' : 'available'),
          role: 'status',
          title: modelMeta.catalogFallback !== false ? '目录仍是内置静态表，尚未成功从上游拉取' : '目录来自上游实时清单',
        }, modelMeta.catalogFallback !== false
          ? '内置列表(离线)'
          : `实时 · 上次拉取 ${formatQwenFetchedAt(modelMeta.lastFetchedAt)}`),
        h('span', { style: { flex: 1 } }),
        h('button', {
          type: 'button', className: 'ofm_btn ghost', disabled: busy !== '' || !rpc,
          'aria-busy': busy === 'refreshModels' ? 'true' : undefined,
          onClick: () => { void reloadQwenModels() },
        }, busy === 'refreshModels' ? '…' : '重新获取模型')) : null,
      models === undefined ? h('div', { className: 'ofm_skel', style: { minHeight: 44 } })
        : models.length === 0 ? h('p', { className: 'ofm_note' }, '—')
          : h(Fragment, null,
            h('div', { className: 'ofm_row' },
              h('span', { className: 'ofm_note' }, t('chan.model.enabledCount')
                .replace('{enabled}', String(models.filter(model => model.disabled !== true).length))
                .replace('{total}', String(models.length))),
              h('button', {
                type: 'button', className: 'ofm_btn ghost', disabled: busy !== '' || !rpc,
                title: t('chan.model.allScope'), 'aria-busy': busy === 'models:show' ? 'true' : undefined,
                onClick: () => void setAllModels(false),
              }, t('chan.model.enableAll')),
              h('button', {
                type: 'button', className: 'ofm_btn ghost', disabled: busy !== '' || !rpc,
                title: t('chan.model.allScope'), 'aria-busy': busy === 'models:hide' ? 'true' : undefined,
                onClick: () => void setAllModels(true),
              }, t('chan.model.disableAll'))),
            h('div', { className: 'ofm_modellist' }, models.map(model => h('div', {
            className: 'ofm_modelrow' + (model.disabled === true ? ' off' : ''),
            key: model.id,
          },
            h('span', { className: 'ofm_id', title: model.id }, model.name ?? model.id),
            model.isFree === true ? h('span', { className: 'ofm_tagpill free' }, t('chan.model.free')) : null,
            model.route === 'cookie' ? h('span', { className: 'ofm_tagpill' }, t('chan.meooweb.route.web'))
              : model.route === 'agent' ? h('span', { className: 'ofm_tagpill' }, t('chan.meooweb.route.api')) : null,
            model.dead === true ? h('span', { className: 'ofm_tagpill dead' }, t('chan.model.dead')) : null,
            typeof model.forbiddenReason === 'string' && model.forbiddenReason !== ''
              ? h('span', { className: 'ofm_tagpill dead', title: model.forbiddenReason }, t('chan.model.forbidden'))
              : null,
// 上游把这条标成 `enable: false`：这个账号当前用不了（千问办公实测
            model.quotaBlocked === true
              ? h('span', { className: 'ofm_tagpill dead', title: t('chan.model.quotaBlockedHint') }, t('chan.model.quotaBlocked'))
              : null,
            model.disabled === true ? h('span', { className: 'ofm_tagpill' }, t('chan.model.hidden')) : null,
            h('button', {
              type: 'button', className: 'ofm_minibtn', disabled: !rpc,
              title: t('chan.model.degrade'),
              onClick: () => { void runDegrade(model) },
            }, t('chan.model.degrade')),
            h('button', {
              type: 'button', className: 'ofm_minibtn', disabled: busy !== '' || !rpc,
              onClick: () => accountAction('model:' + model.id, '', async () => {
                if (model.dead === true) await rpc('model.clearDead', { provider: channel.id, modelId: model.id })
                else await rpc('model.setDisabled', { provider: channel.id, modelId: model.id, disabled: model.disabled !== true })
                await loadModels(); onChanged()
              }),
            }, model.dead === true ? t('chan.model.restore') : model.disabled === true ? t('chan.model.on') : t('chan.model.off'))))))) : null)
  const modal = login === null ? null
    : h('div', { className: 'ofm_scrim' },
    h('div', { className: 'ofm_modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('chan.login.title').replace('{name}', channel.name) },
      h('div', { className: 'ofm_modalhead' }, t('chan.login.title').replace('{name}', channel.name)),
      h('div', { className: 'ofm_modalbody ofm_loginbody' },
        h('div', { className: 'ofm_loginstep' }, h('b', null, '1'), h('span', null, t('chan.login.step1'))),
        h('div', { className: 'ofm_loginstep' }, h('b', null, '2'), h('span', null, t('chan.login.step2'))),
        login.url === '' ? null : h('code', { className: 'ofm_mono', style: { wordBreak: 'break-all', whiteSpace: 'pre-wrap' } }, login.url),
        h('p', { className: 'ofm_note ofm_scanline' }, t('chan.login.waiting'))),
      h('div', { className: 'ofm_modalfoot' },
        login.url === '' ? null : h('a', { className: 'ofm_btn primary', href: login.url, target: '_blank', rel: 'noreferrer noopener' }, t('chan.login.open')),
        h('button', { type: 'button', className: 'ofm_btn ghost', onClick: () => {
          if (channel.id === 'deveco' && rpc) void Promise.resolve(rpc('login.cancel', {})).catch(() => {})
          setLogin(null)
        } }, t('chan.login.cancel')))))
  const degradeModal = degrade === null ? null : h('div', { className: 'ofm_scrim' },
    h('div', { className: 'ofm_modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('chan.degrade.title').replace('{name}', degrade.name ?? '') },
      h('div', { className: 'ofm_modalhead' }, t('chan.degrade.title').replace('{name}', degrade.name ?? '')),
      h('div', { className: 'ofm_modalbody' },
        degrade.running === true
          ? h('p', { className: 'ofm_note' }, t('chan.degrade.running'))
          : degrade.value !== undefined && degrade.value.ok === true
            ? h(Fragment, null,
              h('p', { className: 'ofm_note' }, t('chan.degrade.meta')
                .replace('{first}', String(degrade.value.firstMs ?? 0))
                .replace('{total}', String(degrade.value.totalMs ?? 0))
                .replace('{account}', String(degrade.value.nickname ?? ''))),
              h('pre', {
                className: 'ofm_mono',
                style: { margin: 0, maxHeight: '52vh', overflow: 'auto', whiteSpace: 'pre', lineHeight: 1.1, fontSize: '12px' },
              }, degrade.value.text === '' ? t('chan.degrade.empty') : degrade.value.text))
            : h('p', { className: 'ofm_note' }, t('chan.degrade.failed').replace('{reason}', String(degrade.value?.message ?? '—')))),
      h('div', { className: 'ofm_modalfoot' },
        h('button', {
          type: 'button', className: 'ofm_btn ghost', disabled: degrade.running === true,
          onClick: () => { void runDegrade({ id: degrade.modelId, name: degrade.name }) },
        }, t('chan.degrade.retry')),
        h('button', { type: 'button', className: 'ofm_btn ghost', onClick: () => setDegrade(null) }, t('chan.degrade.close')))))
  return h(Fragment, null, card, modal, degradeModal)
}


export { closeLoginPopup, expiryText, authExpiryBadge, ChannelCard }
