import test from 'node:test'
import assert from 'node:assert/strict'
import { filterFreeAdModels } from '../src/capy/catalog.js'
import { redactSecrets } from '../src/capy/config.js'
import { extractClerkClientCookie } from '../src/capy/login.js'
import {
  createCapyProxyManager,
  formatFetchError,
  parseCloudflareTrace,
  parseConnectAuthority,
  parseMacScutilProxy,
  parseWinRegProxy,
} from '../src/capy/proxy.js'
import {
  TOOL_PROTOCOL_VERSION,
  buildSinglePrompt,
  parseAndValidateToolCalls,
  runCapyTurn,
} from '../src/capy/turn.js'

const mkUrl = (scheme, host) => `${scheme}:${'//'.toString()}${host}`

test('auto-detect picks plugin global egress first when active and in 6 countries', async () => {
  const proxy = createCapyProxyManager({
    env: {},
    isGlobalEgressActive: () => true,
    globalEgressFetch: async () => ({
      ok: true,
      text: async () => 'ip=1.2.3.4\nloc=US\n',
    }),
    detectSystemProxies: async () => [],
    probeLocalPort: async () => false,
  })
  const res = await proxy.testEgress()
  assert.equal(res.qualified, true)
  assert.equal(res.mode, 'global-egress')
  assert.equal(res.country, 'US')
  await proxy.dispose()
})

test('auto-detect falls back to direct/TUN when system proxy is absent and direct IP is GB', async () => {
  const proxy = createCapyProxyManager({
    env: {},
    isGlobalEgressActive: () => false,
    detectSystemProxies: async () => [],
    probeLocalPort: async () => false,
    fetchImpl: async () => ({
      ok: true,
      text: async () => 'ip=5.6.7.8\nloc=GB\n',
    }),
  })
  const res = await proxy.testEgress()
  assert.equal(res.qualified, true)
  assert.equal(res.mode, 'direct')
  assert.equal(res.country, 'GB')
  const bridge = await proxy.openBrowserBridge()
  assert.equal(bridge.direct, true)
  assert.equal(bridge.port, 0)
  await bridge.close()
  await proxy.dispose()
})

test('auto-detect reports clear non-6-country guidance when current exit is JP', async () => {
  const proxy = createCapyProxyManager({
    env: {},
    isGlobalEgressActive: () => false,
    detectSystemProxies: async () => [],
    probeLocalPort: async () => false,
    fetchImpl: async () => ({
      ok: true,
      text: async () => 'ip=9.9.9.9\nloc=JP\n',
    }),
  })
  const res = await proxy.testEgress()
  assert.equal(res.qualified, false)
  assert.equal(res.country, 'JP')
  assert.match(res.reason, /JP/)
  assert.match(res.reason, /重新检测/)
  await proxy.dispose()
})

test('parseMacScutilProxy and parseWinRegProxy extract enabled OS proxy URLs', () => {
  const macOut = [
    '<dictionary> {',
    '  HTTPEnable : 1',
    '  HTTPPort : 7897',
    '  HTTPProxy : 127.0.0.1',
    '  HTTPSEnable : 1',
    '  HTTPSPort : 7897',
    '  HTTPSProxy : 127.0.0.1',
    '  SOCKSEnable : 1',
    '  SOCKSPort : 7891',
    '  SOCKSProxy : 127.0.0.1',
    '}',
  ].join('\n')
  assert.deepEqual(parseMacScutilProxy(macOut), [mkUrl('http', '127.0.0.1:7897'), mkUrl('socks5h', '127.0.0.1:7891')])

  const winOut = [
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    127.0.0.1:7890',
  ].join('\n')
  assert.deepEqual(parseWinRegProxy(winOut), [mkUrl('http', '127.0.0.1:7890')])
})

test('formatFetchError unwraps nested fetch failed cause', () => {
  const err = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:7897') })
  assert.match(formatFetchError(err), /ECONNREFUSED/)
})

