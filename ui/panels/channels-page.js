import { h, useState, useEffect, useMemo, useRef, useCallback } from '../react.js'
import { api, post, useChannelRpc } from '../rpc.js'
import { showToast, Switch, Pill } from '../dom.js'
import {
  CHANNEL_PROVIDERS,
  FIXED_CARDS,
  DOUBAO_CHANNEL,
  QWENWORK_CHANNEL,
  DEVECO_CHANNEL,
  MEOOWEB_CHANNEL,
} from '../channels/registry.js'
import { createDoubaoRpc } from '../channels/doubao-rpc.js'
import { createQwenWorkRpc } from '../channels/qwenwork-rpc.js'
import { createDevecoRpc } from '../channels/deveco-rpc.js'
import { createMeooWebRpc } from '../channels/meoo-web-rpc.js'
import { ChannelCard } from '../channels/channel-card.js'
import { GatewayCard } from './gateway-card.js'
import { MiMoCard } from './mimo-card.js'
import { CLI_SPECS, CliLaneCard } from './cli-lane-card.js'
import { RiskNotice } from './risk-notice.js'

function normalizeHiddenChannels(value) {
  if (!Array.isArray(value)) return []
  const ids = value.filter(id => typeof id === 'string' && /^[a-z][a-z0-9_-]{1,39}$/.test(id))
  return [...new Set(ids)].slice(0, 64)
}
function ChannelsPage(props) {
  const { t, ctx, summary } = props
  const { available, rpc } = useChannelRpc(ctx)
  const [auto, setAuto] = useState(undefined)
  const loadAuto = useCallback(async () => {
    if (!available) return
    try { const value = await rpc('usage.autoCheckin', {}, 30_000); setAuto(value?.autoCheckin ?? null) } catch { setAuto(null) }
  }, [available, rpc])
  useEffect(() => { void loadAuto() }, [loadAuto])
  const toggleAuto = async () => {
    try { const value = await rpc('usage.autoCheckin', { enabled: auto?.enabled !== true }, 60_000); setAuto(value?.autoCheckin ?? null) } catch { /* the status refresh tells */ }
  }
  const [statuses, setStatuses] = useState(undefined)
  const doubaoRpc = useMemo(() => createDoubaoRpc(), [])
  const [doubaoStatus, setDoubaoStatus] = useState(undefined)
  const loadDoubao = useCallback(async () => {
    try {
      const data = await api('/doubao/status', { timeout: 30_000 })
      const accounts = Array.isArray(data?.accounts) ? data.accounts : []
      const models = new Map()
      let disabled = 0
      for (const account of accounts) {
        for (const model of account.modelList ?? []) {
          models.set(model.id, true)
          if (model.disabled === true) disabled += 1
        }
      }
      setDoubaoStatus({
        accounts: { total: accounts.length, enabled: accounts.filter(row => row.enabled !== false).length },
        models: { total: models.size, disabled },
      })
    } catch {
      setDoubaoStatus({ accounts: { total: 0, enabled: 0 }, models: { total: 0, disabled: 0 } })
    }
  }, [])
  useEffect(() => { void loadDoubao() }, [loadDoubao])
  const qwenRpc = useMemo(() => createQwenWorkRpc(), [])
  const [qwenStatus, setQwenStatus] = useState(undefined)
  const loadQwen = useCallback(async () => {
    try {
      const data = await api('/qwenwork/status', { timeout: 30_000 })
      const signedIn = data?.signedIn === true
      const models = qwenworkModelsOf(data)
// 老宿主没有这个字段时退回「登录了就算 1 个」，别把卡片显示成 0。
      const rows = Array.isArray(data?.accounts) ? data.accounts : []
      const total = rows.length > 0 ? rows.length : (signedIn ? 1 : 0)
      const enabled = rows.length > 0 ? rows.filter(row => row?.enabled !== false).length : (signedIn ? 1 : 0)
      setQwenStatus({
        accounts: { total, enabled },
        models: { total: models.length, disabled: models.filter(model => model.disabled === true).length },
      })
    } catch {
      setQwenStatus({ accounts: { total: 0, enabled: 0 }, models: { total: 0, disabled: 0 } })
    }
  }, [])
  useEffect(() => { void loadQwen() }, [loadQwen])
  const devecoRpc = useMemo(() => createDevecoRpc(), [])
  const [devecoStatus, setDevecoStatus] = useState(undefined)
  const loadDeveco = useCallback(async () => {
    try {
      const data = await api('/deveco/status', { timeout: 30_000 })
      const signedIn = data?.signedIn === true
      const rows = Array.isArray(data?.accounts) ? data.accounts : []
      const models = Array.isArray(data?.models) ? data.models : []
      setDevecoStatus({
        signedIn,
        accounts: { total: rows.length, enabled: rows.filter(row => row?.enabled !== false).length },
        models: { total: models.length, disabled: models.filter(row => row?.disabled === true).length },
      })
    } catch {
      setDevecoStatus({ accounts: { total: 0, enabled: 0 }, models: { total: 0, disabled: 0 } })
    }
  }, [])
  useEffect(() => { void loadDeveco() }, [loadDeveco])
  const meooWebRpc = useMemo(() => createMeooWebRpc(), [])
  const [meooWebStatus, setMeooWebStatus] = useState(undefined)
  const loadMeooWeb = useCallback(async () => {
    try {
      const data = await api('/meooweb/status', { timeout: 30_000 })
      const signedIn = data?.signedIn === true
      const models = qwenworkModelsOf(data)
// 账号条数读后端真行；老宿主没有 accounts 字段时才退回「登录了就是 1 条」。
      const accountRows = Array.isArray(data?.accounts) ? data.accounts : []
      const total = accountRows.length > 0 ? accountRows.length : (signedIn ? 1 : 0)
      const enabled = accountRows.length > 0
        ? accountRows.filter(row => row?.enabled !== false).length
        : (signedIn ? 1 : 0)
      setMeooWebStatus({
        signedIn,
        error: String(data?.error ?? ''),
        accounts: { total, enabled },
        models: { total: models.length, disabled: models.filter(model => model.disabled === true).length },
      })
    } catch {
// 一次取数失败（老宿主 404、网关抖动）不能把「已经登录着」擦成未登录：
      setMeooWebStatus(previous => previous ?? { signedIn: false, error: '', accounts: { total: 0, enabled: 0 }, models: { total: 0, disabled: 0 } })
    }
  }, [])
  useEffect(() => { void loadMeooWeb() }, [loadMeooWeb])
  const [error, setError] = useState('')
  const [hiddenChannels, setHiddenChannels] = useState(undefined)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    let alive = true
    api('/summary')
      .then(data => { if (alive) setHiddenChannels(normalizeHiddenChannels(data?.settings?.hiddenChannels)) })
      .catch(() => { if (alive) setHiddenChannels([]) })
    return () => { alive = false }
  }, [])
  const hidden = hiddenChannels ?? []
  const hasAccount = row => (statuses?.[row.id]?.accounts?.enabled ?? 0) > 0
  const visibleProviders = CHANNEL_PROVIDERS
    .filter(row => !hidden.includes(row.id))
    .sort((a, b) => Number(hasAccount(b)) - Number(hasAccount(a)))
