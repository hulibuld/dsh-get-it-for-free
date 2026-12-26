import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /search/status': ({ deps }) => deps.search.status(),
  'POST /search/config': {
    body: true,
    fn: ({ deps }, body) => deps.search.updateConfig(body),
  },
  'POST /search/test': {
    body: true,
    fn: ({ deps }, body) => deps.search.testEngine(String(body?.engine ?? 'ddg'), String(body?.query ?? 'DeepSeek')),
  },
}

export async function handleSearchRoutes(ctx) {
  return ctx.routePath.startsWith('/search/') ? dispatchRoutes(ctx, ROUTES) : false
}