test('filterFreeAdModels keeps only zero-priced unlocked Capy ad models', () => {
  const models = filterFreeAdModels([
    {
      id: 'free-ok',
      name: 'Free Ad Model',
      ads: true,
      auth: 'capy',
      byok: false,
      unavailable: null,
      route: { kind: 'capy', locked: false, skipped: null },
      pricing: { input: 0, output: 0, cacheRead: 0 },
    },
    {
      id: 'paid-model',
      ads: true,
      auth: 'capy',
      byok: false,
      unavailable: null,
      route: { kind: 'capy', locked: false, skipped: null },
      pricing: { input: 0.1, output: 0, cacheRead: 0 },
    },
    {
      id: 'locked-model',
      ads: true,
      auth: 'capy',
      byok: false,
      unavailable: null,
      route: { kind: 'capy', locked: true, skipped: null },
      pricing: { input: 0, output: 0, cacheRead: 0 },
    },
  ])
  assert.deepEqual(models.map(m => m.id), ['free-ok'])
})

test('parseAndValidateToolCalls validates protocol/request_id/nonce/whitelist and strips fenced JSON', () => {
  const allowedNames = new Set(['read_file'])
  const okRaw = '```json\n' + JSON.stringify({
    protocol: TOOL_PROTOCOL_VERSION,
    request_id: 'req-1',
    nonce: 'abc123',
    tool_calls: [{ name: 'read_file', arguments: { path: 'a.js' } }],
  }) + '\n```'
  const valid = parseAndValidateToolCalls(okRaw, { requestId: 'req-1', nonce: 'abc123', allowedNames })
  assert.equal(valid?.length, 1)
  assert.equal(valid[0].name, 'read_file')

  const badNonce = parseAndValidateToolCalls(okRaw, { requestId: 'req-1', nonce: 'wrong', allowedNames })
  assert.equal(badNonce, null)
  const badTool = parseAndValidateToolCalls(okRaw, { requestId: 'req-1', nonce: 'abc123', allowedNames: new Set(['other']) })
  assert.equal(badTool, null)
})

test('buildSinglePrompt keeps system prompt and latest turn while trimming oldest history', () => {
  const prompt = buildSinglePrompt({
    system: 'SYS',
    messages: [
      { role: 'user', content: 'A'.repeat(400) },
      { role: 'assistant', content: 'B'.repeat(400) },
      { role: 'user', content: 'LATEST_QUESTION' },
    ],
    maxChars: 300,
  })
  assert.match(prompt, /\[System\]\nSYS/)
  assert.match(prompt, /LATEST_QUESTION/)
  assert.doesNotMatch(prompt, /AAAA/)
})

test('helpers: extractClerkClientCookie, parseCloudflareTrace, and redactSecrets', () => {
  assert.equal(
    extractClerkClientCookie([
      { name: '__client', value: 'wrong', domain: 'evil.com' },
      { name: '__client', value: 'good-cookie', domain: '.clerk.capy.ai' },
    ]),
    'good-cookie',
  )
  assert.deepEqual(parseCloudflareTrace('ip=1.1.1.1\nloc=US\n'), { country: 'US', ip: '1.1.1.1' })
  const redacted = redactSecrets(`Bearer secret_tok __client=abc123 ${mkUrl('socks5', 'user:pw@1.2.3.4:1080')}`)
  assert.doesNotMatch(redacted, /secret_tok|abc123|pw@/)
})

test('parseConnectAuthority supports IPv4, hostnames, and IPv6 literals', () => {
  assert.deepEqual(parseConnectAuthority('capy.ai:443'), { host: 'capy.ai', port: 443, isIpv6: false })
  assert.deepEqual(parseConnectAuthority('[::1]:8443'), { host: '::1', port: 8443, isIpv6: true })
})

test('runCapyTurn throws CAPY_TURN_TIMEOUT instead of silently returning truncated output', async () => {
  const fakeSession = {
    resolveOrgAndProject: async () => ({ orgId: 'o1', projectId: 'p1' }),
    appFetch: async (pathname, init) => {
      if (init.method === 'POST' && pathname.endsWith('/jams')) return { ok: true, status: 200, json: async () => ({}) }
      if (pathname.endsWith('/events')) return { ok: true, status: 200, json: async () => ({ events: [{ role: 'assistant', text: 'partial' }] }) }
      return { ok: true, status: 200, json: async () => ({ status: 'running' }) }
    },
  }
  await assert.rejects(
    () => runCapyTurn({
      session: fakeSession,
      modelId: 'm1',
      messages: [{ role: 'user', content: 'hi' }],
      turnMaxMs: 25,
      sleepImpl: () => new Promise(r => setTimeout(r, 15)),
    }),
    err => err?.code === 'CAPY_TURN_TIMEOUT',
  )
})