// 能接，平时不碍事。statuses 还没回来时先全摆出来，否则首屏会像卡全丢了。
  const filledProviders = statuses === undefined ? visibleProviders : visibleProviders.filter(hasAccount)
  const emptyProviders = statuses === undefined ? [] : visibleProviders.filter(row => !hasAccount(row))
  const [pendingLogin, setPendingLogin] = useState(null)
  const hideableCards = [...FIXED_CARDS, ...CHANNEL_PROVIDERS]
  const hiddenProviders = hideableCards.filter(row => hidden.includes(row.id))
  const addCandidates = []
  for (const row of [...hiddenProviders, ...emptyProviders]) {
    if (!addCandidates.some(item => item.id === row.id)) addCandidates.push(row)
  }
// 登录成功后这张渠道会立刻进 filledProviders，临时卡要当场让位，否则同一张
  const pendingChannel = pendingLogin === null || hasAccount({ id: pendingLogin })
    ? null
    : hideableCards.find(row => row.id === pendingLogin) ?? null
  const closePendingLogin = useCallback(() => setPendingLogin(null), [])
  const saveHidden = useCallback(async (next) => {
    const list = normalizeHiddenChannels(next)
    const before = hiddenChannels ?? []
    setHiddenChannels(list)
    try {
      await post('/settings', { hiddenChannels: list }, 8_000)
    } catch (err) {
      setHiddenChannels(before)
      showToast({ title: t('chan.hide.failed'), body: String(err?.message ?? err).slice(0, 120), tone: 'warn' })
    }
  }, [hiddenChannels, t])
  const onRemove = useCallback(channel => { void saveHidden([...(hiddenChannels ?? []), channel.id]) }, [saveHidden, hiddenChannels])
  const pack = summary?.channels ?? { state: 'pending', error: '' }
  const [ready, setReady] = useState(true)
  const statusGeneration = useRef(0)
  const statusRetry = useRef(null)
  const statusRequest = useRef(0)
  const statusApplied = useRef(0)
  const loadStatus = useCallback(async (attempt = 0, generation = statusGeneration.current) => {
    if (attempt === 0) { clearTimeout(statusRetry.current); statusRetry.current = null }
    if (!available) return
    const request = ++statusRequest.current
    const transport = channelTransport(rpc)
    const current = () => generation === statusGeneration.current && request >= statusApplied.current
      && sameChannelTransport(transport, channelTransport(rpc))
    try {
// 桌面端的宿主 RPC 会挂起不返回（provider.status 永远 pending），
      let value
      try {
        const listed = await api('/channels', { timeout: 15_000 })
        value = { statuses: listed?.statuses ?? {} }
      } catch (restError) {
        value = await rpc('provider.status', { providers: CHANNEL_PROVIDERS.map(row => row.id) }, 8_000)
      }
      if (request < statusApplied.current) return
      statusApplied.current = request
      diagApplies++
      setStatuses(value?.statuses ?? {})
      setReady(true)
      setError('')
    } catch (err) {
      if (request < statusApplied.current) return
      if (attempt < 4) {
        clearTimeout(statusRetry.current)
        statusRetry.current = setTimeout(() => { if (current()) void loadStatus(attempt + 1, generation) }, 4000)
        return
      }
      setError(String(err?.message ?? err))
    }
  }, [available, rpc])
  useEffect(() => {
    diagMounts++
    void loadStatus()
    return () => { statusGeneration.current++; clearTimeout(statusRetry.current); statusRetry.current = null }
  }, [loadStatus])
  useEffect(() => {
    if (!available) return undefined
    const timer = setInterval(() => { void loadStatus() }, 45_000)
    return () => clearInterval(timer)
  }, [available, loadStatus])
  const onChanged = useCallback(() => {
    void loadStatus()
    void loadDoubao()
    void loadQwen()
    void loadMeooWeb()
    void loadDeveco()
    try { window.dispatchEvent(new CustomEvent('ofm:channels')) } catch { /* no window */ }
  }, [loadStatus, loadDoubao, loadQwen, loadMeooWeb, loadDeveco])
  const onError = useCallback((channel, err) => {
    const reason = String(err?.message ?? err)
    showToast({ title: t('chan.error').replace('{reason}', reason).slice(0, 120), body: channel.name, tone: 'warn' })
  }, [t])

