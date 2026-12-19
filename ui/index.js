import { h } from './react.js'
import { API, NS, inject, ensureToken, resetApiToken } from './state.js'
import { api, post } from './rpc.js'
import { DICT } from './i18n.js'
import { injectStyles } from './styles.js'
import { showToast, showUrgentModal, osNotify } from './dom.js'
import { DailyLoginRow } from './channels/meoo-web-rpc.js'
import { SettingsPage, localeTag } from './panels/settings-page.js'
import { installProviderLayout } from './panels/picker-layout.js'

export function apply(ctx) {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'get-it-for-free: dictionaries')
  ctx.effect(() => injectStyles(), 'get-it-for-free: styles')
  installProviderLayout(ctx)
  ctx.effect(() => {
    if (typeof EventSource !== 'function') return
    let disposed = false
    let source
    let retryTimer
    // 重连轮次必须活在 open() 之外：open() 每次重连都会重入
    let retries = 0
    const open = async () => {
      if (disposed) return
      if (source !== undefined) { try { source.close() } catch { /* 已关闭 */ } }
      resetApiToken()
      const token = await ensureToken()
      if (disposed) return
      const query = token === '' ? '' : `?token=${encodeURIComponent(token)}`
      source = new EventSource(`${API}/events${query}`)
      // 连续失败达到上限先关闭让出连接，按退避（30s 翻倍、封顶 5 分钟）重连
      let errCount = 0
      source.onopen = () => { errCount = 0; retries = 0 }
      source.onerror = () => {
        errCount += 1
        if (errCount < 5) return
        try { source.close() } catch { /* 已关闭 */ }
        if (disposed || retryTimer !== undefined) return
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          open()
        }, Math.min(30_000 * 2 ** retries, 300_000))
        retries += 1
      }
      source.addEventListener('announcements', event => {
        errCount = 0
        let data
        try { data = JSON.parse(event.data) } catch { return }
        for (const item of data.items ?? []) {
          osNotify(t('toast.annTitle'), item.title)
          if (item.level === 'urgent') {
            showUrgentModal({
              title: `${t('news.urgentTitle')} · ${item.title}`,
              html: item.html ?? '',
              confirmLabel: t('news.gotIt'),
              onClose: () => { void post('/announcements/ack', { id: item.id }).catch(() => {}) },
            })
          } else {
            showToast({ title: t('toast.annTitle'), body: item.title, tone: item.level === 'warn' ? 'warn' : undefined })
          }
        }
        window.dispatchEvent(new CustomEvent('ofm:announcements', { detail: data }))
      })
      source.addEventListener('hello', event => {
        let data
        try { data = JSON.parse(event.data) } catch { data = {} }
        window.dispatchEvent(new CustomEvent('ofm:hello', { detail: data }))
      })
    }
    open()
    return () => {
      disposed = true
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      try { source?.close() } catch { /* already closed */ }
    }
  }, 'get-it-for-free: push subscription')
  ctx.effect(() => {
    void (async () => {
      try {
        const meta = await api('/meta')
        const at = Number(meta?.reloadedAt ?? 0)
        if (at <= 0) return
        let seen = ''
        try { seen = window.localStorage?.getItem('ofm.reloadedAt') ?? '' } catch { /* storage unavailable */ }
        if (String(at) === seen) return
        try { window.localStorage?.setItem('ofm.reloadedAt', String(at)) } catch { /* ignore */ }
        showToast({
          title: meta.version !== '' ? `Get It For Free ${meta.version}` : 'Get It For Free',
          body: t('reload.done').replace('{n}', String(meta.reloadCount ?? 0)),
          actions: [{ label: t('reload.refresh'), onClick: () => { try { window.location.reload() } catch { /* top-level navigation refused */ } } }],
          holdMs: 12000,
        })
      } catch { /* backend absent */ }
    })()
    return () => {}
  }, 'get-it-for-free: reload notice')
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'get-it-for-free',
    order: 35,
    label: () => 'Get It For Free',
    locale: NS,
  }, props => h(SettingsPage, { ...props, locale: localeTag(ctx), ctx })))
}

export { inject }
export const name = 'get-it-for-free'
export const __test = { DailyLoginRow }
