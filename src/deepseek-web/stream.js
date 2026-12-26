import { readSseFrames } from '../sdk/sse.js'

function extractCitations(list) {
  if (!Array.isArray(list) || list.length === 0) return []
  return list
    .filter(item => item && typeof item === 'object' && typeof item.url === 'string' && item.url !== '')
    .map(item => ({
      title: String(item.title ?? item.site_name ?? item.url).trim(),
      url: String(item.url).trim(),
      snippet: String(item.snippet ?? item.content ?? '').trim(),
    }))
}

function isContentPath(p) {
  return p === 'response/fragments'
    || p === 'response/content'
    || p === 'response/thinking_content'
    || /^response\/fragments\/-?\d+\/content$/.test(p)
}

function* processPatch(payload, state) {
  if (!payload || typeof payload !== 'object') return

  const path = typeof payload.p === 'string' ? payload.p : ''
  const op = typeof payload.o === 'string' ? payload.o : ''
  const val = payload.v

  if (path !== '') state.lastPath = path

  // BATCH patch envelope: { p?: "response", o: "BATCH", v: [ { p, o, v }, ... ] }
  if (op === 'BATCH' && Array.isArray(val)) {
    const prefix = path !== '' ? path.replace(/\/+$/, '') : ''
    for (const sub of val) {
      if (!sub || typeof sub !== 'object') continue
      const subPath = typeof sub.p === 'string' ? sub.p.replace(/^\/+/, '') : ''
      const resolvedPath = (prefix !== '' && subPath !== '' && !subPath.startsWith(`${prefix}/`) && subPath !== prefix)
        ? `${prefix}/${subPath}`
        : subPath
      yield* processPatch(resolvedPath !== subPath ? { ...sub, p: resolvedPath } : sub, state)
    }
    return
  }

  if (path === 'response/fragments' && Array.isArray(val)) {
    for (const frag of val) {
      if (!frag || typeof frag !== 'object') continue
      const fType = String(frag.type ?? '').toUpperCase()
      if (fType === 'THINK') {
        state.activeKind = 'THINK'
        state.lastPath = 'response/thinking_content'
      } else if (fType === 'RESPONSE') {
        state.activeKind = 'RESPONSE'
        state.lastPath = 'response/content'
      } else if (fType === 'SEARCH') {
        state.lastPath = 'response/search'
        const sources = extractCitations(frag.results)
        if (sources.length > 0) yield { type: 'search-sources', sources }
        continue
      }
      if (typeof frag.content === 'string' && frag.content !== '') {
        yield { type: fType === 'THINK' ? 'reasoning-delta' : 'text-delta', text: frag.content }
      }
    }
    return
  }

  if (path === 'response/thinking_content' && typeof val === 'string' && val !== '') {
    state.activeKind = 'THINK'
    yield { type: 'reasoning-delta', text: val }
    return
  }
  if (path === 'response/content' && typeof val === 'string' && val !== '') {
    state.activeKind = 'RESPONSE'
    yield { type: 'text-delta', text: val }
    return
  }
  if (/^response\/fragments\/-?\d+\/content$/.test(path) && typeof val === 'string' && val !== '') {
    yield { type: state.activeKind === 'THINK' ? 'reasoning-delta' : 'text-delta', text: val }
    return
  }

  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const frags = val?.response?.fragments
    if (Array.isArray(frags)) {
      for (const frag of frags) {
        if (!frag || typeof frag !== 'object') continue
        const fType = String(frag.type ?? '').toUpperCase()
        if (fType === 'THINK') {
          state.activeKind = 'THINK'
          state.lastPath = 'response/thinking_content'
        } else if (fType === 'RESPONSE') {
          state.activeKind = 'RESPONSE'
          state.lastPath = 'response/content'
        } else if (fType === 'SEARCH') {
          state.lastPath = 'response/search'
          const sources = extractCitations(frag.results)
          if (sources.length > 0) yield { type: 'search-sources', sources }
          continue
        }
        if (typeof frag.content === 'string' && frag.content !== '') {
          yield { type: fType === 'THINK' ? 'reasoning-delta' : 'text-delta', text: frag.content }
        }
      }
    }
    if (typeof val.thinking_content === 'string' && val.thinking_content !== '') {
      state.activeKind = 'THINK'
      state.lastPath = 'response/thinking_content'
      yield { type: 'reasoning-delta', text: val.thinking_content }
    }
    if (typeof val.content === 'string' && val.content !== '') {
      state.activeKind = 'RESPONSE'
      state.lastPath = 'response/content'
      yield { type: 'text-delta', text: val.content }
    }
  }

  // Bare continuation frame: only emit when lastPath was a content/thinking path
  if (path === '' && typeof val === 'string' && val !== '' && (op === '' || op === 'APPEND') && isContentPath(state.lastPath)) {
    yield { type: state.activeKind === 'THINK' ? 'reasoning-delta' : 'text-delta', text: val }
  }
}

/**
 * Parse DeepSeek web SSE frames into structured text, reasoning, and search citations.
 */
export async function* parseDeepSeekWebSse(stream, { signal } = {}) {
  const state = { activeKind: 'RESPONSE', lastPath: '' }

  for await (const payload of readSseFrames(stream, { signal })) {
    if (signal?.aborted === true) break
    if (!payload || typeof payload !== 'object') continue

    // Upstream JSON error envelope inside SSE
    const rawBizCode = payload?.data?.biz_code ?? payload?.biz_code ?? payload?.code
    const bizCodeNum = typeof rawBizCode === 'number' ? rawBizCode : (typeof rawBizCode === 'string' && /^\d+$/.test(rawBizCode) ? Number(rawBizCode) : 0)
    if (bizCodeNum !== 0) {
      const msg = String(payload?.data?.biz_msg ?? payload?.biz_msg ?? payload?.msg ?? 'DeepSeek 网页上游报错')
      const err = new Error(`DeepSeek 网页返回错误 (${bizCodeNum})：${msg}`)
      err.bizCode = bizCodeNum
      throw err
    }
    if (payload?.error && typeof payload.error === 'object') {
      const msg = String(payload.error.message ?? payload.error.msg ?? 'DeepSeek 网页上游报错')
      throw new Error(`DeepSeek 网页返回错误：${msg}`)
    }

    // 1) OpenAI-style choices[].delta frames
    const choices = Array.isArray(payload?.choices) ? payload.choices : []
    for (const choice of choices) {
      const delta = choice?.delta ?? {}
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') {
        yield { type: 'reasoning-delta', text: delta.reasoning_content }
      }
      if (typeof delta.content === 'string' && delta.content !== '') {
        yield { type: 'text-delta', text: delta.content }
      }
    }

    // 2) Modern DeepSeek web patch frames (`p`, `o`, `v`, `BATCH`)
    yield* processPatch(payload, state)

    // Direct top-level thinking_content / content frames
    if (typeof payload.thinking_content === 'string' && payload.thinking_content !== '') {
      state.activeKind = 'THINK'
      state.lastPath = 'response/thinking_content'
      yield { type: 'reasoning-delta', text: payload.thinking_content }
    }
    if (typeof payload.content === 'string' && payload.content !== '') {
      state.activeKind = 'RESPONSE'
      state.lastPath = 'response/content'
      yield { type: 'text-delta', text: payload.content }
    }

    // Search citations in top-level or nested results
    const citations = payload?.search_results ?? payload?.results ?? payload?.v?.results
    const sources = extractCitations(citations)
    if (sources.length > 0) yield { type: 'search-sources', sources }
  }
}
