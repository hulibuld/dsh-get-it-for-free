import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'

import {
  cookieHeaderFor,
  findSystemBrowser,
  readJson,
} from '../src/sdk/cdp-capture.js'

function startServer(handler) {
  const server = http.createServer(handler)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise(done => {
          server.closeAllConnections?.()
          server.close(() => done())
        }),
      })
    })
  })
}

test('cookieHeaderFor filters exact and subdomain matches and rejects lookalike domains', () => {
  const cookies = [
    { name: 'root', value: '1', domain: 'meoo.com' },
    { name: 'dotroot', value: '2', domain: '.meoo.com' },
    { name: 'sub', value: '3', domain: 'api.meoo.com' },
    { name: 'dotsub', value: '4', domain: '.sub.meoo.com' },
    { name: 'upper', value: '5', domain: '.MEOO.COM' },
    { name: 'prefix_spoof', value: 'bad1', domain: 'evil-meoo.com' },
    { name: 'suffix_spoof', value: 'bad2', domain: 'meoo.com.evil.example' },
    { name: 'other', value: 'bad3', domain: 'example.com' },
  ]
  assert.equal(
    cookieHeaderFor(cookies, 'meoo.com'),
    'root=1; dotroot=2; sub=3; dotsub=4; upper=5',
  )
  assert.equal(
    cookieHeaderFor(cookies, '.meoo.com'),
    'root=1; dotroot=2; sub=3; dotsub=4; upper=5',
  )
})

test('cookieHeaderFor deduplicates by name, supports skipName, and handles empty inputs', () => {
  const cookies = [
    { name: 'sid', value: 'old', domain: '.meoo.com' },
    { name: 'LARK_SUITE_TOKEN', value: 'skip', domain: 'meoo.com' },
    { name: 'sid', value: 'new', domain: 'www.meoo.com' },
    { name: 'empty_val', value: undefined, domain: 'meoo.com' },
    { name: 'null_val', value: null, domain: 'meoo.com' },
    { name: '', value: 'ignored', domain: 'meoo.com' },
    { name: '   ', value: 'ignored', domain: 'meoo.com' },
    { name: null, value: 'ignored', domain: 'meoo.com' },
    null,
  ]
  assert.equal(
    cookieHeaderFor(cookies, 'meoo.com', { skipName: /^LARK_SUITE_/ }),
    'sid=new; empty_val=; null_val=',
  )
  assert.equal(
    cookieHeaderFor(cookies, 'meoo.com', { skipName: /^LARK_SUITE_/, dedupe: false }),
    'sid=old; sid=new; empty_val=; null_val=',
  )
  assert.equal(cookieHeaderFor(null, 'meoo.com'), '')
  assert.equal(cookieHeaderFor(undefined, 'meoo.com'), '')
  assert.equal(cookieHeaderFor(cookies, ''), '')
  assert.equal(cookieHeaderFor(cookies, null), '')
})

test('readJson reads JSON on 200 and returns null on non-200, invalid JSON, or timeout', async t => {
  const pendingTimers = new Set()
  const srv = await startServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1/page' }]))
      return
    }
    if (req.url === '/err') {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'boom' }))
      return
    }
    if (req.url === '/bad-json') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('not-json')
      return
    }
    if (req.url === '/slow') {
      const timer = setTimeout(() => {
        pendingTimers.delete(timer)
        if (!res.destroyed) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ late: true }))
        }
      }, 250)
      pendingTimers.add(timer)
      req.on('close', () => {
        clearTimeout(timer)
        pendingTimers.delete(timer)
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  t.after(async () => {
    for (const timer of pendingTimers) clearTimeout(timer)
    pendingTimers.clear()
    await srv.close()
  })

  const ok = await readJson(`${srv.baseUrl}/ok`, 1_000)
  assert.deepEqual(ok, [{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1/page' }])

  assert.equal(await readJson(`${srv.baseUrl}/err`, 1_000), null)
  assert.equal(await readJson(`${srv.baseUrl}/missing`, 1_000), null)
  assert.equal(await readJson(`${srv.baseUrl}/bad-json`, 1_000), null)
  assert.equal(await readJson(`${srv.baseUrl}/slow`, 50), null)
})

test('findSystemBrowser honors env overrides and falls back when override path is missing', () => {
  const customPath = '/custom/browser/chrome'
  const fallbackPath = '/usr/bin/chromium'

  // Existing override wins over platform candidates.
  assert.equal(
    findSystemBrowser({
      platform: 'linux',
      env: { DSH_BROWSER_PATH: customPath, CHROME_PATH: '/other/chrome' },
      exists: p => p === customPath || p === fallbackPath,
    }),
    customPath,
  )

  // Missing override falls back to next env var, then to platform candidates.
  assert.equal(
    findSystemBrowser({
      platform: 'linux',
      env: { DSH_BROWSER_PATH: '/does/not/exist', CHROME_PATH: customPath },
      exists: p => p === customPath || p === fallbackPath,
    }),
    customPath,
  )

  assert.equal(
    findSystemBrowser({
      platform: 'linux',
      env: { DSH_BROWSER_PATH: '/does/not/exist', CHROME_PATH: '/also/missing' },
      exists: p => p === fallbackPath,
    }),
    fallbackPath,
  )

  // Returns empty string when neither overrides nor candidates exist.
  assert.equal(
    findSystemBrowser({
      platform: 'linux',
      env: { DSH_BROWSER_PATH: '/missing' },
      exists: () => false,
    }),
    '',
  )

  // Windows candidate order differs when preferEdgeOnWin is set.
  const winEnv = { PROGRAMFILES: 'C:\\Program Files' }
  const edge = path.join('C:\\Program Files', 'Microsoft/Edge/Application/msedge.exe')
  const chrome = path.join('C:\\Program Files', 'Google/Chrome/Application/chrome.exe')
  assert.equal(
    findSystemBrowser({
      platform: 'win32',
      env: winEnv,
      preferEdgeOnWin: true,
      exists: p => p === edge || p === chrome,
    }),
    edge,
  )
  assert.equal(
    findSystemBrowser({
      platform: 'win32',
      env: winEnv,
      preferEdgeOnWin: false,
      exists: p => p === edge || p === chrome,
    }),
    chrome,
  )
})
