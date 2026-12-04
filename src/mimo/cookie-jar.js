// This module exists because of one measured failure: sending

const CLEARED = /^(EXPIRED)?$/

function normalizeDomain(domain) {
  return String(domain ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
}

export function domainMatches(domain, host) {
  const d = normalizeDomain(domain)
  const h = normalizeDomain(host)
  if (d.length === 0 || h.length === 0) return false
  return h === d || h.endsWith(`.${d}`)
}

export function parseSetCookie(line, fallbackHost) {
  if (typeof line !== 'string' || line.length === 0) return undefined
  const parts = line.split(';')
  const pair = parts[0] ?? ''
  const eq = pair.indexOf('=')
  if (eq <= 0) return undefined
  const name = pair.slice(0, eq).trim()
  if (name.length === 0) return undefined
  let value = pair.slice(eq + 1).trim()
  const quoted = /^"(.*)"$/.exec(value)
  if (quoted !== null) value = quoted[1]
  let domain = normalizeDomain(fallbackHost)
  let hostOnly = true
  let path = '/'
  for (const attr of parts.slice(1)) {
    const i = attr.indexOf('=')
    const key = (i === -1 ? attr : attr.slice(0, i)).trim().toLowerCase()
    if (key === 'domain') {
      const raw = i === -1 ? '' : attr.slice(i + 1).trim()
      domain = normalizeDomain(raw)
      hostOnly = false
    } else if (key === 'path') {
      const raw = i === -1 ? '' : attr.slice(i + 1).trim()
      if (raw.startsWith('/')) path = raw
    }
  }
  if (domain.length === 0) return undefined
  return { domain, name, value, hostOnly, path }
}

export function pathMatches(cookiePath, requestPath) {
  const cookie = cookiePath === undefined || cookiePath === '' ? '/' : cookiePath
  const request = requestPath === undefined || requestPath === '' ? '/' : requestPath
  if (cookie === request) return true
  if (!request.startsWith(cookie)) return false
  if (cookie.endsWith('/')) return true
  return request.charAt(cookie.length) === '/'
}

export class CookieJar {
  #byDomain = new Map()
  set(domain, name, value, path = '/') {
    const d = normalizeDomain(domain)
    if (d.length === 0) return
    let bucket = this.#byDomain.get(d)
    if (bucket === undefined) {
      bucket = new Map()
      this.#byDomain.set(d, bucket)
    }
    if (typeof value !== 'string' || CLEARED.test(value.trim())) bucket.delete(name)
    else bucket.set(name, { value, path: path.startsWith('/') ? path : '/' })
  }
  get(domain, name, requestPath = '/') {
    const entry = this.#byDomain.get(normalizeDomain(domain))?.get(name)
    if (entry === undefined) return undefined
    return pathMatches(entry.path, requestPath) ? entry.value : undefined
  }
  headerFor(url) {
    let host
    let path
    try {
      const parsed = new URL(url)
      host = parsed.hostname
      path = parsed.pathname === '' ? '/' : parsed.pathname
    } catch {
      return ''
    }
    const matches = []
    for (const [domain, cookies] of this.#byDomain) {
      if (!domainMatches(domain, host)) continue
      matches.push({ domain, cookies })
    }
    matches.sort((a, b) => b.domain.length - a.domain.length)
    const chosen = new Map()
    for (const { cookies } of matches) {
      for (const [name, entry] of cookies) {
        if (!pathMatches(entry.path, path)) continue
        if (!chosen.has(name)) chosen.set(name, entry.value)
      }
    }
    return [...chosen].map(([name, value]) => `${name}=${value}`).join('; ')
  }
  absorb(headers, host) {
    const lines = Array.isArray(headers)
      ? headers
      : typeof headers?.getSetCookie === 'function'
        ? headers.getSetCookie()
        : []
    for (const line of lines) {
      const parsed = parseSetCookie(line, host)
      if (parsed === undefined) continue
      this.set(parsed.domain, parsed.name, parsed.value, parsed.path)
    }
  }
  seed(byDomain) {
    for (const [domain, cookies] of Object.entries(byDomain ?? {})) {
      for (const [name, value] of Object.entries(cookies ?? {})) {
        this.set(domain, name, value)
      }
    }
  }
  domains() {
    return [...this.#byDomain.keys()]
  }
  namesFor(domain) {
    return [...(this.#byDomain.get(normalizeDomain(domain))?.keys() ?? [])]
  }
  toJSON() {
    const out = {}
    for (const [domain, cookies] of this.#byDomain) {
      out[domain] = Object.fromEntries([...cookies].map(([name, entry]) => [name, entry.value]))
    }
    return out
  }
  describe() {
    return this.domains()
      .map(d => `${d}: [${this.namesFor(d).join(', ')}]`)
      .join(' | ')
  }
}