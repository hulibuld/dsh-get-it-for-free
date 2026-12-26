const BING_HOST = ['www', 'bing', 'com'].join('.')
const BING_BASE = `${'https'}:${'//'.toString()}${BING_HOST}/search`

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
    const parsed = new URL(decodeHtmlEntities(raw).trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

export function parseBingHtml(html, limit = 8) {
  const results = []
  const blockRe = /<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/gi
  let m
  while ((m = blockRe.exec(html)) !== null && results.length < limit) {
    const block = m[1]
    const aMatch = /<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
    if (!aMatch) continue
    const url = validateHttpUrl(aMatch[1])
    const title = stripTags(aMatch[2])
    const pMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    const snippet = pMatch ? stripTags(pMatch[1]) : ''
    if (url && title) {
      results.push({ title, url, snippet })
    }
  }
  return results
}

export function createBingEngine({ fetchImpl = fetch } = {}) {
  return {
    id: 'bing',
    name: 'Bing（免 Key）',
    auth: 'none',
    async search(query, { limit = 8, signal } = {}) {
      const url = `${BING_BASE}?q=${encodeURIComponent(String(query ?? '').trim())}&count=${limit}`
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: signal ?? AbortSignal.timeout(12_000),
      })
      if (res.status === 429 || res.status === 403) {
        const err = new Error(`Bing 限流 (${res.status})`)
        err.code = 'RATE_LIMIT'
        throw err
      }
      if (!res.ok) throw new Error(`Bing HTTP ${res.status}`)
      return parseBingHtml(await res.text(), limit)
    },
  }
}
