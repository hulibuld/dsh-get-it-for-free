import { h, useState } from '../react.js'
import { Pill } from '../dom.js'

export function CapyOutletPanel({ status, rpc, onChanged, t }) {
  const proxy = status?.proxy ?? { mode: 'none', qualified: false }
  const [showCookie, setShowCookie] = useState(false)
  const [cookieInput, setCookieInput] = useState('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')

  const run = async (label, fn) => {
    setBusy(label)
    setNote('')
    try {
      const res = await fn()
      setNote(res?.test?.reason || res?.proxy?.reason || res?.reason || (res?.qualified === false ? t('chan.capy.outlet.unqualified') : t('chan.capy.outlet.ok')))
      onChanged?.()
    } catch (error) {
      setNote(String(error?.message ?? error))
    } finally {
      setBusy('')
    }
  }

  const qualified = proxy.qualified === true
  const country = proxy.country || ''
  const sourceLabel = proxy.label || ''
  const statusHint = note || (!qualified && proxy.reason ? proxy.reason : '')

  return h('div', { className: 'ofm_chanfold' },
    h('div', { className: 'ofm_row', style: { justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
      h('div', { className: 'ofm_row', style: { gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
        h(Pill, { tone: qualified ? 'ok' : 'warn' },
          qualified
            ? `${t('chan.capy.outlet.ready')} · ${country || 'US'}`
            : (country ? `${t('chan.capy.outlet.needed')} · ${country}` : t('chan.capy.outlet.needed'))),
        sourceLabel ? h('span', { className: 'ofm_note' }, sourceLabel) : null),
      h('div', { className: 'ofm_row', style: { gap: 6 } },
        h('button', {
          type: 'button',
          className: 'ofm_btn ghost',
          disabled: busy !== '' || !rpc,
          onClick: () => void run('test', () => rpc('proxy.test')),
        }, busy === 'test' ? '…' : t('chan.capy.outlet.retest')),
        h('button', {
          type: 'button',
          className: 'ofm_btn ghost',
          onClick: () => setShowCookie(v => !v),
        }, showCookie ? t('chan.capy.outlet.collapse') : t('chan.capy.cookie.toggle')))),
    statusHint ? h('p', { className: 'ofm_note', role: 'status', style: { marginTop: 6 } }, statusHint) : null,
    showCookie ? h('div', { className: 'ofm_row', style: { gap: 6, marginTop: 8 } },
      h('input', {
        className: 'ofm_input',
        type: 'password',
        value: cookieInput,
        placeholder: t('chan.capy.cookie.placeholder'),
        onChange: e => setCookieInput(e.target.value),
      }),
      h('button', {
        type: 'button',
        className: 'ofm_btn ghost',
        disabled: busy !== '' || !rpc || cookieInput.trim() === '',
        onClick: () => void run('cookie', async () => {
          const res = await rpc('login.cookie', { cookie: cookieInput.trim() })
          setCookieInput('')
          return res
        }),
      }, busy === 'cookie' ? '…' : t('chan.capy.cookie.submit'))) : null)
}
