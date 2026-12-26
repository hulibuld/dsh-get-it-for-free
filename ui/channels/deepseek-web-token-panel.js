import { h, useState } from '../react.js'

export function DeepSeekWebTokenPanel({ rpc, onChanged, t }) {
  const [open, setOpen] = useState(false)
  const [token, setToken] = useState('')
  const [cookie, setCookie] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const submit = async () => {
    if (!rpc || (!token.trim() && !cookie.trim())) return
    setBusy(true)
    setNote('')
    try {
      await rpc('login.token', { token: token.trim(), cookie: cookie.trim() })
      setToken('')
      setCookie('')
      setNote(t('chan.deepseekweb.manual.ok'))
      onChanged?.()
    } catch (error) {
      setNote(String(error?.message ?? error))
    } finally {
      setBusy(false)
    }
  }

  return h('div', { className: 'ofm_chanfold' },
    h('div', { className: 'ofm_row', style: { justifyContent: 'space-between', alignItems: 'center' } },
      h('span', { className: 'ofm_note' }, t('chan.deepseekweb.manual.hint')),
      h('button', {
        type: 'button',
        className: 'ofm_btn ghost',
        onClick: () => setOpen(v => !v),
      }, open ? t('chan.capy.outlet.collapse') : t('chan.deepseekweb.manual.toggle'))),
    open ? h('div', { style: { display: 'grid', gap: 6, marginTop: 8 } },
      h('input', {
        className: 'ofm_input',
        type: 'password',
        value: token,
        placeholder: t('chan.deepseekweb.manual.tokenPlaceholder'),
        onChange: e => setToken(e.target.value),
      }),
      h('input', {
        className: 'ofm_input',
        type: 'password',
        value: cookie,
        placeholder: t('chan.deepseekweb.manual.cookiePlaceholder'),
        onChange: e => setCookie(e.target.value),
      }),
      h('div', { className: 'ofm_row', style: { gap: 6 } },
        h('button', {
          type: 'button',
          className: 'ofm_btn ghost',
          disabled: busy || !rpc || (!token.trim() && !cookie.trim()),
          onClick: () => void submit(),
        }, busy ? '…' : t('chan.deepseekweb.manual.submit'))),
      note ? h('p', { className: 'ofm_note', role: 'status' }, note) : null) : null)
}
