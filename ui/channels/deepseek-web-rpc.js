import { post } from '../rpc.js'
import { countStatus, createStandardChannelRpc, normalizeModels } from './http-rpc-helpers.js'

export function parseDeepSeekWebStatus(data) {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : []
  const models = normalizeModels(data)
  return countStatus(accounts, models, {
    signedIn: data?.signedIn === true,
    needsRelogin: data?.needsRelogin === true,
    loginPending: data?.loginPending === true,
    error: typeof data?.error === 'string' ? data.error : '',
  })
}

export function createDeepSeekWebRpc() {
  return createStandardChannelRpc('/deepseek-web', {
    name: 'deepseek-web-rest',
    defaultAccountId: 'deepseek-web-default',
    defaultAccountName: 'DeepSeek 网页账号',
    extraHandlers: {
      'login.token': payload => post('/deepseek-web/login/token', payload ?? {}, 30_000),
    },
  })
}
