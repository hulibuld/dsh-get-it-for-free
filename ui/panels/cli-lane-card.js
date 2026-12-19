import { h, useState, useEffect, useCallback } from '../react.js'
import { api, post } from '../rpc.js'
import { showToast, Switch } from '../dom.js'

// 两家 CLI 通道共用这一张卡片：它只负责「探测 / 自检 / 开关」，厂商差异在 spec 里。
const CLI_SPECS = {
  codebuddy: {
    id: 'cli-lane',
    title: 'CodeBuddy CLI',
    org: '腾讯 · 官方客户端通道',
    status: '/cli-lane/status',
    selfTest: '/cli-lane/self-test',
    flag: 'cliLaneEnabled',
    accountNote: names => names.length === 0
      ? '现在用本机 codebuddy 登录的那个账号。'
      : `正在用 ${names.length} 个腾讯账号：${names.join('、')}。每个账号各自一份额度，请求会在它们之间轮着走；模型选择器里只列模型本身，不显示账号。`,
    missing: '想在 DSH 里用官方客户端通道，先在终端里装好并登录 codebuddy（npm 包 @tencent-ai/codebuddy-code）。装好后这条通道会自己出现在模型选择器里，和现有渠道并存。',
  },
  antigravity: {
    id: 'antigravity',
    title: 'Antigravity CLI',
    org: 'Google · 官方客户端通道',
    status: '/antigravity/status',
    selfTest: '/antigravity/self-test',
    flag: 'antigravityEnabled',
    accountNote: () => '用的是 agy 自己缓存的 Google 登录态；换账号在终端里重新跑一次 agy 登录即可。',
    missing: '想在 DSH 里用反重力，先在终端里装好并登录 agy（官方安装脚本见 antigravity.google/cli）。装好后这条通道会自己出现在模型选择器里。',
  },
}
function CliLaneCard(props) {
  const { t, onRemove, spec } = props
  const [state, setState] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const [check, setCheck] = useState(undefined)
  const load = useCallback(async force => {
    try { setState(await api(`${spec.status}${force ? '?refresh=1' : ''}`, { timeout: 25_000 })) }
    catch (error) { setState({ installed: false, error: String(error?.message ?? error) }) }
  }, [spec])
  const runCheck = useCallback(async () => {
    setCheck({ running: true })
    try {
      const reply = await api(spec.selfTest, { timeout: 120_000 })
      setCheck({
        running: false,
        ok: reply?.ok === true,
        code: String(reply?.code ?? ''),
        message: String(reply?.message ?? ''),
        durationMs: Number(reply?.durationMs ?? 0),
      })
    } catch (error) {
      const message = String(error?.message ?? error)
      const stale = message.toLowerCase().includes('not found') || message.toLowerCase().includes('404')
      setCheck({
        running: false,
        ok: false,
        code: 'REQUEST_FAILED',
        stale,
        message: stale
          ? '后端跑的还是旧版插件（自检接口不存在）。要完全退出 DeepSeek 再打开，只刷新这个页面不够。'
          : message,
        durationMs: 0,
      })
    }
  }, [spec])
  useEffect(() => { void load(false) }, [load])
  const installed = state?.installed === true
  const models = Array.isArray(state?.models) ? state.models.length : 0
  const version = typeof state?.version === 'string' ? state.version : ''
  const accounts = Array.isArray(state?.accounts) ? state.accounts : []
  const nicknames = accounts.map(row => row?.nickname).filter(name => typeof name === 'string' && name !== '')
  const toggleEnabled = useCallback(async () => {
    const wanted = state?.enabled === false
    setBusy(true)
    try {
      await post('/settings', { [spec.flag]: wanted })
      await load(true)
      showToast({ title: wanted ? '已打开通道' : '已关闭通道' })
    } catch (error) {
      showToast({ title: String(error?.message ?? error).slice(0, 160), tone: 'warn' })
    } finally {
      setBusy(false)
    }
  }, [load, spec, state])
  return h('div', {
    className: `ofm_chan ofm_glass${installed ? '' : ' off'}`,
    'data-state': installed ? 'on' : 'off',
  },
    h('div', { className: 'ofm_chanhead' },
      h('span', { className: 'ofm_chanid' },
        h('b', null, spec.title),
        h('span', null, spec.org)),
      h('span', { className: 'ofm_chanstate' },
        h('span', { className: `ofm_dot ${installed ? 'ok' : ''}` }),
        state === undefined ? '…' : installed ? '已找到 CLI' : '未安装'),
      typeof onRemove === 'function'
        ? h('button', {
          type: 'button',
          className: 'ofm_chanclose',
          title: t('chan.hide'),
          'aria-label': t('chan.hide'),
          onClick: () => onRemove({ id: spec.id, name: spec.title }),
        }, '×')
        : null),
    h('div', { className: 'ofm_chanmeta' },
      h(Switch, {
        checked: state?.enabled !== false,
        label: '在选择器里投放',
        disabled: busy,
        onChange: () => { void toggleEnabled() },
      }),
      h('span', null, state === undefined
        ? ''
        : state.enabled === false
          ? '已关闭：模型选择器里看不到这一组'
          : '开着：CLI 在，就投放')),
    h('div', { className: 'ofm_chanmeta' },
      h('span', null, `版本 `, h('b', null, state === undefined ? '…' : version === '' ? '—' : version)),
      h('span', null, `账号 `, h('b', null, state === undefined ? '…' : String(nicknames.length === 0 ? 1 : nicknames.length))),
      h('span', null, `${t('chan.meta.models')} `, h('b', null, state === undefined ? '…' : String(models)))),
    typeof state?.error === 'string' && state.error !== ''
      ? h('p', { className: 'ofm_note' }, `检测失败：${state.error}（刚升级完插件的话，需要重启 DSH 让后端接口生效）`)
      : installed
        ? h('p', { className: 'ofm_note' }, spec.accountNote(nicknames))
        : state === undefined ? null : h('p', { className: 'ofm_note' }, spec.missing),
    check !== undefined && check.running !== true
      ? h('p', { className: 'ofm_note' },
        check.ok
          ? `自检通过：${Math.round(check.durationMs / 1000)} 秒拿到回复「${check.message}」。`
          : check.stale === true
            ? `${check.message}`
            : `自检失败（${check.code === '' ? '未知原因' : check.code}）：${check.message}。原始输出写在 ~/.dsh/get-it-for-free/cli-failure.log。`)
      : check?.running === true
        ? h('p', { className: 'ofm_note' }, '自检中：正在跑一次最小的 CLI 请求，最多 90 秒…')
        : null,
    h('div', { className: 'ofm_chanacts' },
      h('button', {
        type: 'button', className: 'ofm_btn', disabled: busy,
        'aria-busy': busy ? 'true' : undefined,
        onClick: () => { setBusy(true); void load(true).finally(() => setBusy(false)) },
      }, busy ? '…' : '重新检测'),
      h('button', {
        type: 'button', className: 'ofm_btn', disabled: check?.running === true || !installed,
        onClick: () => { void runCheck() },
      }, check?.running === true ? '自检中…' : '自检一次')))
}

export { CLI_SPECS, CliLaneCard }
