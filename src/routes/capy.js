import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /capy/status': async ({ url, deps }) => {
    const force = url.searchParams.get('refresh') === '1'
    const state = await deps.capy.status()
    if (force && state?.signedIn === true && state?.proxy?.qualified === true) {
      const refreshed = await deps.capy.refreshCatalog({ force: true })
      return { ...(await deps.capy.status()), refreshError: refreshed?.error ?? '' }
    }
    return state
  },
  'POST /capy/login': ({ deps }) => deps.capy.login(),
  'POST /capy/login/cancel': ({ deps }) => deps.capy.cancelLogin(),
  'POST /capy/login/cookie': {
    body: true,
    fn: ({ deps }, body) => deps.capy.loginWithCookie(body?.cookie ?? ''),
  },
  'POST /capy/logout': ({ deps }) => deps.capy.logout(),
  'POST /capy/refresh': ({ deps }) => deps.capy.refreshCatalog({ force: true }),
  'POST /capy/models/toggle': {
    body: true,
    fn: ({ deps }, body) => {
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
      return deps.capy.setModelsDisabled({ ids, disabled: body?.disabled !== false })
    },
  },
  'POST /capy/proxy/test': ({ deps }) => deps.capy.testProxy(),
}

export async function handleCapyRoutes(ctx) {
  return ctx.routePath.startsWith('/capy/') ? dispatchRoutes(ctx, ROUTES) : false
}
