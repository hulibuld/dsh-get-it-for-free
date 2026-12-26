import { post } from '../rpc.js'
import { countStatus, createStandardChannelRpc, normalizeModels } from './http-rpc-helpers.js'

export function parseCapyStatus(data) {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : []
  const models = normalizeModels(data)
  return countStatus(accounts, models, {
    signedIn: data?.signedIn === true,
    needsRelogin: data?.needsRelogin === true,
    loginPending: data?.loginPending === true,
    proxy: data?.proxy ?? { mode: 'none', qualified: false },
    error: typeof data?.error === 'string' ? data.error : '',
  })
}

export function createCapyRpc() {
  return createStandardChannelRpc('/capy', {
    name: 'capy-rest',
    defaultAccountId: 'capy-default',
    defaultAccountName: 'Capy',
    extraHandlers: {
      'login.cookie': payload => post('/capy/login/cookie', { cookie: String(payload?.cookie ?? '') }, 30_000),
      'proxy.test': () => post('/capy/proxy/test', {}, 30_000),
    },
  })
}
