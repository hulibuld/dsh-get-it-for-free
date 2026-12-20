import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { RETIRED_SETTINGS, SETTINGS_INITIAL, migrateSettings } from '../src/store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BANNER = `window.__ModuleLoader__.load({
  id: 'dsh-get-it-for-free',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
`
const FOOTER = `
    return module.exports
  },
})
`

test('RETIRED_SETTINGS removes retired feed/announcement keys and keeps active keys', () => {
  const retiredKeys = ['feedUrl', 'feedPollMinutes', 'announcementsAcked', 'announcementAck']
  for (const key of retiredKeys) {
    assert.ok(RETIRED_SETTINGS.includes(key), `RETIRED_SETTINGS missing ${key}`)
    assert.equal(Object.hasOwn(SETTINGS_INITIAL, key), false, `SETTINGS_INITIAL should not contain ${key}`)
  }

  const input = {
    enabled: true,
    notifyOs: true,
    feedUrl: 'https://example.invalid/feed.json',
    feedPollMinutes: 15,
    announcementsAcked: ['ann-1'],
    announcementAck: '2026-10-17.3',
    freePool: true,
    updater: { enabled: true },
  }
  const migrated = migrateSettings(input)
  for (const key of RETIRED_SETTINGS) {
    assert.equal(Object.hasOwn(migrated, key), false, `migrateSettings left retired key ${key}`)
  }
  assert.equal(migrated.enabled, true)
  assert.equal(migrated.notifyOs, true)
})

test('client.js matches bundled ui/ output', async () => {
  const result = await build({
    entryPoints: [path.join(ROOT, 'ui', 'index.js')],
    outfile: path.join(ROOT, 'client.js'),
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: ['es2022'],
    external: ['react'],
    minify: false,
    keepNames: true,
    treeShaking: true,
    charset: 'utf8',
    banner: { js: BANNER },
    footer: { js: FOOTER },
  })
  const built = result.outputFiles[0].text
  const committed = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  assert.equal(committed, built, 'client.js is out of sync with ui/; run npm run build:client')
})