// 计数只数页面上还在的卡：收起的那几张不参与分母，否则会出现「4/11」这种
  const connected = statuses === undefined ? 0 : filledProviders.length
  const failed = !ready && pack.state === 'failed'
  const [riskAccepted, setRiskAccepted] = useState(undefined)
  useEffect(() => {
    let alive = true
    api('/summary').then(data => { if (alive) setRiskAccepted(data?.settings?.riskAccepted === true) })
      .catch(() => { if (alive) setRiskAccepted(true) })  // 读不到就别拦人，界面本来就有错误提示
    return () => { alive = false }
  }, [])
  const acceptRisk = useCallback(() => {
    setRiskAccepted(true)
    void post('/settings', { riskAccepted: true }).catch(() => {})
  }, [])
  if (riskAccepted === false) {
    return h('div', { className: 'ofm_page' }, h(RiskNotice, { onAccept: acceptRisk }))
  }
  return h('div', { className: 'ofm_page' },
    h('header', { className: 'ofm_hero ofm_glass' },
      h('div', { className: 'ofm_pagehead' },
        h('div', { className: 'ofm_pagetitle' },
          h('h2', null, t('chan.title')),
          h('p', { className: 'ofm_pagesub' }, t('chan.sub'))),
        h('div', { className: 'ofm_pills' },
          h(Pill, { strong: true, tone: ready ? 'ok' : failed ? 'err' : 'warn' },
            ready ? `${connected}/${filledProviders.length} ${t('chan.state.on')}` : t('chan.state.off')),
          h(Pill, null, `${t('chan.meta.accounts')} ${statuses === undefined ? '—' : visibleProviders.reduce((sum, row) => sum + (statuses[row.id]?.accounts?.enabled ?? 0), 0)}`))),
      auto == null ? null : h('div', { className: 'ofm_row' },
        h(Switch, { checked: auto.enabled === true, label: t('chan.auto.title'), onChange: () => void toggleAuto() }),
        h(Pill, { tone: auto.running === true ? 'warn' : auto.ranToday === true ? 'ok' : '' },
          auto.running === true ? t('chan.auto.running') : auto.ranToday === true ? t('chan.auto.ran') : t('chan.auto.off')),
        typeof auto.lastResult === 'string' && auto.lastResult !== '' ? h('span', { className: 'ofm_note', title: auto.lastResult }, t('chan.auto.last').replace('{result}', auto.lastResult.length > 60 ? `${auto.lastResult.slice(0, 60)}…` : auto.lastResult)) : null)),
    failed ? h('div', { className: 'ofm_callout ofm_error' },
      h('div', null, t('chan.pack.failed').replace('{reason}', pack.error ?? ''), h('div', { className: 'ofm_note' }, t('chan.pack.hint')))) : null,
    !available ? h('div', { className: 'ofm_callout' }, h('div', null, t('chan.rpc.unavailable'))) : null,
    !ready && available ? h('div', { className: 'ofm_chanwrap' },
      [0, 1, 2].map(index => h('div', { className: 'ofm_skel', key: index, style: { minHeight: 168 } }))) : null,
    ready ? h('div', { className: 'ofm_chanwrap' }, [hidden.includes('mimo') ? null : h(MiMoCard, { key: 'mimo', t, onRemove }), hidden.includes('cli-lane') ? null : h(CliLaneCard, { key: 'cli-lane', spec: CLI_SPECS.codebuddy, t, onRemove }), hidden.includes('antigravity') ? null : h(CliLaneCard, { key: 'antigravity', spec: CLI_SPECS.antigravity, t, onRemove }), h(GatewayCard, { key: 'gateway', t, rpc: available ? rpc : null }), hidden.includes('doubao') ? null : h(ChannelCard, { key: 'doubao', channel: DOUBAO_CHANNEL, status: doubaoStatus, rpc: doubaoRpc, t, onError, onChanged, onRemove }), ...filledProviders.map(channel => h(ChannelCard, {
      key: channel.id,
      channel,
      status: statuses?.[channel.id],
      rpc: available ? rpc : null,
      t,
      onError,
      onChanged,
      onRemove,
    })), hidden.includes('qwenwork') ? null : h(ChannelCard, { key: 'qwenwork', channel: QWENWORK_CHANNEL, status: qwenStatus, rpc: qwenRpc, t, onError, onChanged, onRemove }), hidden.includes('meoo-web') ? null : h(ChannelCard, { key: 'meoo-web', channel: MEOOWEB_CHANNEL, status: meooWebStatus, rpc: meooWebRpc, t, onError, onChanged, onRemove }), hidden.includes('deveco') ? null : h(ChannelCard, { key: 'deveco', channel: DEVECO_CHANNEL, status: devecoStatus, rpc: devecoRpc, t, onError, onChanged, onRemove }),
    pendingChannel === null ? null : h(ChannelCard, {
      key: `pending-${pendingChannel.id}`,
      channel: pendingChannel,
      status: statuses?.[pendingChannel.id],
      rpc: available ? rpc : null,
      t,
      onError,
      onChanged,
      onRemove,
      autoLogin: true,
      onAutoSettled: closePendingLogin,
    })]) : null,
    ready ? h('div', { className: 'ofm_addzone' },
      h('button', {
        type: 'button',
        className: 'ofm_btn ofm_addbtn',
        'aria-expanded': adding ? 'true' : 'false',
        disabled: addCandidates.length === 0,
        title: addCandidates.length === 0 ? t('chan.add.none') : t('chan.add.sub'),
        onClick: () => setAdding(value => !value),
      }, addCandidates.length === 0 ? t('chan.add.none') : `＋ ${t('chan.add.title')} (${addCandidates.length})`),
      adding && addCandidates.length > 0 ? h('div', { className: 'ofm_addlist' },
        addCandidates.map(channel => {
          const needsLogin = !hasAccount(channel) && CHANNEL_PROVIDERS.some(row => row.id === channel.id)
          return h('button', {
            key: channel.id,
            type: 'button',
            className: needsLogin ? 'ofm_addchip unlinked' : 'ofm_addchip',
            style: { '--chan-accent': channel.accent },
            title: needsLogin ? `${channel.name} · ${t('chan.add.unlinked')}` : channel.name,
            onClick: () => {
              if (!needsLogin) {
                void saveHidden((hiddenChannels ?? []).filter(id => id !== channel.id))
                return
              }
// 未接入：先把这张从收起名单里放出来（否则登录成功了它还挂在
              if (hidden.includes(channel.id)) {
                void saveHidden((hiddenChannels ?? []).filter(id => id !== channel.id))
              }
              setPendingLogin(channel.id)
              setAdding(false)
            },
          }, h('b', null, channel.name), h('span', null, needsLogin ? t('chan.add.unlinked') : channel.org))
        })) : null) : null,
    error !== '' && !failed ? h('p', { className: 'ofm_note' }, `${t('chan.error').replace('{reason}', error)}`) : null)
}

export { normalizeHiddenChannels, ChannelsPage }
