import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBingHtml } from '../src/search/engines/bing.js'
import { parseDdgHtml } from '../src/search/engines/ddg.js'
import { createDeepSeekWebSearchEngine } from '../src/search/engines/deepseek-web.js'
import { normalizeSearxngUrl } from '../src/search/engines/searxng.js'
import { createSearchRouter, dedupeSources, normalizeResultUrl } from '../src/search/router.js'

test('parseDdgHtml unwraps uddg redirect links and extracts snippets', () => {
  const html = `
    <a class="result__a" href="//search.invalid/l/?uddg=https%3A%2F%2Fexample.invalid%2Fa%3Futm_source%3Dddg">Title A</a>
    <a class="result__snippet">Snippet A</a>
  `
  const rows = parseDdgHtml(html, 5)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].title, 'Title A')
  assert.equal(rows[0].snippet, 'Snippet A')
  assert.match(rows[0].url, /^https:\/\/example\.invalid\/a/)
})

test('parseBingHtml parses b_algo entries', () => {
  const html = `
    <li class="b_algo"><h2><a href="https://example.invalid/b">Bing Result</a></h2><p>Desc B</p></li>
  `
  const rows = parseBingHtml(html, 5)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].title, 'Bing Result')
  assert.equal(rows[0].snippet, 'Desc B')
})

test('search router falls back on 429 cooldown, deduplicates URLs, and caches hits', async () => {
  let ddgCalls = 0
  let bingCalls = 0
  const router = createSearchRouter({
    engines: [
      {
        id: 'ddg',
        name: 'DDG',
        auth: 'none',
        async search() {
          ddgCalls += 1
          const err = new Error('429')
          err.code = 'RATE_LIMIT'
          throw err
        },
      },
      {
        id: 'bing',
        name: 'Bing',
        auth: 'none',
        async search() {
          bingCalls += 1
          return [
            { title: 'One', url: 'https://example.invalid/p/?utm_source=x', snippet: 's1' },
            { title: 'Dup', url: 'https://example.invalid/p/#sec', snippet: 's2' },
          ]
        },
      },
    ],
  })

  const first = await router.search('test query')
  assert.equal(first.engine, 'bing')
  assert.equal(first.sources.length, 1)
  assert.equal(first.cached, false)

  const second = await router.search('test query')
  assert.equal(second.cached, true)
  assert.equal(ddgCalls, 1)
  assert.equal(bingCalls, 1)
  assert.equal(normalizeResultUrl('https://example.invalid/x/?utm_medium=1#top'), 'https://example.invalid/x')
  assert.equal(dedupeSources([{ url: 'https://example.invalid/' }, { url: 'https://example.invalid' }]).length, 1)
})

test('DeepSeek Web search engine requires login and returns citations or summary fallback', async () => {
  const signedOut = createDeepSeekWebSearchEngine({ getDeepSeekWeb: () => ({ isSignedIn: () => false }) })
  assert.equal(signedOut.isConfigured(), false)

  const signedIn = createDeepSeekWebSearchEngine({
    getDeepSeekWeb: () => ({
      isSignedIn: () => true,
      webSearch: async () => ({ sources: [], summary: 'Answer summary text' }),
    }),
  })
  const rows = await signedIn.search('hello')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].summaryOnly, true)
})

test('parseDdgHtml isolates per-result blocks so missing snippets never shift subsequent items', () => {
  const html = `
    <div class="result results_links"><a class="result__a" href="https://example.invalid/1">One</a></div>
    <div class="result results_links"><a class="result__a" href="https://example.invalid/2">Two</a><a class="result__snippet">Snippet Two</a></div>
  `
  const rows = parseDdgHtml(html, 5)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].snippet, '')
  assert.equal(rows[1].snippet, 'Snippet Two')
})

test('normalizeSearxngUrl enforces http/https and router isolates cache by active engines with LRU bound', async () => {
  assert.equal(normalizeSearxngUrl('https://searx.invalid/'), 'https://searx.invalid')
  assert.throws(() => normalizeSearxngUrl('file:///etc/passwd'), /仅支持/)
  assert.throws(() => normalizeSearxngUrl('not-a-url'), /格式无效/)

  let callsA = 0
  let callsB = 0
  const router = createSearchRouter({
    maxCacheEntries: 2,
    engines: [
      { id: 'a', name: 'A', auth: 'none', search: async q => { callsA += 1; return [{ title: q, url: `https://a.invalid/${q}`, snippet: '' }] } },
      { id: 'b', name: 'B', auth: 'none', search: async q => { callsB += 1; return [{ title: q, url: `https://b.invalid/${q}`, snippet: '' }] } },
    ],
  })
  const r1 = await router.search('q1', { order: ['a', 'b'] })
  assert.equal(r1.engine, 'a')
  const r2 = await router.search('q1', { order: ['b'] })
  assert.equal(r2.engine, 'b')
  assert.equal(r2.cached, false)
  assert.equal(callsA, 1)
  assert.equal(callsB, 1)

  // Trigger LRU eviction (maxCacheEntries=2)
  await router.search('q2', { order: ['a'] })
  await router.search('q3', { order: ['a'] })
  const evicted = await router.search('q1', { order: ['a', 'b'] })
  assert.equal(evicted.cached, false)
})
