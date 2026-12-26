import { h, useState } from '../react.js'
import { api, useAsync } from '../rpc.js'
import { Button } from '../dom.js'
import { ChannelsPage } from './channels-page.js'
import { SearchChannelsPage } from './search-channels-page.js'

function readInitialTab() {
  try {
    const saved = window.localStorage?.getItem('ofm.activeTab')
    return saved === 'search' ? 'search' : 'models'
  } catch {
    return 'models'
  }
}

export function SettingsPage(props) {
  const tagged = props.locale === undefined ? props.t : Object.assign(x => props.t(x), { locale: props.locale })
  const t = tagged
  const summary = useAsync(() => api('/summary'), [])
  if (summary.status === 'loading' && summary.data === undefined) {
    return h('div', { className: 'ofm_root' }, h('p', { className: 'ofm_note' }, t('loading')))
  }
  if (summary.status === 'error') {
    return h('div', { className: 'ofm_root' },
      h('div', { className: 'ofm_callout ofm_error' },
        h('div', null, h('b', null, t('loadFailed')), h('div', null, summary.error))),
      h('div', null, h(Button, { onClick: () => summary.reload() }, t('retry'))))
  }
  return h(Shell, { t: tagged, summary, ctx: props.ctx })
}

export function Shell(props) {
  const { t, summary, ctx } = props
  const [tab, setTab] = useState(readInitialTab)
  const selectTab = next => {
    setTab(next)
    try { window.localStorage?.setItem('ofm.activeTab', next) } catch { /* ignore */ }
  }
  return h('div', { className: 'ofm_root ofm_shell' },
    h('div', { className: 'ofm_aurora', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    h('nav', {
      className: 'ofm_glass ofm_row',
      role: 'tablist',
      'aria-label': t('nav.label'),
      style: { padding: '8px 12px', borderRadius: 12, marginBottom: 12, gap: 8 },
    },
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': tab === 'models' ? 'true' : 'false',
        className: `ofm_btn ${tab === 'models' ? 'primary' : 'ghost'}`,
        onClick: () => selectTab('models'),
      }, t('nav.models')),
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': tab === 'search' ? 'true' : 'false',
        className: `ofm_btn ${tab === 'search' ? 'primary' : 'ghost'}`,
        onClick: () => selectTab('search'),
      }, t('nav.search'))),
    tab === 'search'
      ? h(SearchChannelsPage, { t, ctx })
      : h(ChannelsPage, { t, ctx, summary }))
}

export function localeTag(ctx) {
  try {
    const snapshot = typeof ctx.locale?.getLocale === 'function' ? ctx.locale.getLocale() : ctx.locale?.getSnapshot?.()
    const value = snapshot?.active ?? ctx.locale?.locale
    return typeof value === 'string' ? value : document.documentElement.lang || 'en'
  } catch { return 'en' }
}
