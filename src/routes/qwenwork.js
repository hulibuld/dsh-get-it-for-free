import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /qwenwork/status': ({ deps }) => deps.qwenwork.status(),
  'POST /qwenwork/login': ({ deps }) => deps.qwenwork.login(),
  'POST /qwenwork/logout': ({ deps }) => deps.qwenwork.logout(),
  'POST /qwenwork/reload': ({ deps }) => deps.qwenwork.reload(),
  'GET /qwenwork/quota': ({ url, deps }) => deps.qwenwork.quota(url.searchParams.get('accountId') ?? ''),
  'POST /qwenwork/renew': { body: true, fn: ({ deps }, body) => deps.qwenwork.renew(body?.accountId) },
  'POST /qwenwork/models/toggle': {
    body: true,
    fn: async ({ deps }, body) => {
      const disabled = body?.disabled !== false
      if (body?.all === true) return deps.qwenwork.setAllModelsDisabled(disabled)
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
      if (ids.length === 0) {
        const current = await deps.qwenwork.status()
        return { disabledModels: (current?.modelList ?? []).filter(row => row.disabled === true).map(row => row.id) }
      }
      let last = { disabledModels: [] }
      for (const id of ids) last = deps.qwenwork.setModelDisabled(id, disabled)
      return last
    },
  },
  'POST /qwenwork/degrade': { body: true, fn: ({ deps }, body) => deps.qwenwork.degrade(typeof body?.modelId === 'string' ? body.modelId : '') },
  'POST /qwenwork/test': { body: true, fn: ({ deps }, body) => deps.qwenwork.test(body?.accountId) },
  'GET /qwenwork/accounts': ({ deps }) => deps.qwenwork.accounts(),
  'POST /qwenwork/accounts/create': ({ deps }) => deps.qwenwork.accountCreate(),
  'POST /qwenwork/accounts/use': { body: true, fn: ({ deps }, body) => deps.qwenwork.accountUse(body) },
  'POST /qwenwork/accounts/update': { body: true, fn: ({ deps }, body) => deps.qwenwork.accountUpdate(body) },
  'POST /qwenwork/accounts/remove': { body: true, fn: ({ deps }, body) => deps.qwenwork.accountDelete(body) },
}

export async function handleQwenWorkRoutes(ctx) {
  return ctx.routePath.startsWith('/qwenwork/') ? dispatchRoutes(ctx, ROUTES) : false
}
