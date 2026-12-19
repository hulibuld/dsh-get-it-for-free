import { h } from '../react.js'
import { api, useAsync } from '../rpc.js'
import { Button } from '../dom.js'
import { ChannelsPage } from './channels-page.js'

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
  return h('div', { className: 'ofm_root ofm_shell' },
    h('div', { className: 'ofm_aurora', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    h(ChannelsPage, { t, ctx, summary }))
}

export function localeTag(ctx) {
  try {
    const snapshot = typeof ctx.locale?.getLocale === 'function' ? ctx.locale.getLocale() : ctx.locale?.getSnapshot?.()
    const value = snapshot?.active ?? ctx.locale?.locale
    return typeof value === 'string' ? value : document.documentElement.lang || 'en'
  } catch { return 'en' }
}
