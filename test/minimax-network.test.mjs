import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import { createChannelFetch } from '../vendor/channel-pack/pack.js'

test('createChannelFetch surfaces AggregateError codes instead of bare fetch failed (#9)', async () => {
  const err1 = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const err2 = Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' })
  const agg = new AggregateError([err1, err2], '')
  const top = new TypeError('fetch failed', { cause: agg })

  const network = createChannelFetch({
    fetchImpl: async () => { throw top },
  })

  try {
    await assert.rejects(
      () => network.fetch('https://account.minimax.cn/oauth2/device/code', { method: 'POST' }),
      (error) => {
        assert.equal(error.name, 'ChannelNetworkError')
        assert.match(error.message, /ETIMEDOUT/)
        assert.match(error.message, /ENETUNREACH/)
        return true
      },
    )
  } finally {
    await network.close()
  }
})

test('pack.js wires MinimaxAuth, MinimaxAdapter, and MiniMax checkin/balance to network.fetch (#9)', () => {
  const source = fs.readFileSync(new URL('../vendor/channel-pack/pack.js', import.meta.url), 'utf8')
  assert.match(source, /new MinimaxAuth\(ctx,\s*\{\s*fetchImpl:\s*network\.fetch\s*\}\)/)
  assert.match(source, /registerMinimaxLlm\(ctx,\s*\{\s*fetchImpl:\s*network\.fetch,/)
  assert.match(source, /const fetcher = this\.options\?\.fetchImpl \?\? sanitizingFetch;/)
  assert.match(source, /fetchMinimaxSigninStatus\(credential,\s*network\.fetch\)/)
  assert.match(source, /claimMinimaxDailyCheckin\(credential,\s*network\.fetch\)/)
  assert.match(source, /fetchMinimaxCreditBalance\(credential,\s*network\.fetch\)/)
})
