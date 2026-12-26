import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /deepseek-web/status': ({ deps }) => deps.deepseekWeb.status(),
  'POST /deepseek-web/login': ({ deps }) => deps.deepseekWeb.login(),
  'POST /deepseek-web/login/cancel': ({ deps }) => deps.deepseekWeb.cancelLogin(),
  'POST /deepseek-web/login/token': {
    body: true,
    fn: ({ deps }, body) => deps.deepseekWeb.loginWithToken(body),
  },
  'POST /deepseek-web/logout': ({ deps }) => deps.deepseekWeb.logout(),
  'POST /deepseek-web/refresh': ({ deps }) => deps.deepseekWeb.refresh(),
  'POST /deepseek-web/models/toggle': {
    body: true,
    fn: ({ deps }, body) => {
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
      return deps.deepseekWeb.setModelsDisabled({ ids, disabled: body?.disabled !== false })
    },
  },
}

export async function handleDeepSeekWebRoutes(ctx) {
  return ctx.routePath.startsWith('/deepseek-web/') ? dispatchRoutes(ctx, ROUTES) : false
}
