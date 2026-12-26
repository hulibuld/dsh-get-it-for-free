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
  CAPY_CHANNEL,
  DEEPSEEK_WEB_CHANNEL,
  channelTransport,
  sameChannelTransport,
} from '../channels/registry.js'
import { createDoubaoRpc } from '../channels/doubao-rpc.js'
import { createQwenWorkRpc, qwenworkModelsOf } from '../channels/qwenwork-rpc.js'
import { createDevecoRpc } from '../channels/deveco-rpc.js'
import { createMeooWebRpc } from '../channels/meoo-web-rpc.js'
import { createCapyRpc, parseCapyStatus } from '../channels/capy-rpc.js'
import { CapyOutletPanel } from '../channels/capy-outlet-panel.js'
import { createDeepSeekWebRpc, parseDeepSeekWebStatus } from '../channels/deepseek-web-rpc.js'
import { DeepSeekWebTokenPanel } from '../channels/deepseek-web-token-panel.js'
import { countStatus, emptyStatus } from '../channels/http-rpc-helpers.js'
import { ChannelCard } from '../channels/channel-card.js'
import { GatewayCard } from './gateway-card.js'
import { MiMoCard } from './mimo-card.js'
import { CLI_SPECS, CliLaneCard } from './cli-lane-card.js'
import { RiskNotice } from './risk-notice.js'

let diagMounts = 0
let diagApplies = 0

function normalizeHiddenChannels(value) {
  if (!Array.isArray(value)) return []
  const ids = value.filter(id => typeof id === 'string' && /^[a-z][a-z0-9_-]{1,39}$/.test(id))
  return [...new Set(ids)].slice(0, 64)
}

function useChannelStatusLoader(path, parse, fallback, keepPrevOnError = false) {
  const [state, setState] = useState(undefined)
  const load = useCallback(async () => {
    try {
      const data = await api(path, { timeout: 30_000 })
      setState(parse(data))
    } catch {
      setState(prev => (keepPrevOnError && prev !== undefined) ? prev : fallback)
    }
  }, [path])
  useEffect(() => { void load() }, [load])
  return [state, load]
}

const parseDoubaoStatus = data => {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : []
  const models = new Map()
  let disabled = 0
  for (const account of accounts) {
    for (const model of account.modelList ?? []) {
      models.set(model.id, true)
      if (model.disabled === true) disabled += 1
    }
  }
  return {
    accounts: { total: accounts.length, enabled: accounts.filter(row => row.enabled !== false).length },
    models: { total: models.size, disabled },
  }
}

const parseRowOrSignedIn = (data, extra) => {
  const signedIn = data?.signedIn === true
  const rows = Array.isArray(data?.accounts) ? data.accounts : []
  const models = qwenworkModelsOf(data)
  const total = rows.length > 0 ? rows.length : (signedIn ? 1 : 0)
  const enabled = rows.length > 0 ? rows.filter(row => row?.enabled !== false).length : (signedIn ? 1 : 0)
  return { ...extra, accounts: { total, enabled }, models: { total: models.length, disabled: models.filter(model => model.disabled === true).length } }
}

