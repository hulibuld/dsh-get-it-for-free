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
import { formatQwenFetchedAt } from './qwenwork-rpc.js'

function closeLoginPopup(popup) {
  try { if (popup && !popup.closed) popup.close() } catch { /* best effort */ }
}

function expiryText(entry, t) {
  if (!Number.isFinite(entry?.expiresAt) || entry.expiresAt <= 0) return t('chan.expires.never')
  return ago(entry.expiresAt, t.locale)
}

function authExpiryBadge(entry, t) {
  if (entry?.needsRelogin === true || entry?.dead === true) {
    return h('span', { className: 'ofm_tagpill authdanger', title: t('chan.auth.needsRelogin') }, t('chan.auth.needsRelogin'))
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

const DialogModal = ({ label, body, foot }) => h('div', { className: 'ofm_scrim' },
  h('div', { className: 'ofm_modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': label },
    h('div', { className: 'ofm_modalhead' }, label),
    h('div', { className: 'ofm_modalbody' }, body),
    h('div', { className: 'ofm_modalfoot' }, foot)))

const Chevron = () => h('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, h('path', { d: 'M3 1.5l6 4.5-6 4.5z' }))

const btn = (cls, props, label) => h('button', { type: 'button', className: cls, ...props }, label)

function ChannelCard(props) {
  const { channel, status, rpc, t, onError, onChanged, onRemove, autoLogin = false, onAutoSettled, extraSection = null } = props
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
      setNotice(current => current === text ? '' : current)
    }, 4000)
  }, [])
  useEffect(() => () => {
    if (noticeTimer.current !== null) { clearTimeout(noticeTimer.current); noticeTimer.current = null }
  }, [])
  const [login, setLogin] = useState(null)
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
  const creditGeneration = useRef(0)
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
      setModelMeta({ catalogFallback: value?.catalogFallback === true, lastFetchedAt: Number(value?.lastFetchedAt ?? 0) })
    } catch (error) { setModels(null); onError(channel, error) }
  }, [rpc, channel.id, onError])
  const reloadQwenModels = useCallback(async () => {
    if (busy !== '' || !rpc) return
    setBusy('refreshModels'); setNotice('')
    try {
      const value = await post('/qwenwork/reload', {}, 180_000)
      await loadModels()
      const reason = typeof value?.refreshError === 'string' ? value.refreshError : (typeof value?.error === 'string' ? value.error : '')
      flashNotice(reason === '' ? t('chan.models.refreshed') : `重新获取模型失败：${reason}`)
    } catch (error) { onError(channel, error) } finally { setBusy('') }
  }, [busy, rpc, loadModels, channel, t, flashNotice, onError])
  const loadCredits = useCallback(async () => {
    if (!CHANNEL_CREDITS[channel.id]?.status) return
    const generation = ++creditGeneration.current
    try {
      const value = await rpc('credits.status', { provider: channel.id })
      if (generation !== creditGeneration.current) return
      const rows = Array.isArray(value?.accounts) ? value.accounts : null
      if (rows === null) return
      setCredits(previous => {
        const known = new Map((previous ?? []).map(row => [row.accountId, row.status]))
        return rows.map(row => {
          const prior = known.get(row.accountId)
          return row.status == null && prior != null ? { ...row, status: prior } : row
        })
      })
    } catch { /* 保留上一次已知签到状态，别让一次刷新失败把徽章清空 */ }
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
        if (generation === balanceGeneration.current) { setBalances([]); setBalanceError(String(error?.message ?? error)) }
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
    return row?.balance ?? null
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
  useEffect(() => {
    if (open !== 'accounts' || accounts !== undefined) return
    void loadAccounts(); void loadCredits()
  }, [open, accounts, loadAccounts, loadCredits])
  const autoClosed = useRef(false)
  useEffect(() => {
    if (autoClosed.current) return
    if (!status?.accounts || typeof status.accounts.total !== 'number') return
    if (!Array.isArray(catalogue) || accountsCount !== 0) return
    if (!catalogue.some(row => row?.disabled !== true)) { autoClosed.current = true; return }
    autoClosed.current = true
    void (async () => {
      try {
        await rpc('model.setAllDisabled', { provider: channel.id, disabled: true })
        await loadModels(); onChanged()
      } catch (error) { onError(channel, error) }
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
    attempt.cancelled = true; closeLoginPopup(attempt.popup); loginAttempt.current = null
    setBusy(value => value === 'add' ? '' : value)
  }, [rpc])
  const startLogin = async () => {
    if (channel.login === 'window') {
      if (busy !== '') return
      setBusy('add'); setNotice(t('chan.login.window')); setOpen('accounts')
      try {
        const value = await rpc('login.window', {}, 360_000)
        if (value?.ok === true) {
          setNotice(t('chan.login.windowDone').replace('{name}', channel.name)); onChanged()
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
        provider: channel.id, ...channel.id === 'zcode' ? { zcodeProvider } : {},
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
          if (attempt.popup && !attempt.popup.closed) { attempt.popup.location.replace(url); opened = true; attempt.popup = null }
        } catch { /* host opens it instead */ }
        closeLoginPopup(attempt.popup); attempt.popup = null
        if (!opened) {
          try { opened = (await post('/open-external', { url }, 15_000))?.opened === true } catch { /* manual link remains */ }
        }
        if (!current()) { attempt.cancelled = true; return }
        if (!opened) { try { window.open(url, '_blank', 'noopener') } catch { /* modal offers link */ } }
      } else { closeLoginPopup(attempt.popup); attempt.popup = null }
      setLogin({ accountId, url: typeof url === 'string' ? url : '', startedAt: Date.now() })
      setOpen('accounts')
    } catch (error) {
      closeLoginPopup(attempt.popup)
      if (current()) onError(channel, error)
    } finally {
      if (loginAttempt.current === attempt && !attempt.cancelled) { loginAttempt.current = null; setBusy('') }
    }
  }
  const autoRan = useRef(false)
  const autoRunning = useRef(false)
  const autoSettled = useRef(false)
  const [autoTick, setAutoTick] = useState(0)
  useEffect(() => {
    if (autoLogin !== true || autoRan.current) return
    autoRan.current = true; autoRunning.current = true
    Promise.resolve().then(() => startLogin()).catch(() => {}).finally(() => { autoRunning.current = false; setAutoTick(v => v + 1) })
  }, [autoLogin])
  useEffect(() => {
    if (autoRan.current !== true || autoSettled.current || typeof onAutoSettled !== 'function') return
    if (login !== null || autoRunning.current || busy === 'add') return
    if ((status?.accounts?.enabled ?? 0) > 0) { autoSettled.current = true; onAutoSettled(); return }
    const timer = setTimeout(() => { if (!autoSettled.current) { autoSettled.current = true; onAutoSettled() } }, 1200)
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
            onChanged(); void loadAccounts(); void loadCredits(); void loadBalances(true)
          }
        } else if (typeof value?.error === 'string' && value.error !== '') {
          setLogin(null); setNotice(t('chan.login.failed').replace('{reason}', value.error))
        }
      } catch { /* keep polling */ }
    }, 3000)
    return () => { alive = false; clearInterval(timer) }
  }, [login, rpc, channel.id, t, onChanged, loadAccounts, loadCredits, loadBalances])
  const accountAction = async (key, fn) => {
    setBusy(key); setNotice('')
    try { await fn() } catch (error) { onError(channel, error) } finally { setBusy('') }
  }
  const setAllModels = async disabled => {
    if (busy !== '' || modelBatchPending.current || !rpc || !models?.length) return
    modelBatchPending.current = true
    try {
      await accountAction(disabled ? 'models:hide' : 'models:show', async () => {
        await rpc('model.setAllDisabled', { provider: channel.id, disabled })
        await loadModels(); onChanged()
      })
    } finally { modelBatchPending.current = false }
  }
  const removeAccount = async accountId => {
    const entry = (accounts ?? []).find(row => row.id === accountId)
    if (typeof window !== 'undefined' && typeof window.confirm === 'function'
      && !window.confirm(t('chan.confirm.delete').replace('{name}', entry?.nickname ?? accountId))) return
    await accountAction('del:' + accountId, async () => {
      await rpc('account.delete', { accountId })
      onChanged(); await loadAccounts(); void loadBalances(true)
    })
  }
  const claim = async () => {
    if (!creditCapability?.claim || busy !== '' || claimPending.current) return
    claimPending.current = true; setBusy('claim'); setNotice('')
    try {
      const value = await rpc('credits.claimAll', { provider: channel.id }, 180_000)
      const summary = value?.summary ?? value
      const claimed = Number(summary?.claimed ?? 0), credit = Number(summary?.totalCredit ?? 0)
      const results = value?.results ?? []
      const failed = results.filter(row => row.outcome?.kind === 'failed')
      const ineligible = results.filter(row => row.outcome?.kind === 'ineligible')
      const already = results.filter(row => row.outcome?.kind === 'already-claimed')
      const alreadyCredit = already.reduce((sum, row) => {
        const amount = Number(row.outcome?.credit)
        return sum + (Number.isFinite(amount) && amount > 0 ? amount : 0)
      }, 0)
      const parts = []
      if (claimed > 0) parts.push(t('chan.claim.result').replace('{count}', String(claimed)).replace('{credit}', String(credit)))
      if (already.length > 0) parts.push(alreadyCredit > 0
        ? t('chan.claim.alreadyCredit').replace('{count}', String(already.length)).replace('{credit}', String(alreadyCredit))
        : t('chan.claim.already').replace('{count}', String(already.length)))
      if (failed.length > 0) parts.push(t('chan.claim.failed').replace('{reason}', failed.map(row => row.outcome.message).join('；')))
      if (ineligible.length > 0) parts.push(t('chan.claim.ineligible').replace('{count}', String(ineligible.length)).replace('{reason}', ineligible[0]?.outcome?.message ?? ''))
      setNotice(parts.length > 0 ? parts.join('；') : t('chan.claim.none'))
      void loadCredits(); void loadBalances(true)
    } catch (error) { onError(channel, error) } finally { claimPending.current = false; setBusy('') }
  }
  const creditFor = accountId => (credits ?? []).find(row => row.accountId === accountId)?.status ?? null
  const disabled = busy !== '' || !rpc
  const desktopImportBtn = (busyKey, rpcMethod, i18nPrefix) => btn('ofm_btn', {
    disabled, 'aria-busy': busy === busyKey ? 'true' : undefined, title: t(`${i18nPrefix}.import`),
    onClick: () => accountAction(busyKey, async () => {
      const value = await rpc(rpcMethod, {}, 30_000)
      const added = Number(value?.added ?? 0), updated = Number(value?.updated ?? 0)
      setNotice(added + updated > 0 ? t(`${i18nPrefix}.done`).replace('{added}', String(added)).replace('{updated}', String(updated)) : t(`${i18nPrefix}.none`))
      if (added + updated > 0) { onChanged(); await loadAccounts(); await loadModels(); void loadBalances(true) }
    }),
  }, busy === busyKey ? '…' : t(`${i18nPrefix}.import`))
  const foldToggle = (fold, count) => btn('ofm_foldtoggle', {
    'data-open': open === fold ? 'true' : 'false', onClick: () => void toggle(fold),
  }, h(Fragment, null, h(Chevron), t(`chan.fold.${fold}`), count === undefined ? null : ` (${count})`))

  const card = h('article', {
    className: `ofm_chan ofm_glass${chanState === 'off' ? ' off' : ''}`,
    'data-state': chanState,
    style: { '--chan-accent': channel.accent },
  },
    h('div', { className: 'ofm_chanhead' },
      h('span', { className: 'ofm_chanid' }, h('b', null, channel.name), h('span', null, channel.org)),
      h('span', { className: 'ofm_chanstate' }, h('span', { className: `ofm_dot ${connected ? 'ok' : closedByAccounts ? 'err' : ''}` }), stateText),
      typeof onRemove === 'function' ? btn('ofm_chanclose', { title: t('chan.hide'), 'aria-label': t('chan.hide'), onClick: () => onRemove(channel) }, '×') : null),
    h('div', { className: 'ofm_chanmeta' },
      h('span', null, `${t('chan.meta.accounts')} `, h('b', null, `${enabledCount}/${accountsCount}`)),
      h('span', null, `${t('chan.meta.models')} `, h('b', null, modelsLabel)),
      creditCapability ? h('span', { className: 'ofm_credittotal' }, `${balanceLabel} `,
        h('b', null, balanceLoading ? '…' : balancesKnown
          ? creditCapability.quota ? t('chan.credits.loaded').replace('{count}', String((balances ?? []).filter(row => Number.isFinite(row.balance?.total)).length)) : kilo(balancesTotal)
          : balances === undefined ? '…' : '—')) : null),
    h('div', { className: 'ofm_chanacts' },
      channel.id === 'trae' ? desktopImportBtn('traeDesktopImport', 'trae.desktop.import', 'chan.trae.desktop') : null,
      channel.id === 'workbuddy' ? desktopImportBtn('wbDesktopImport', 'workbuddy.desktop.import', 'chan.wb.desktop') : null,
      btn('ofm_btn', { disabled, 'aria-busy': busy === 'add' ? 'true' : undefined, onClick: startLogin }, busy === 'add' ? '…' : t('chan.act.add')),
      accountsCount > 0 ? btn('ofm_btn ghost', {
        disabled, 'aria-busy': busy === 'refreshAll' ? 'true' : undefined,
        onClick: () => accountAction('refreshAll', async () => {
          for (const row of accounts ?? await rpc('account.list', { provider: channel.id }).then(v => v?.accounts ?? [])) {
            try { await rpc('account.refresh', { accountId: row.id }, 90_000) } catch (error) { onError(channel, error) }
          }
          onChanged(); await loadAccounts(); void loadBalances(true)
        }),
      }, busy === 'refreshAll' ? '…' : t('chan.act.refresh')) : null,
      creditCapability ? btn('ofm_btn ghost', {
        disabled: balanceLoading || disabled, 'aria-busy': balanceLoading ? 'true' : undefined, onClick: () => void loadBalances(true),
      }, balanceLoading ? t('chan.credits.loading') : t('chan.credits.refresh')) : null,
      btn('ofm_btn ghost', {
        disabled, 'aria-busy': busy === 'refreshModels' ? 'true' : undefined,
        onClick: async () => {
          setBusy('refreshModels'); setNotice('')
          try { await rpc('model.refresh', { provider: channel.id }, 60_000); await loadModels(); flashNotice(t('chan.models.refreshed')) }
          catch (error) { onError(channel, error) } finally { setBusy('') }
        },
      }, busy === 'refreshModels' ? '…' : t('chan.models.refresh')),
      creditCapability?.claim ? btn('ofm_btn ghost', {
        disabled, 'aria-busy': busy === 'claim' ? 'true' : undefined, onClick: claim,
      }, busy === 'claim' ? '…' : t('chan.act.claim')) : null,
      foldToggle('accounts', accounts?.length),
      foldToggle('models', models?.length)),
    channel.id === 'meoo-web' ? h('div', { className: 'ofm_apikey' },
      btn('ofm_apikeyhead ofm_foldtoggle', {
        'data-open': apiKeyOpen ? 'true' : 'false', 'aria-expanded': apiKeyOpen ? 'true' : 'false',
        onClick: () => setApiKeyOpen(value => value !== true),
      }, h(Fragment, null, h(Chevron), h('b', null, t('chan.meooweb.apikey.title')),
        h('span', { className: `ofm_dot ${apiKeyState?.has === true ? 'ok' : ''}` }),
        h('span', null, apiKeyState === undefined ? '…' : apiKeyState?.has === true
          ? t('chan.meooweb.apikey.on').replace('{prefix}', String(apiKeyState?.prefix ?? ''))
          : t('chan.meooweb.apikey.off')))),
      apiKeyOpen ? h('div', { className: 'ofm_apikeybox' },
        h('p', { className: 'ofm_note ofm_apikeyhint' }, t('chan.meooweb.apikey.hint')),
        h('div', { className: 'ofm_apikeyrow' },
          h('input', {
            type: 'password', className: 'ofm_input', value: apiKeyText,
            placeholder: t('chan.meooweb.apikey.placeholder'), spellCheck: false, autoComplete: 'off',
            'aria-label': t('chan.meooweb.apikey.placeholder'),
            onChange: event => setApiKeyText(String(event.target.value ?? '')),
          }),
          btn('ofm_btn', {
            disabled: apiKeyBusy !== '' || apiKeyText.trim() === '', 'aria-busy': apiKeyBusy === 'apikey.set' ? 'true' : undefined,
            onClick: () => { void runApiKeyAction('apikey.set', { apiKey: apiKeyText.trim() }) },
          }, apiKeyBusy === 'apikey.set' ? '…' : t('chan.meooweb.apikey.save')),
          btn('ofm_btn ghost', {
            disabled: apiKeyBusy !== '' || !rpc, 'aria-busy': apiKeyBusy === 'apikey.auto' ? 'true' : undefined,
            title: t('chan.meooweb.apikey.autoHint'), onClick: () => { void runApiKeyAction('apikey.auto') },
          }, apiKeyBusy === 'apikey.auto' ? '…' : t('chan.meooweb.apikey.auto')),
          apiKeyState?.has === true ? btn('ofm_btn ghost', {
            disabled: apiKeyBusy !== '' || !rpc, onClick: () => { void runApiKeyAction('apikey.clear') },
          }, t('chan.meooweb.apikey.clear')) : null),
        apiKeyNote !== '' ? h('p', { className: 'ofm_note', role: 'status' }, apiKeyNote) : null,
        typeof apiKeyState?.path === 'string' && apiKeyState.path !== ''
          ? h('p', { className: 'ofm_note ofm_mono' }, t('chan.meooweb.apikey.where').replace('{path}', apiKeyState.path)) : null) : null) : null,
    channel.id === 'meoo-web' ? h(DailyLoginRow, {
      t, state: daily, busy: dailyBusy !== '', running: dailyBusy === 'run',
      onRun: () => { void runDailyLogin() }, onAuto: enabled => { void toggleDailyAuto(enabled) },
    }) : null,
    typeof channel.noteKey === 'string' ? h('p', { className: 'ofm_note ofm_channote' }, t(channel.noteKey)) : null,
    extraSection,
    notice !== '' ? h('p', { className: 'ofm_note' }, notice) : null,
    balanceError !== '' ? h('p', { className: 'ofm_balanceerror', role: 'alert' }, t('chan.credits.failed').replace('{reason}', balanceError))
      : balanceFailures > 0 ? h('p', { className: 'ofm_balanceerror', role: 'status' }, t('chan.credits.partial').replace('{count}', String(balanceFailures))) : null,
    open === 'accounts' ? h('div', { className: 'ofm_chanfold' },
      accounts === undefined ? h('div', { className: 'ofm_skel', style: { minHeight: 44 } })
        : accounts.length === 0 ? h('p', { className: 'ofm_note' }, t('chan.noAccount'))
          : h('div', { className: 'ofm_acctlist' }, accounts.map(row => {
            const credit = creditFor(row.id)
            const pending = row.refreshable !== true && !Number.isFinite(row.expiresAt)
            const multi = row.active !== undefined
            const balance = balanceOf(row.id)
            const result = creditCapability ? (balances ?? []).find(entry => entry.accountId === row.id) : null
            const balanceNode = !creditCapability ? null
              : balanceLoading ? h('span', { className: 'ofm_note' }, t('chan.credits.loading'))
                : (balance === null || !Number.isFinite(balance.total))
                  ? h('span', { className: 'ofm_balanceerror' }, balanceError ? t('chan.credits.failed').replace('{reason}', balanceError) : result?.error || t('chan.credits.unavailable'))
                  : h('span', { className: 'ofm_creditbadge strong', title: balanceLabel },
                    `${balanceLabel} ${creditCapability.quota ? (balance.packages ?? []).map(pkg => `${pkg.name} ${pkg.remaining}%`).join(' · ') || '—' : kilo(balance.total)}`)
            return h('div', { className: 'ofm_acct' + (pending ? ' pending' : '') + (multi && row.active ? ' current' : ''), key: row.id },
              h('span', { className: 'ofm_acctname', title: row.nickname ?? row.id }, row.nickname ?? row.id),
              multi && row.active === true ? h('span', { className: 'ofm_creditbadge current' }, t('chan.act.inuse')) : null,
              multi && row.active !== true && row.enabled !== false ? btn('ofm_minibtn', {
                disabled, onClick: () => accountAction('use:' + row.id, async () => {
                  await rpc('account.use', { accountId: row.id }); onChanged(); await loadAccounts(); void loadBalances(true)
                }),
              }, t('chan.act.use')) : null,
              h('span', { className: 'ofm_acctmeta' }, row.enabled === false ? t('chan.disabled') : t('chan.enabled'), ' · ', expiryText(row, t)),
              authExpiryBadge(row, t),
              row.dead === true ? h('span', { className: 'ofm_tagpill dead', title: typeof row.deadReason === 'string' ? row.deadReason : '' }, t('chan.acct.dead')) : null,
              credit?.todayCheckedIn === true ? h('span', { className: 'ofm_creditbadge' },
                Number.isFinite(credit.todayCredit) && credit.todayCredit > 0 ? t('chan.credit.today').replace('{credit}', String(credit.todayCredit)) : t('chan.credit.todayPlain')) : null,
              credit?.ineligible === true ? h('span', { className: 'ofm_tagpill', title: typeof credit.message === 'string' ? credit.message : '' }, t('chan.credit.ineligible')) : null,
              balanceNode,
              h('span', { className: 'ofm_acctacts' },
                row.dead === true ? btn('ofm_minibtn', {
                  disabled, onClick: () => {
                    if (channel.login !== 'window') {
                      void startLogin()
                      return
                    }
                    void accountAction('relogin:' + row.id, async () => {
                      setNotice(t('chan.login.window'))
                      const value = await rpc('login.window', { accountId: row.id, clear: true }, 360_000)
                      if (value?.ok !== true) throw new Error(String(value?.error ?? '登录窗没完成'))
                      onChanged(); await loadAccounts(); void loadModels(); void loadCredits()
                    })
                  },
                }, t('chan.acct.relogin')) : null,
                btn('ofm_minibtn', {
                  disabled, onClick: () => accountAction('test:' + row.id, async () => {
                    const value = await rpc('account.test', { accountId: row.id }, 90_000)
                    setNotice(value?.ok === false
                      ? t('chan.test.failed').replace('{reason}', value?.message ?? value?.error ?? '')
                      : t('chan.test.ok').replace('{ms}', String(value?.ms ?? value?.latencyMs ?? '—')))
                  }),
                }, t('chan.act.test')),
                btn('ofm_minibtn', {
                  disabled, onClick: () => accountAction('refresh:' + row.id, async () => {
                    await rpc('account.refresh', { accountId: row.id }, 90_000); onChanged(); await loadAccounts(); void loadBalances(true)
                  }),
                }, t('chan.act.refresh')),
                btn('ofm_minibtn', {
                  disabled, onClick: () => accountAction('toggle:' + row.id, async () => {
                    await rpc('account.update', { accountId: row.id, patch: { enabled: row.enabled === false } }); onChanged(); await loadAccounts()
                  }),
                }, row.enabled === false ? t('chan.act.enable') : t('chan.act.disable')),
                btn('ofm_minibtn danger', { disabled, onClick: () => void removeAccount(row.id) }, t('chan.act.delete'))))
          }))) : null,
    open === 'models' ? h('div', { className: 'ofm_chanfold' },
      channel.id === 'qwenwork' ? h('div', { className: 'ofm_row', style: { marginBottom: '6px' } },
        h('span', {
          className: 'ofm_badge ' + (modelMeta.catalogFallback !== false ? 'region-blocked' : 'available'), role: 'status',
          title: modelMeta.catalogFallback !== false ? '目录仍是内置静态表，尚未成功从上游拉取' : '目录来自上游实时清单',
        }, modelMeta.catalogFallback !== false ? '内置列表(离线)' : `实时 · 上次拉取 ${formatQwenFetchedAt(modelMeta.lastFetchedAt)}`),
        h('span', { style: { flex: 1 } }),
        btn('ofm_btn ghost', { disabled, 'aria-busy': busy === 'refreshModels' ? 'true' : undefined, onClick: () => { void reloadQwenModels() } },
          busy === 'refreshModels' ? '…' : '重新获取模型')) : null,
      models === undefined ? h('div', { className: 'ofm_skel', style: { minHeight: 44 } })
        : models.length === 0 ? h('p', { className: 'ofm_note' }, '—')
          : h(Fragment, null,
            h('div', { className: 'ofm_row' },
              h('span', { className: 'ofm_note' }, t('chan.model.enabledCount')
                .replace('{enabled}', String(models.filter(model => model.disabled !== true).length))
                .replace('{total}', String(models.length))),
              btn('ofm_btn ghost', { disabled, title: t('chan.model.allScope'), 'aria-busy': busy === 'models:show' ? 'true' : undefined, onClick: () => void setAllModels(false) }, t('chan.model.enableAll')),
              btn('ofm_btn ghost', { disabled, title: t('chan.model.allScope'), 'aria-busy': busy === 'models:hide' ? 'true' : undefined, onClick: () => void setAllModels(true) }, t('chan.model.disableAll'))),
            h('div', { className: 'ofm_modellist' }, models.map(model => h('div', {
              className: 'ofm_modelrow' + (model.disabled === true ? ' off' : ''), key: model.id,
            },
              h('span', { className: 'ofm_id', title: model.id }, model.name ?? model.id),
              model.isFree === true ? h('span', { className: 'ofm_tagpill free' }, t('chan.model.free')) : null,
              model.route === 'cookie' ? h('span', { className: 'ofm_tagpill' }, t('chan.meooweb.route.web'))
                : model.route === 'agent' ? h('span', { className: 'ofm_tagpill' }, t('chan.meooweb.route.api')) : null,
              model.dead === true ? h('span', { className: 'ofm_tagpill dead' }, t('chan.model.dead')) : null,
              typeof model.forbiddenReason === 'string' && model.forbiddenReason !== ''
                ? h('span', { className: 'ofm_tagpill dead', title: model.forbiddenReason }, t('chan.model.forbidden')) : null,
              model.quotaBlocked === true ? h('span', { className: 'ofm_tagpill dead', title: t('chan.model.quotaBlockedHint') }, t('chan.model.quotaBlocked')) : null,
              model.disabled === true ? h('span', { className: 'ofm_tagpill' }, t('chan.model.hidden')) : null,
              btn('ofm_minibtn', { disabled: !rpc, title: t('chan.model.degrade'), onClick: () => { void runDegrade(model) } }, t('chan.model.degrade')),
              btn('ofm_minibtn', {
                disabled, onClick: () => accountAction('model:' + model.id, async () => {
                  if (model.dead === true) await rpc('model.clearDead', { provider: channel.id, modelId: model.id })
                  else await rpc('model.setDisabled', { provider: channel.id, modelId: model.id, disabled: model.disabled !== true })
                  await loadModels(); onChanged()
                }),
              }, model.dead === true ? t('chan.model.restore') : model.disabled === true ? t('chan.model.on') : t('chan.model.off'))))))) : null)

  const modal = login === null ? null : h(DialogModal, {
    label: t('chan.login.title').replace('{name}', channel.name),
    body: h('div', { className: 'ofm_loginbody' },
      h('div', { className: 'ofm_loginstep' }, h('b', null, '1'), h('span', null, t('chan.login.step1'))),
      h('div', { className: 'ofm_loginstep' }, h('b', null, '2'), h('span', null, t('chan.login.step2'))),
      login.url === '' ? null : h('code', { className: 'ofm_mono', style: { wordBreak: 'break-all', whiteSpace: 'pre-wrap' } }, login.url),
      h('p', { className: 'ofm_note ofm_scanline' }, t('chan.login.waiting'))),
    foot: h(Fragment, null,
      login.url === '' ? null : h('a', { className: 'ofm_btn primary', href: login.url, target: '_blank', rel: 'noreferrer noopener' }, t('chan.login.open')),
      btn('ofm_btn ghost', { onClick: () => { if (['deveco', 'capy', 'deepseek-web'].includes(channel.id) && rpc) void Promise.resolve(rpc('login.cancel', {})).catch(() => {}); setLogin(null) } }, t('chan.login.cancel'))),
  })
  const degradeModal = degrade === null ? null : h(DialogModal, {
    label: t('chan.degrade.title').replace('{name}', degrade.name ?? ''),
    body: degrade.running === true
      ? h('p', { className: 'ofm_note' }, t('chan.degrade.running'))
      : degrade.value !== undefined && degrade.value.ok === true
        ? h(Fragment, null,
          h('p', { className: 'ofm_note' }, t('chan.degrade.meta')
            .replace('{first}', String(degrade.value.firstMs ?? 0))
            .replace('{total}', String(degrade.value.totalMs ?? 0))
            .replace('{account}', String(degrade.value.nickname ?? ''))),
          h('pre', { className: 'ofm_mono', style: { margin: 0, maxHeight: '52vh', overflow: 'auto', whiteSpace: 'pre', lineHeight: 1.1, fontSize: '12px' } },
            degrade.value.text === '' ? t('chan.degrade.empty') : degrade.value.text))
        : h('p', { className: 'ofm_note' }, t('chan.degrade.failed').replace('{reason}', String(degrade.value?.message ?? '—'))),
    foot: h(Fragment, null,
      btn('ofm_btn ghost', { disabled: degrade.running === true, onClick: () => { void runDegrade({ id: degrade.modelId, name: degrade.name }) } }, t('chan.degrade.retry')),
      btn('ofm_btn ghost', { onClick: () => setDegrade(null) }, t('chan.degrade.close'))),
  })
  return h(Fragment, null, card, modal, degradeModal)
}

export { closeLoginPopup, expiryText, authExpiryBadge, ChannelCard }
