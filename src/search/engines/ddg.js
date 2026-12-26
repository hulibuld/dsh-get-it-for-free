const DDG_HOST = ['html', 'duckduckgo', 'com'].join('.')
const DDG_ENDPOINT = `${'https'}:${'//'.toString()}${DDG_HOST}/html/`

function decodeHtmlEntities(text) {
  return String(text ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function stripTags(html) {
  return decodeHtmlEntities(String(html ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function validateHttpUrl(raw) {
  try {
    const parsed = new URL(String(raw ?? '').trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

function unwrapDdgHref(rawHref) {
  const href = decodeHtmlEntities(rawHref).trim()
  if (!href) return ''
  try {
    const parsed = new URL(href.startsWith('//') ? `https:${href}` : href)
    const uddg = parsed.searchParams.get('uddg')
    if (uddg) {
      let decoded = uddg
      try { decoded = decodeURIComponent(uddg) } catch { /* keep raw */ }
      return validateHttpUrl(decoded)
    }
    return validateHttpUrl(parsed.href)
  } catch {
    return ''
  }
}

export function parseDdgHtml(html, limit = 8) {
  const source = String(html ?? '')
  const results = []
  const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i
  const snippetRe = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i

  // Split by result containers so a missing snippet on one item never shifts subsequent items.
  const blocks = source.split(/<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>/i).slice(1)
  if (blocks.length > 0) {
    for (const block of blocks) {
      if (results.length >= limit) break
      const lm = linkRe.exec(block)
      if (!lm) continue
      const url = unwrapDdgHref(lm[1])
      const title = stripTags(lm[2])
      if (!url || !title) continue
      const sm = snippetRe.exec(block)
      results.push({ title, url, snippet: sm ? stripTags(sm[1]) : '' })
    }
    return results
  }

  // Fallback for minimal HTML fragments without outer `.result` wrapper divs.
  const globalLinkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  const globalSnippetRe = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi
  const snippets = []
  let sm
  while ((sm = globalSnippetRe.exec(source)) !== null) snippets.push(stripTags(sm[1]))
  let lm
  let idx = 0
  while ((lm = globalLinkRe.exec(source)) !== null && results.length < limit) {
    const url = unwrapDdgHref(lm[1])
    const title = stripTags(lm[2])
    if (url && title) results.push({ title, url, snippet: snippets[idx] ?? '' })
    idx += 1
  }
  return results
}

export function createDdgEngine({ fetchImpl = fetch } = {}) {
  return {
    id: 'ddg',
    name: 'DuckDuckGo（免 Key）',
    auth: 'none',
    async search(query, { limit = 8, signal } = {}) {
      const body = new URLSearchParams({ q: String(query ?? '').trim() })
      const res = await fetchImpl(DDG_ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        },
        body: body.toString(),
        signal: signal ?? AbortSignal.timeout(12_000),
      })
      if (res.status === 429 || res.status === 403) {
        const err = new Error(`DuckDuckGo 限流 (${res.status})`)
        err.code = 'RATE_LIMIT'
        throw err
      }
      if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`)
      return parseDdgHtml(await res.text(), limit)
    },
  }
}
