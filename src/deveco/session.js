// 进程内会话：拿着长期 jwtToken 换 30 分钟的 access token，到期前主动换新。
//
// 刷新要防两件事：多个请求同时发现过期时只打一次授权接口（否则会被风控），
// 以及上游 401 时不无限重试 —— 一次 401 换一次 token 重发，再不行就抛给调用方。

import { ACCESS_TOKEN_TTL_MS, REFRESH_COOLDOWN_MS } from './config.js'
import { identityOf } from './login.js'

const EARLY_REFRESH_MS = 60_000

export function createSession({ credential, login, logger } = {}) {
  let accountId = ''
  let jwtToken = ''
  let accessToken = ''
  let expiresAt = 0
  let refreshing = null
  let lastFailureAt = 0
  let knownRealName = null

  // 从落盘里取当前账号；换了账号或换了令牌，手里的 access token 就作废。
  function adopt() {
    const store = credential()
    const account = store.accounts.find(row => row.id === store.activeId) ?? null
    if (account === null || account.dead === true) {
      accountId = ''
      jwtToken = ''
      accessToken = ''
      expiresAt = 0
      knownRealName = null
      return null
    }
    if (account.id !== accountId || account.jwtToken !== jwtToken) {
      accountId = account.id
      jwtToken = account.jwtToken
      accessToken = ''
      expiresAt = 0
      knownRealName = null
    }
    return account
  }

  async function refreshOnce() {
    if (refreshing !== null) return refreshing
    if (Date.now() - lastFailureAt < REFRESH_COOLDOWN_MS) return null
    const account = adopt()
    if (account === null) return null
    const token = account.jwtToken
    refreshing = (async () => {
      const next = await login.refresh(token)
      // 刷新的这几秒里用户可能登出或换号：那就不认这组新 token。
      const current = adopt()
      if (current === null || current.jwtToken !== token) return null
      if (next === null || next.accessToken === '') {
        lastFailureAt = Date.now()
        return null
      }
      accessToken = next.accessToken
      expiresAt = next.expiresAt || (Date.now() + ACCESS_TOKEN_TTL_MS)
      knownRealName = next.realName === true
      lastFailureAt = 0
      return accessToken
    })().finally(() => { refreshing = null })
    return refreshing
  }

  /**
   * 拿到一个能用的 access token；拿不到就抛，错误文案是给用户看的。
   */
  async function token({ force = false } = {}) {
    const account = adopt()
    if (account === null) throw new Error('DevEco Code 还没登录：点卡片上的「登录」完成一次华为授权')
    if (!force && accessToken !== '' && Date.now() < expiresAt - EARLY_REFRESH_MS) return accessToken
    const next = await refreshOnce()
    if (next !== null) return next
    throw new Error('DevEco Code 的登录态续期失败：授权可能已经过期，重新登录一次这个账号')
  }

  function expire() {
    accessToken = ''
    expiresAt = 0
  }

  // 给界面看的那份账号信息。实名状态：落盘里记过「已实名」就算数；
  // 只要没有「已实名」的结论，就不拿它当拦截理由。
  function current() {
    const account = adopt()
    if (account === null) return null
    const identity = identityOf(account.jwtToken)
    // 实名结论：刷新回来过就信刷新；否则信落盘里登录时记下的；都没有就是「不知道」。
    let verdict = knownRealName
    if (verdict === null && account.realNameKnown === true) verdict = account.realName === true
    return {
      id: account.id,
      name: account.name !== ''
        ? account.name
        : (identity?.userName !== undefined && identity.userName !== '' ? identity.userName : 'DevEco'),
      userId: account.userId !== '' ? account.userId : (identity?.userId ?? ''),
      countryCode: account.countryCode,
      realName: verdict === true,
      realNameKnown: verdict !== null,
      dead: account.dead === true,
      savedAt: account.savedAt,
    }
  }

  return { adopt, token, refresh: refreshOnce, expire, current }
}
