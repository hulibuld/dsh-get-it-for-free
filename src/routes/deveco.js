import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /deveco/status': async ({ url, deps }) => {
    const force = url.searchParams.get('refresh') === '1'
    const state = await deps.deveco.status()
    if (force && state?.signedIn === true) {
      const refreshed = await deps.deveco.refreshCatalog({ force: true })
      return { ...state, refreshError: refreshed?.error ?? '', catalogSource: refreshed?.ok === true ? 'remote' : state.catalogSource }
    }
    return state
  },
  'POST /deveco/login': ({ deps }) => deps.deveco.login(),
  'POST /deveco/login/cancel': ({ deps }) => deps.deveco.cancelLogin(),
  'POST /deveco/logout': ({ deps }) => deps.deveco.logout(),
  'POST /deveco/refresh': ({ deps }) => deps.deveco.refreshCatalog({ force: true }),
  'POST /deveco/models/toggle': {
    body: true,
    fn: ({ deps }, body) => {
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
      return deps.deveco.setModelsDisabled({ ids, disabled: body?.disabled !== false })
    },
  },
}

export async function handleDevecoRoutes(ctx) {
  return ctx.routePath.startsWith('/deveco/') ? dispatchRoutes(ctx, ROUTES) : false
}
