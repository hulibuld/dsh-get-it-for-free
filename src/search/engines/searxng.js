/**
 * Keyless SearXNG engine (self-hosted or user-configured public instance, zero API key).
 */
const MAX_SEARXNG_BYTES = 2 * 1024 * 1024

function isBlockedSsrfHost(rawHostname) {
  const host = String(rawHostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return true
  if (host === '0.0.0.0' || host === '::' || host === 'metadata.google.internal' || host === 'metadata.goog') return true
  if (host.startsWith('169.254.') || host.startsWith('fe80:')) return true
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(host)
  if (m && Number(m[1]) >= 64 && Number(m[1]) <= 127) return true
  return false
}

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(String(raw ?? '').trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export function normalizeSearxngUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return ''
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('SearXNG 地址格式无效，请输入完整的 http:// 或 https:// 地址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SearXNG 仅支持 http/https 协议，不支持 "${parsed.protocol}"`)
  }
  if (isBlockedSsrfHost(parsed.hostname)) {
    throw new Error(`SearXNG 地址命中受保护网段（${parsed.hostname}），已拒绝访问`)
  }
  return parsed.href.replace(/\/+$/, '')
}

export function createSearxngEngine({ getBaseUrl = () => '', fetchImpl = fetch } = {}) {
  return {
    id: 'searxng',
    name: 'SearXNG（自建/公共免 Key）',
    auth: 'none',
    isConfigured: () => {
      try { return normalizeSearxngUrl(getBaseUrl()) !== '' } catch { return false }
    },
    async search(query, { limit = 8, signal } = {}) {
      const base = normalizeSearxngUrl(getBaseUrl())
      if (!base) throw new Error('尚未配置 SearXNG 实例地址')
      const url = `${base}/search?q=${encodeURIComponent(String(query ?? '').trim())}&format=json`
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(12_000),
      })
      if (res.status === 429) {
        const err = new Error('SearXNG 限流 (429)')
        err.code = 'RATE_LIMIT'
        throw err
      }
      if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`)
      const text = await res.text()
      if (text.length > MAX_SEARXNG_BYTES) throw new Error('SearXNG 响应体积超过上限')
      const data = JSON.parse(text)
      const rows = Array.isArray(data?.results) ? data.results : []
      return rows
        .filter(r => r && typeof r.url === 'string' && isSafeHttpUrl(r.url))
        .slice(0, limit)
        .map(r => ({
          title: String(r.title ?? r.url).trim(),
          url: String(r.url).trim(),
          snippet: String(r.content ?? '').trim(),
        }))
    },
  }
}
