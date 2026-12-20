#!/usr/bin/env node
// t78 · 离线回归：CodeArts 令牌续期互斥、外部轮换采纳、1806 终态判死。不发真实网络请求。
// 用法：node scripts/probes/t78_codearts_refresh_race.mjs
import { mkdtempSync, writeFileSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'

const modUrl = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../../src/codearts-refresh.js')
const { sweepCodeArts, refreshCredential, acquireCodeArtsLock, codeArtsLockPath, hasRefreshMaterial, needsRefresh, decodeAuthExpiry, LOCK_STALE_MS } = await import(modUrl)

let passed = 0, failed = 0
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`) }
const tmp = mkdtempSync(path.join(tmpdir(), 't78-codearts-'))
const home = path.join(tmp, 'home')
mkdirSync(path.join(home, 'channel-pack', 'locks'), { recursive: true })

const JWK = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
const mkCred = (rt, expOffsetMin = 20) => ({
  access_key_id: 'HSTA' + rt.slice(-4),
  secret_access_key: 'sk-' + rt,
  security_token: 'st-' + rt,
  expires_at: new Date(Date.now() + expOffsetMin * 60_000).toISOString(),
  refresh_token: rt,
  code_verifier: 'v-' + rt,
  dpop_private_key_jwk: JWK,
})
const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const stsOk = rt => jsonResponse(200, { credentials: { access_key_id: 'HSTA' + rt.slice(-4), secret_access_key: 'sk-' + rt, security_token: 'st-' + rt, expiration: new Date(Date.now() + 2 * 3600_000).toISOString() }, refresh_token: rt })
const sts1806 = () => jsonResponse(400, { error_code: 'STS5.1806', error_msg: "invalid refresh token: 'the refresh token has been used'" })

// ① 跨进程锁：同一 ref 同一时刻只能有一个持有者；过期/死 pid 可接管
{
  const lockPath = codeArtsLockPath('CODEARTS_ACCOUNT_TEST', home)
  check('锁文件位于 channel-pack/locks 下并按 ref 命名', lockPath.includes(path.join('channel-pack', 'locks')) && lockPath.endsWith('codearts-CODEARTS_ACCOUNT_TEST.lock'), lockPath)
  const release = await acquireCodeArtsLock(lockPath, { waitMs: 100 })
  check('第一次抢锁成功并创建锁文件', typeof release === 'function' && existsSync(lockPath))
  const second = await acquireCodeArtsLock(lockPath, { waitMs: 120 })
  check('第二次抢同一把锁等待后拿不到（返回 undefined）', second === undefined)
  await release()
  check('释放后锁文件被删除', !existsSync(lockPath))
  writeFileSync(lockPath, JSON.stringify({ pid: 999999991, at: Date.now(), nonce: 'x' }))
  const takeover = await acquireCodeArtsLock(lockPath, { waitMs: 500 })
  check('死 pid 留下的陈旧锁可被接管', typeof takeover === 'function')
  await takeover?.()
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() - LOCK_STALE_MS - 1, nonce: 'old' }))
  const stale = await acquireCodeArtsLock(lockPath, { waitMs: 500 })
  check('超过 STALE 未被重申的锁可被接管', typeof stale === 'function')
  await stale?.()
}

// ② 两个 sweep 并发：一次性 refresh_token 只允许换一次，另一个重读磁盘采纳新值，不报 1806、不判死
{
  const store = new Map([['CODEARTS_ACCOUNT_RACE', JSON.stringify(mkCred('rt-race-0', 5))]])
  let fetchCalls = 0
  const fetchImpl = async (_url, init) => {
    fetchCalls += 1
    const body = new URLSearchParams(init.body)
    const sent = body.get('refresh_token')
    await new Promise(r => setTimeout(r, 60))
    if (sent !== 'rt-race-0') return sts1806()
    return stsOk('rt-race-1')
  }
  const read = async ref => ({ value: store.get(ref) })
  const write = async (ref, value) => { store.set(ref, value) }
  const events = []
  const markDead = async row => events.push('dead:' + row.id)
  const log = () => {}
  const rows = [{ id: 'codearts-race', credentialRef: 'CODEARTS_ACCOUNT_RACE', enabled: true }]
  const [a, b] = await Promise.all([
    sweepCodeArts({ read, write, accounts: async () => rows, log, fetchImpl, lockHome: home, lockWaitMs: 2000, markDead }),
    sweepCodeArts({ read, write, accounts: async () => rows, log, fetchImpl, lockHome: home, lockWaitMs: 2000, markDead }),
  ])
  const after = JSON.parse(store.get('CODEARTS_ACCOUNT_RACE'))
  check('并发两个 sweep 只发一次 STS 续期请求', fetchCalls === 1, `calls=${fetchCalls}`)
  check('落盘凭据是轮换后的新 refresh_token', after.refresh_token === 'rt-race-1', after.refresh_token)
  check('没有任何一方把账号判死', events.length === 0, events.join(','))
  const actions = [a.accounts[0].action, b.accounts[0].action].sort().join('+')
  check('结果是 refreshed 与 refreshed-externally/fresh 组合', actions === 'fresh+refreshed' || actions === 'refreshed+refreshed-externally', actions)
}

// ③ 1806 + 磁盘已被别处写回新值 → 采纳新值，不判死
{
  const staleVal = JSON.stringify(mkCred('rt-ext-old', 5))
  const newVal = JSON.stringify(mkCred('rt-ext-new', 115))
  const store = new Map([['CODEARTS_ACCOUNT_EXT', staleVal]])
  let reads = 0
  const read = async ref => { reads += 1; if (reads >= 3) store.set(ref, newVal); return { value: store.get(ref) } }
  let writes = 0
  const dead = []
  const result = await sweepCodeArts({
    read, write: async (ref, value) => { writes += 1; store.set(ref, value) },
    accounts: async () => [{ id: 'codearts-ext', credentialRef: 'CODEARTS_ACCOUNT_EXT', enabled: true }],
    force: true, fetchImpl: async () => sts1806(), lockHome: home, usedRecheckMs: 20, markDead: async (_row, reason) => dead.push(reason),
  })
  check('1806 后重读发现新值：记 refreshed-externally', result.accounts[0].action === 'refreshed-externally', result.accounts[0].action)
  check('外部轮换时不回写旧凭据', writes === 0)
  check('外部轮换时不触发需重登', dead.length === 0)
  check('store 仍是外部写入的新凭据', store.get('CODEARTS_ACCOUNT_EXT') === newVal)
}

// ④ 1806 且磁盘不变 → 终态：needsRelogin、标记 dead、下轮不再打 STS
{
  const store = new Map([['CODEARTS_ACCOUNT_DEAD', JSON.stringify(mkCred('rt-dead', 5))]])
  let calls = 0, deadCalls = []
  const result = await sweepCodeArts({
    read: async ref => ({ value: store.get(ref) }), write: async (ref, v) => { store.set(ref, v) },
    accounts: async () => [{ id: 'codearts-dead', credentialRef: 'CODEARTS_ACCOUNT_DEAD', enabled: true }],
    force: true, fetchImpl: async () => { calls += 1; return sts1806() }, lockHome: home, usedRecheckMs: 20, markDead: async (row, reason) => deadCalls.push({ id: row.id, reason }),
  })
  check('1806 且磁盘无新值：action=failed', result.accounts[0].action === 'failed')
  check('标记 terminal 与 needsRelogin', result.accounts[0].terminal === true && result.accounts[0].needsRelogin === true)
  check('只发一次 STS 请求（不在 1806 上死循环）', calls === 1, `calls=${calls}`)
  check('调用 markDead 落盘需重登', deadCalls.length === 1 && deadCalls[0].id === 'codearts-dead')
  check('failed 计数为 1', result.failed === 1)
  // 下一轮：账号已被标记 dead；把状态放进 rows，模拟落盘后的再 sweep
  calls = 0; deadCalls = []
  const next = await sweepCodeArts({ read: async ref => ({ value: store.get(ref) }), write: async () => {}, accounts: async () => [{ id: 'codearts-dead', credentialRef: 'CODEARTS_ACCOUNT_DEAD', enabled: true, dead: true }], force: true, fetchImpl: async () => { calls += 1; return stsOk('nope') }, lockHome: home, usedRecheckMs: 20, markDead: async (r, why) => deadCalls.push(why) })
  check('已被标为需重登的账号直接跳过，不再打 STS', calls === 0 && next.accounts[0].action === 'needs-relogin' && next.skipped === 1)
}

// ⑤ 网络/5xx 不判死；禁用账号跳过；未到窗口的 fresh 账号不刷新
{
  const store = new Map([['CODEARTS_ACCOUNT_NET', JSON.stringify(mkCred('rt-net', 5))], ['CODEARTS_ACCOUNT_OK', JSON.stringify(mkCred('rt-ok', 115))]])
  const dead = []; let calls = 0
  const res = await sweepCodeArts({
    read: async ref => ({ value: store.get(ref) }), write: async () => {},
    accounts: async () => [
      { id: 'codearts-net', credentialRef: 'CODEARTS_ACCOUNT_NET', enabled: true },
      { id: 'codearts-ok', credentialRef: 'CODEARTS_ACCOUNT_OK', enabled: true },
      { id: 'codearts-off', credentialRef: 'CODEARTS_ACCOUNT_OFF', enabled: false, dead: false },
    ],
    fetchImpl: async () => { calls += 1; throw new Error('network: ETIMEDOUT') }, lockHome: home, markDead: async (_r, why) => dead.push(why),
  })
  const net = res.accounts.find(x => x.id === 'codearts-net')
  check('网络错误不标 terminal/needsRelogin', net.action === 'failed' && net.terminal === false && net.needsRelogin === false && dead.length === 0)
  check('网络错误后标记 retryable', net.retryable === true)
  check('未到续期窗口的健康账号不刷新', res.accounts.find(x => x.id === 'codearts-ok').action === 'fresh')
  check('禁用账号跳过', res.accounts.find(x => x.id === 'codearts-off').action === 'disabled')
  check('只有需要续期的那个账号发了请求', calls === 1, `calls=${calls}`)
}

// ⑥ 底层 refreshCredential 的错误分类 + 既有纯函数
{
  const cred = mkCred('rt-classify', 5)
  let thrown
  try { await refreshCredential(cred, { fetchImpl: async () => sts1806() }) } catch (e) { thrown = e }
  check('1806 抛 tokenUsed=true、terminal=false', thrown?.tokenUsed === true && thrown?.terminal === false && thrown?.code === 'STS5.1806')
  let grantErr
  try { await refreshCredential(cred, { fetchImpl: async () => jsonResponse(400, { error: 'invalid_grant', error_code: 'X', error_msg: 'refresh token expired' }) }) } catch (e) { grantErr = e }
  check('invalid_grant 仍判 terminal=true', grantErr?.terminal === true && grantErr?.tokenUsed === false)
  check('hasRefreshMaterial 正常', hasRefreshMaterial(cred) && !hasRefreshMaterial({}) )
  check('decodeAuthExpiry 可解出到期日', decodeAuthExpiry('a.' + Buffer.from(JSON.stringify({ exp: 1900000000 })).toString('base64url') + '.c')?.authExpiresAt === new Date(1900000000 * 1000).toISOString())
  const fresh = mkCred('rt-fresh', 115)
  check('needsRefresh 对将过期凭据为 true、对新鲜凭据为 false', needsRefresh(cred) === true && needsRefresh(fresh) === false)
}

rmSync(tmp, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
console.log(failed === 0 ? 'ALL PASS' : 'FAILURES')
process.exit(failed === 0 ? 0 : 1)
