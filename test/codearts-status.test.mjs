import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeCodeArtsRefresh } from '../src/routes/channels.js'
import { decodeAuthExpiry } from '../src/codearts-refresh.js'

const tokenExpiringAt = ms => 'x.' + Buffer.from(JSON.stringify({ exp: Math.floor(ms / 1000) })).toString('base64url') + '.y'

test('重新登录后忽略上一轮续期快照里的 needsRelogin 与旧到期日', () => {
  const row = { id: 'codearts-1', dead: false, needsRelogin: false, expiresAt: 2000 }
  const stale = { accounts: [{ id: 'codearts-1', needsRelogin: true, needsReloginAt: 123, authDaysLeft: 0, authExpiresAt: '2026-01-01T00:00:00.000Z', expiresAt: '1970-01-01T00:00:01.000Z' }] }
  assert.deepEqual(mergeCodeArtsRefresh([row], stale), [row])
})

test('与账号池访问令牌到期时间一致的快照仍叠加授权有效期与需重登标记', () => {
  const row = { id: 'codearts-2', expiresAt: 2000 }
  const last = { accounts: [{ id: 'codearts-2', expiresAt: new Date(2000).toISOString(), authDaysLeft: 5, authExpiresAt: '2026-12-25T00:00:00.000Z', needsRelogin: true, needsReloginAt: 456 }] }
  assert.deepEqual(mergeCodeArtsRefresh([row], last)[0], { ...row, authDaysLeft: 5, authExpiresAt: '2026-12-25T00:00:00.000Z', needsRelogin: true, needsReloginAt: 456 })
})

test('续期成功后用 newExpiresAt 对齐账号池新到期时间', () => {
  const row = { id: 'codearts-3', expiresAt: 3000, needsRelogin: false }
  const last = { accounts: [{ id: 'codearts-3', expiresAt: new Date(2000).toISOString(), newExpiresAt: new Date(3000).toISOString(), authDaysLeft: 7, authExpiresAt: '2026-12-27T00:00:00.000Z' }] }
  assert.deepEqual(mergeCodeArtsRefresh([row], last)[0], { ...row, authDaysLeft: 7, authExpiresAt: '2026-12-27T00:00:00.000Z' })
})

test('剩余不足 24 小时显示 1 天，过期后才显示 0 天', () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z')
  assert.equal(decodeAuthExpiry(tokenExpiringAt(now + 19 * 3600_000), now)?.authDaysLeft, 1)
  assert.equal(decodeAuthExpiry(tokenExpiringAt(now - 3600_000), now)?.authDaysLeft, 0)
})
