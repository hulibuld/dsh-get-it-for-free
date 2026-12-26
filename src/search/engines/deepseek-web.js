/**
 * M5: Optional login-only search engine powered by DeepSeek web `search_enabled: true`.
 * Never uses an API key; falls back cleanly when DeepSeek web is signed out or returns no URLs.
 */
export function createDeepSeekWebSearchEngine({ getDeepSeekWeb } = {}) {
  return {
    id: 'deepseek-web',
    name: 'DeepSeek 网页联网（登录态免费）',
    auth: 'account',
    isConfigured: () => getDeepSeekWeb?.()?.isSignedIn?.() === true,
    async search(query, { limit = 8, signal } = {}) {
      const ds = getDeepSeekWeb?.()
      if (!ds || ds.isSignedIn?.() !== true) {
        throw new Error('DeepSeek 网页版未登录，跳过网页联网搜索')
      }
      const { sources, summary } = await ds.webSearch(query, { signal })
      if (Array.isArray(sources) && sources.length > 0) {
        return sources.slice(0, limit)
      }
      // Branch F-B fallback: when upstream only returns summary without structured URLs
      if (summary) {
        return [{
          title: 'DeepSeek 网页联网摘要',
          url: '',
          snippet: summary.slice(0, 600),
          summaryOnly: true,
        }]
      }
      return []
    },
  }
}
