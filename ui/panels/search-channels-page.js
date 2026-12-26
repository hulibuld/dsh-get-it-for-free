import { h, useCallback, useEffect, useRef, useState } from '../react.js'
import { api, post } from '../rpc.js'
import { Pill, Switch } from '../dom.js'

function isValidHttpUrl(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return true
  try {
    const parsed = new URL(s)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function SearchChannelsPage({ t }) {
  const aliveRef = useRef(true)
  const [status, setStatus] = useState(null)
  const [searxngUrl, setSearxngUrl] = useState('')
  const [busy, setBusy] = useState('')
  const [testNotes, setTestNotes] = useState({})
  const [error, setError] = useState('')

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  const load = useCallback(async () => {
    try {
      const data = await api('/search/status')
      if (!aliveRef.current) return
      setStatus(data)
      setSearxngUrl(String(data?.searxngUrl ?? ''))
      setError('')
    } catch (err) {
      if (!aliveRef.current) return
      setError(String(err?.message ?? err))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const savePatch = async patch => {
    setBusy('save')
    setError('')
    try {
      const res = await post('/search/config', patch, 20_000)
      if (!aliveRef.current) return
      if (res?.status) setStatus(res.status)
      else await load()
    } catch (err) {
      if (!aliveRef.current) return
      setError(String(err?.message ?? err))
    } finally {
      if (aliveRef.current) setBusy('')
    }
  }

  const toggleEngine = engineId => {
    const engines = Array.isArray(status?.engines) ? status.engines : []
    const disabled = new Set(engines.filter(e => !e.enabled).map(e => e.id))
    if (disabled.has(engineId)) disabled.delete(engineId)
    else disabled.add(engineId)
    void savePatch({ disabledEngines: [...disabled] })
  }

  const moveEngine = (orderedIds, idx, delta) => {
    const target = idx + delta
    if (target < 0 || target >= orderedIds.length) return
    const next = [...orderedIds]
    const [moved] = next.splice(idx, 1)
    next.splice(target, 0, moved)
    void savePatch({ order: next })
  }

  const saveSearxng = () => {
    if (!isValidHttpUrl(searxngUrl)) {
      setError(t('search.searxng.invalidUrl'))
      return
    }
    void savePatch({ searxngUrl: searxngUrl.trim() })
  }

  const testEngine = async engineId => {
    setBusy(`test:${engineId}`)
    try {
      const res = await post('/search/test', { engine: engineId, query: 'DeepSeek' }, 25_000)
      if (!aliveRef.current) return
      setTestNotes(prev => ({
        ...prev,
        [engineId]: res?.ok ? `${res.count} 条结果 · ${res.elapsedMs}ms` : t('search.test.empty'),
      }))
    } catch (err) {
      if (!aliveRef.current) return
      setTestNotes(prev => ({ ...prev, [engineId]: String(err?.message ?? err) }))
    } finally {
      if (aliveRef.current) setBusy('')
    }
  }

  const rawEngines = Array.isArray(status?.engines) ? status.engines : []
  const byId = new Map(rawEngines.map(e => [e.id, e]))
  const orderList = Array.isArray(status?.order) && status.order.length > 0
    ? [...status.order.filter(id => byId.has(id)), ...rawEngines.map(e => e.id).filter(id => !status.order.includes(id))]
    : rawEngines.map(e => e.id)
  const engines = orderList.map(id => byId.get(id)).filter(Boolean)

  return h('div', { className: 'ofm_page' },
    h('header', { className: 'ofm_hero ofm_glass' },
      h('div', { className: 'ofm_pagehead' },
        h('div', { className: 'ofm_pagetitle' },
          h('h2', null, t('search.title')),
          h('p', { className: 'ofm_pagesub' }, t('search.sub'))),
        h('div', { className: 'ofm_pills' },
          h(Pill, { strong: true, tone: status?.enabled ? 'ok' : '' },
            status?.enabled ? t('search.state.on') : t('search.state.off')),
          h(Pill, { tone: status?.hostSupported ? 'ok' : 'warn' },
            status?.hostSupported ? t('search.host.ok') : t('search.host.missing')))),
      status ? h('div', { className: 'ofm_row' },
        h(Switch, {
          checked: status.enabled === true,
          label: t('search.master.toggle'),
          onChange: () => void savePatch({ enabled: status.enabled !== true }),
        })) : null),
    error ? h('div', { className: 'ofm_callout ofm_error' }, error) : null,
    h('div', { className: 'ofm_chanwrap' },
      engines.map((eng, idx) => h('article', {
        key: eng.id,
        className: `ofm_chan ofm_glass${eng.enabled ? '' : ' off'}`,
      },
        h('div', { className: 'ofm_chanhead' },
          h('span', { className: 'ofm_chanid' },
            h('b', null, `${idx + 1}. ${eng.name}`),
            h('span', null, eng.auth === 'account' ? t('search.auth.account') : t('search.auth.none'))),
          h('span', { className: 'ofm_chanstate' },
            h('span', { className: `ofm_dot ${eng.enabled && eng.configured && !eng.cooling ? 'ok' : eng.cooling ? 'err' : ''}` }),
            eng.cooling ? t('search.engine.cooling') : eng.enabled ? t('search.engine.on') : t('search.engine.off'))),
        eng.id === 'searxng' ? h('div', { className: 'ofm_row', style: { gap: 6, marginTop: 8 } },
          h('input', {
            className: 'ofm_input',
            type: 'text',
            value: searxngUrl,
            placeholder: t('search.searxng.placeholder'),
            onChange: e => setSearxngUrl(e.target.value),
          }),
          h('button', {
            type: 'button',
            className: 'ofm_btn ghost',
            disabled: busy !== '',
            onClick: saveSearxng,
          }, t('search.searxng.save'))) : null,
        h('div', { className: 'ofm_chanacts', style: { marginTop: 8, flexWrap: 'wrap', gap: 6 } },
          h(Switch, {
            checked: eng.enabled === true,
            label: t('search.engine.enable'),
            onChange: () => toggleEngine(eng.id),
          }),
          h('button', {
            type: 'button',
            className: 'ofm_btn ghost',
            disabled: busy !== '' || idx === 0,
            onClick: () => moveEngine(orderList, idx, -1),
          }, t('search.moveUp')),
          h('button', {
            type: 'button',
            className: 'ofm_btn ghost',
            disabled: busy !== '' || idx === engines.length - 1,
            onClick: () => moveEngine(orderList, idx, 1),
          }, t('search.moveDown')),
          h('button', {
            type: 'button',
            className: 'ofm_btn ghost',
            disabled: busy !== '' || !eng.configured,
            onClick: () => void testEngine(eng.id),
          }, busy === `test:${eng.id}` ? '…' : t('search.engine.test'))),
        testNotes[eng.id] ? h('p', { className: 'ofm_note' }, testNotes[eng.id]) : null,
        eng.lastError ? h('p', { className: 'ofm_note' }, eng.lastError) : null))))
}