const parseQwenStatus = data => parseRowOrSignedIn(data, {})
const parseMeooWebStatus = data => parseRowOrSignedIn(data, { signedIn: data?.signedIn === true, error: String(data?.error ?? '') })
const parseDevecoStatus = data => countStatus(
  Array.isArray(data?.accounts) ? data.accounts : [],
  Array.isArray(data?.models) ? data.models : [],
  { signedIn: data?.signedIn === true },
)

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
    try { const value = await rpc('usage.autoCheckin', { enabled: auto?.enabled !== true }, 60_000); setAuto(value?.autoCheckin ?? null) } catch { /* status refresh shows state */ }
  }
  const [statuses, setStatuses] = useState(undefined)
  const doubaoRpc = useMemo(() => createDoubaoRpc(), [])
  const qwenRpc = useMemo(() => createQwenWorkRpc(), [])
  const devecoRpc = useMemo(() => createDevecoRpc(), [])
  const meooWebRpc = useMemo(() => createMeooWebRpc(), [])
  const capyRpc = useMemo(() => createCapyRpc(), [])
  const deepseekWebRpc = useMemo(() => createDeepSeekWebRpc(), [])
  const [doubaoStatus, loadDoubao] = useChannelStatusLoader('/doubao/status', parseDoubaoStatus, emptyStatus())
  const [qwenStatus, loadQwen] = useChannelStatusLoader('/qwenwork/status', parseQwenStatus, emptyStatus())
  const [devecoStatus, loadDeveco] = useChannelStatusLoader('/deveco/status', parseDevecoStatus, emptyStatus())
  const [meooWebStatus, loadMeooWeb] = useChannelStatusLoader('/meooweb/status', parseMeooWebStatus, emptyStatus({ signedIn: false, error: '' }), true)
  const [capyStatus, loadCapy] = useChannelStatusLoader('/capy/status', parseCapyStatus, emptyStatus({ signedIn: false, proxy: { mode: 'none', qualified: false } }))
  const [deepseekWebStatus, loadDeepSeekWeb] = useChannelStatusLoader('/deepseek-web/status', parseDeepSeekWebStatus, emptyStatus({ signedIn: false }))
  const [error, setError] = useState('')
  const hasPropSettings = summary?.settings !== undefined
  const [hiddenChannels, setHiddenChannels] = useState(() => (hasPropSettings ? normalizeHiddenChannels(summary.settings.hiddenChannels) : undefined))
  const [riskAccepted, setRiskAccepted] = useState(() => (hasPropSettings ? summary.settings.riskAccepted === true : undefined))
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    if (summary?.settings !== undefined) {
      setHiddenChannels(normalizeHiddenChannels(summary.settings.hiddenChannels))
      setRiskAccepted(summary.settings.riskAccepted === true)
      return undefined
    }
    let alive = true
    api('/summary')
      .then(data => {
        if (!alive) return
        setHiddenChannels(normalizeHiddenChannels(data?.settings?.hiddenChannels))
        setRiskAccepted(data?.settings?.riskAccepted === true)
      })
      .catch(() => {
        if (!alive) return
        setHiddenChannels([])
        setRiskAccepted(true)
      })
    return () => { alive = false }
  }, [summary?.settings])
  const hidden = hiddenChannels ?? []
  const hasAccount = row => (statuses?.[row.id]?.accounts?.enabled ?? 0) > 0
  const visibleProviders = CHANNEL_PROVIDERS
    .filter(row => !hidden.includes(row.id))
    .sort((a, b) => Number(hasAccount(b)) - Number(hasAccount(a)))
  const filledProviders = statuses === undefined ? visibleProviders : visibleProviders.filter(hasAccount)
  const emptyProviders = statuses === undefined ? [] : visibleProviders.filter(row => !hasAccount(row))
  const [pendingLogin, setPendingLogin] = useState(null)
  const hideableCards = [...FIXED_CARDS, ...CHANNEL_PROVIDERS]
  const hiddenProviders = hideableCards.filter(row => hidden.includes(row.id))
  const addCandidates = []
  for (const row of [...hiddenProviders, ...emptyProviders]) {
    if (!addCandidates.some(item => item.id === row.id)) addCandidates.push(row)
  }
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
      let value
      try {
        const listed = await api('/channels', { timeout: 15_000 })
        value = { statuses: listed?.statuses ?? {} }
      } catch {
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
    void loadStatus(); void loadDoubao(); void loadQwen(); void loadMeooWeb(); void loadDeveco(); void loadCapy(); void loadDeepSeekWeb()
    try { window.dispatchEvent(new CustomEvent('ofm:channels')) } catch { /* no window */ }
  }, [loadStatus, loadDoubao, loadQwen, loadMeooWeb, loadDeveco, loadCapy, loadDeepSeekWeb])
  const onError = useCallback((channel, err) => {
    showToast({ title: t('chan.error').replace('{reason}', String(err?.message ?? err)).slice(0, 120), body: channel.name, tone: 'warn' })
  }, [t])
  const connected = statuses === undefined ? 0 : filledProviders.length
  const failed = !ready && pack.state === 'failed'
  const acceptRisk = useCallback(() => {
    setRiskAccepted(true)
    void post('/settings', { riskAccepted: true }).catch(() => {})
  }, [])
  if (riskAccepted === false) {
    return h('div', { className: 'ofm_page' }, h(RiskNotice, { onAccept: acceptRisk }))
  }
  const renderCard = (channel, status, channelRpc, extra = {}) => h(ChannelCard, {
    key: extra.key ?? channel.id, channel, status, rpc: channelRpc, t, onError, onChanged, onRemove, ...extra,
  })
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
    ready ? h('div', { className: 'ofm_chanwrap' }, [
      hidden.includes('mimo') ? null : h(MiMoCard, { key: 'mimo', t, onRemove }),
      hidden.includes('cli-lane') ? null : h(CliLaneCard, { key: 'cli-lane', spec: CLI_SPECS.codebuddy, t, onRemove }),
      hidden.includes('antigravity') ? null : h(CliLaneCard, { key: 'antigravity', spec: CLI_SPECS.antigravity, t, onRemove }),
      h(GatewayCard, { key: 'gateway', t, rpc: available ? rpc : null }),
      hidden.includes('doubao') ? null : renderCard(DOUBAO_CHANNEL, doubaoStatus, doubaoRpc),
      ...filledProviders.map(channel => renderCard(channel, statuses?.[channel.id], available ? rpc : null)),
      hidden.includes('qwenwork') ? null : renderCard(QWENWORK_CHANNEL, qwenStatus, qwenRpc),
      hidden.includes('meoo-web') ? null : renderCard(MEOOWEB_CHANNEL, meooWebStatus, meooWebRpc),
      hidden.includes('deveco') ? null : renderCard(DEVECO_CHANNEL, devecoStatus, devecoRpc),
      hidden.includes('capy') ? null : renderCard(CAPY_CHANNEL, capyStatus, capyRpc, {
        extraSection: h(CapyOutletPanel, { status: capyStatus, rpc: capyRpc, onChanged, t }),
      }),
      hidden.includes('deepseek-web') ? null : renderCard(DEEPSEEK_WEB_CHANNEL, deepseekWebStatus, deepseekWebRpc, {
        extraSection: h(DeepSeekWebTokenPanel, { rpc: deepseekWebRpc, onChanged, t }),
      }),
      pendingChannel === null ? null : renderCard(pendingChannel, statuses?.[pendingChannel.id], available ? rpc : null, {
        key: `pending-${pendingChannel.id}`, autoLogin: true, onAutoSettled: closePendingLogin,
      }),
    ]) : null,
    ready ? h('div', { className: 'ofm_addzone' },
      h('button', {
        type: 'button', className: 'ofm_btn ofm_addbtn',
        'aria-expanded': adding ? 'true' : 'false',
        disabled: addCandidates.length === 0,
        title: addCandidates.length === 0 ? t('chan.add.none') : t('chan.add.sub'),
        onClick: () => setAdding(value => !value),
      }, addCandidates.length === 0 ? t('chan.add.none') : `＋ ${t('chan.add.title')} (${addCandidates.length})`),
      adding && addCandidates.length > 0 ? h('div', { className: 'ofm_addlist' },
        addCandidates.map(channel => {
          const needsLogin = !hasAccount(channel) && CHANNEL_PROVIDERS.some(row => row.id === channel.id)
          return h('button', {
            key: channel.id, type: 'button',
            className: needsLogin ? 'ofm_addchip unlinked' : 'ofm_addchip',
            style: { '--chan-accent': channel.accent },
            title: needsLogin ? `${channel.name} · ${t('chan.add.unlinked')}` : channel.name,
            onClick: () => {
              if (!needsLogin || hidden.includes(channel.id)) {
                void saveHidden((hiddenChannels ?? []).filter(id => id !== channel.id))
              }
              if (needsLogin) { setPendingLogin(channel.id); setAdding(false) }
            },
          }, h('b', null, channel.name), h('span', null, needsLogin ? t('chan.add.unlinked') : channel.org))
        })) : null) : null,
    error !== '' && !failed ? h('p', { className: 'ofm_note' }, `${t('chan.error').replace('{reason}', error)}`) : null)
}

export { normalizeHiddenChannels, ChannelsPage }
