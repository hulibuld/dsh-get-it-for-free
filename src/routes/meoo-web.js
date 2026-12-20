import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /meooweb/status': ({ deps }) => deps.meooWeb.status(),
  'POST /meooweb/login': { body: true, fn: ({ deps }, body) => deps.meooWeb.login(body?.text ?? body?.cookie ?? body?.token ?? '') },
  'GET /meooweb/accounts': ({ deps }) => deps.meooWeb.accounts(),
  'GET /meooweb/credits': ({ deps }) => deps.meooWeb.credits(),
  'POST /meooweb/accounts/create': { body: true, fn: ({ deps }, body) => deps.meooWeb.accountCreate(body?.text ?? body?.cookie ?? body?.token ?? '') },
  'POST /meooweb/accounts/use': { body: true, fn: ({ deps }, body) => deps.meooWeb.accountUse(body?.accountId) },
  'POST /meooweb/accounts/update': { body: true, fn: ({ deps }, body) => deps.meooWeb.accountUpdate(body?.accountId, body?.patch) },
  'POST /meooweb/accounts/remove': { body: true, fn: ({ deps }, body) => deps.meooWeb.accountRemove(body?.accountId) },
  'POST /meooweb/logout': ({ deps }) => deps.meooWeb.logout(),
  'GET /meooweb/models': ({ deps }) => deps.meooWeb.models(),
  'POST /meooweb/models/refresh': async ({ deps }) => {
    const rows = await deps.meooWeb.refresh({ force: true })
    return { models: rows.map(row => ({ id: row.id, name: row.name })) }
  },
  'POST /meooweb/test': ({ deps }) => deps.meooWeb.test(),
  'POST /meooweb/model/disabled': { body: true, fn: ({ deps }, body) => deps.meooWeb.setModelDisabled(body?.id ?? body?.model, body?.disabled !== false) },
  'POST /meooweb/model/all': { body: true, fn: ({ deps }, body) => deps.meooWeb.setAllModelsDisabled(body?.disabled !== false) },
  'POST /meooweb/login-window': {
    body: true,
    fn: ({ deps }, body) => deps.meooWeb.loginWindow({
      accountId: typeof body?.accountId === 'string' ? body.accountId : '',
      clear: body?.clear !== false,
    }),
  },
  'GET /meooweb/login-available': ({ deps }) => deps.meooWeb.loginWindowAvailable(),
  'GET /meooweb/apikey': ({ deps }) => deps.meooWeb['apikey.status'](),
  'POST /meooweb/apikey': { body: true, fn: ({ deps }, body) => deps.meooWeb['apikey.set'](body?.apiKey ?? body?.key ?? body?.text ?? '') },
  'POST /meooweb/apikey/auto': ({ deps }) => deps.meooWeb['apikey.auto'](),
  'POST /meooweb/apikey/clear': ({ deps }) => deps.meooWeb['apikey.clear'](),
  'GET /meooweb/daily-login': ({ deps }) => deps.meooWeb['dailyLogin.state'](),
  'POST /meooweb/daily-login': ({ deps }) => deps.meooWeb['dailyLogin.run'](),
  'POST /meooweb/daily-login/auto': { body: true, fn: ({ deps }, body) => deps.meooWeb['dailyLogin.auto'](body?.enabled !== false) },
}

export async function handleMeooWebRoutes(ctx) {
  return ctx.routePath.startsWith('/meooweb/') ? dispatchRoutes(ctx, ROUTES) : false
}
