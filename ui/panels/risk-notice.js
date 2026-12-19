import { h, useState } from '../react.js'
import { post } from '../rpc.js'

const RISK_LINES = [
  '官方从不支持代理链接行为，随时可判定违规并永久封禁相关账号。软件内部余额、会员权益全部清空，不会保留。',
  '同时也可能会对相关使用者进行进一步的追究（本插件完全开源，作者不负任何责任）。',
  '若在使用本插件过程中相关损失实有发生，损失应由使用者全权承担。',
]
function RiskNotice(props) {
  const { onAccept } = props
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    if (busy) return
    setBusy(true)
    try {
      await post('/uninstall', {})
    } catch (error) {
      setBusy(false)
      void error
      return
    }
  }
  return h('div', { className: 'ofm_scrim' },
    h('div', { className: 'ofm_risk', role: 'dialog', 'aria-modal': 'true', 'aria-label': '使用前必读' },
      h('h2', { className: 'ofm_risk_title' }, '贪生怕死勿入斯门'),
      h('div', { className: 'ofm_risk_body' },
        RISK_LINES.map((line, i) => h('p', { key: i }, line))),
      h('div', { className: 'ofm_risk_foot' },
        h('button', {
          type: 'button', className: 'ofm_risk_delete', disabled: busy,
          onClick: remove,
        }, busy ? '正在删除…' : '删除该插件并退出'),
        h('button', {
          type: 'button', className: 'ofm_risk_ignore',
          onClick: onAccept,
        }, '无视风险继续使用。'))))
}

export { RISK_LINES, RiskNotice }
