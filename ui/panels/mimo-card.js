import { h, useState, useEffect, useCallback } from '../react.js'
import { api } from '../rpc.js'

function MiMoCard(props) {
  const { t, onRemove } = props
  const [state, setState] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async force => {
    try { setState(await api(`/mimo/status${force ? '?refresh=1' : ''}`, { timeout: 25_000 })) }
    catch (error) { setState({ signedIn: false, reason: String(error?.message ?? error) }) }
  }, [])
  useEffect(() => { void load(false) }, [load])
  const signedIn = state?.signedIn === true
  const quota = state?.quota ?? null
  const percent = typeof quota?.percent === 'number' ? Math.round(quota.percent) : null
  const reset = typeof quota?.resetDate === 'string' && quota.resetDate !== ''
    ? quota.resetDate
    : typeof quota?.resetAt === 'number' && Number.isFinite(quota.resetAt) && quota.resetAt > 0
      ? new Date(quota.resetAt < 1e12 ? quota.resetAt * 1000 : quota.resetAt).toLocaleDateString()
      : ''
  const models = Array.isArray(state?.models) ? state.models.length : 0
  return h('div', {
    className: `ofm_chan ofm_glass${signedIn ? '' : ' off'}`,
    'data-state': signedIn ? 'on' : 'off',
  },
    h('div', { className: 'ofm_chanhead' },
      h('span', { className: 'ofm_chanid' },
        h('b', null, 'MiMo'),
        h('span', null, '小米 · 桌面端额度')),
      h('span', { className: 'ofm_chanstate' },
        h('span', { className: `ofm_dot ${signedIn ? 'ok' : ''}` }),
        state === undefined ? '…' : signedIn ? t('chan.state.on') : t('chan.state.off')),
      typeof onRemove === 'function'
        ? h('button', {
          type: 'button',
          className: 'ofm_chanclose',
          title: t('chan.hide'),
          'aria-label': t('chan.hide'),
          onClick: () => onRemove({ id: 'mimo', name: 'MiMo' }),
        }, '×')
        : null),
    h('div', { className: 'ofm_chanmeta' },
      h('span', null, '额度 ', h('b', null, state === undefined ? '…' : percent === null ? '—' : `${percent}%`)),
      reset === '' ? null : h('span', null, '重置 ', h('b', null, reset)),
      h('span', null, `${t('chan.meta.models')} `, h('b', null, state === undefined ? '…' : String(models)))),
    signedIn || state === undefined ? null : h('p', { className: 'ofm_note' }, String(state?.reason ?? '未在小米 MiMo 桌面端登录')),
    h('div', { className: 'ofm_chanacts' },
      h('button', {
        type: 'button', className: 'ofm_btn', disabled: busy,
        'aria-busy': busy ? 'true' : undefined,
        onClick: () => { setBusy(true); void load(true).finally(() => setBusy(false)) },
      }, busy ? '…' : '刷新额度')))
}

export { MiMoCard }
