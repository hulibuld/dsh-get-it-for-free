import { h, useState, useEffect, useCallback } from '../react.js'
import { showToast, Switch, Pill, Button } from '../dom.js'

// 本机 API 网关（OpenAI 兼容）卡片
function GatewayCard(props) {
  const { t } = props
  const rpc = typeof props.rpc === 'function' ? props.rpc : null
  const [state, setState] = useState(undefined)
  const [busy, setBusy] = useState('')
  const [shown, setShown] = useState(false)
  const [test, setTest] = useState(undefined)
  const load = useCallback(async () => {
    if (rpc === null) { setState({ error: t('chan.rpc.unavailable') }); return }
    try { setState(await rpc('gateway.getEnabled', {}, 20_000)) }
    catch (error) { setState({ error: String(error?.message ?? error) }) }
  }, [rpc, t])
  useEffect(() => { void load() }, [load])
  const act = useCallback(async (method, payload, timeout) => {
    if (rpc === null) return undefined
    setBusy(method)
    try {
      const value = await rpc(method, payload, timeout ?? 30_000)
      setState(current => ({ ...(current ?? {}), ...(value !== null && typeof value === 'object' ? value : {}) }))
      return value
    } catch (error) {
      showToast({ title: t('chan.error').replace('{reason}', String(error?.message ?? error).slice(0, 160)), tone: 'warn' })
      return undefined
    } finally { setBusy('') }
  }, [t])
  const copy = useCallback(async (text, label) => {
    try {
      await navigator.clipboard.writeText(String(text))
      showToast({ title: t('gw.copied'), body: label })
    } catch (error) {
      showToast({ title: String(error?.message ?? error).slice(0, 160), body: label, tone: 'warn' })
    }
  }, [t])
  const info = state ?? {}
  const failure = typeof info.error === 'string' ? info.error : ''
  const enabled = info.enabled === true
  const running = info.running === true
  const blocked = info.blockedByEnv === true
  const key = info.apiKey !== null && typeof info.apiKey === 'object' ? info.apiKey : null
  const keyValue = typeof key?.value === 'string' ? key.value : ''
  const keyFromEnv = key?.fromEnv === true
  const address = info.address !== null && typeof info.address === 'object' ? info.address : null
  const base = address !== null && typeof address.port === 'number' ? `http://${address.host}:${address.port}/v1` : ''
  const models = Array.isArray(info.models) ? info.models : []
  const tone = blocked ? 'warn' : running ? 'ok' : ''
  const stateText = blocked ? t('gw.envBlocked') : running ? t('gw.running') : t('gw.stopped')
  return h('div', { className: `ofm_chan ofm_glass${enabled ? '' : ' off'}`, 'data-state': enabled ? 'on' : 'off' },
    h('div', { className: 'ofm_chanhead' },
      h('span', { className: 'ofm_chanid' },
        h('b', null, t('gw.channelTitle')),
        h('span', null, t('gw.channelSub'))),
      h('span', { className: 'ofm_chanstate' },
        h('span', { className: `ofm_dot ${tone}` }),
        state === undefined ? '…' : stateText)),
    failure !== '' ? h('p', { className: 'ofm_note' }, failure) : null,
    h('div', { className: 'ofm_chanmeta' },
      h('span', null, `${t('gw.base')} `, h('b', null, base === '' ? '—' : base)),
      base === '' ? null : h('button', { type: 'button', className: 'ofm_btn', onClick: () => void copy(base, t('gw.base')) }, t('gw.copy')),
      base === '' || keyValue === '' ? null : h('button', {
        type: 'button',
        className: 'ofm_btn',
        onClick: () => void copy(`base_url: ${base}\napi_key: ${keyValue}`, t('gw.copyConfig')),
      }, t('gw.copyConfig')),
      h('span', null, `${t('gw.models')} `, h('b', null, state === undefined ? '…' : String(models.length))),
      keyValue === '' ? null : h('span', null, `${t('gw.key')} `,
        h('b', null, shown ? keyValue : '•'.repeat(Math.min(keyValue.length, 12))),
        h('button', { type: 'button', className: 'ofm_btn', onClick: () => setShown(value => !value) },
          shown ? t('gw.hide') : t('gw.show')),
        h('button', { type: 'button', className: 'ofm_btn', onClick: () => void copy(keyValue, t('gw.key')) }, t('gw.copy')))),
    keyValue === '' ? h('p', { className: 'ofm_note' }, t('gw.keyNoneHint')) : null,
    keyValue === '' ? null : h('p', { className: 'ofm_note' },
      keyFromEnv ? t('gw.keyNote') : `${t('gw.keyNote')} ${typeof key?.path === 'string' ? key.path : ''}`),
    h('div', { className: 'ofm_chanacts' },
      h(Switch, {
        checked: enabled,
        label: t('gw.switch'),
        disabled: busy === 'gateway.setEnabled' || blocked,
        onChange: () => { void act('gateway.setEnabled', { enabled: !enabled }) },
      }),
      h(Button, {
        disabled: busy !== '' || blocked,
        onClick: () => { setTest(undefined); void act('gateway.regenerateKey').then(value => { if (value !== undefined) showToast({ title: t('gw.regenerated') }) }) },
      }, busy === 'gateway.regenerateKey' ? '…' : (keyValue === '' ? '生成 API Key' : t('gw.regenerate'))),
      h(Button, {
        disabled: busy !== '' || !running,
        onClick: async () => {
          setTest(undefined)
          const first = typeof models[0]?.id === 'string' ? models[0].id : ''
          const value = await act('gateway.selfTest', first === '' ? {} : { model: first }, 180_000)
          if (value !== undefined) setTest(value)
        },
      }, busy === 'gateway.selfTest' ? t('gw.testing') : t('gw.test'))),
    test === undefined ? null : h('div', { className: 'ofm_chanmeta' },
      h(Pill, { tone: test?.reachable === true ? 'ok' : 'err' },
        test?.reachable === true
          ? t('gw.testModels').replace('{count}', String(test?.models ?? 0))
          : t('gw.testDead').replace('{reason}', String(test?.reason ?? '—'))),
      test?.reachable !== true ? null : h(Pill, { tone: test?.authEnforced === true ? 'ok' : 'err' },
        test?.authEnforced === true ? t('gw.testAuthOk') : t('gw.testAuthBad')),
      typeof test?.chat?.status === 'number' ? h(Pill, { tone: test.chat.status === 200 ? 'ok' : 'err' },
        `${t('gw.testChat')} HTTP ${test.chat.status}`) : null))
}

export { GatewayCard }
