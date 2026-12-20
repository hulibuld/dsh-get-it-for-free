import { dispatchRoutes } from './helpers.js'

const ROUTES = {
  'GET /outlet': ({ deps }) => deps.outletStatus(),
  'GET /local-optimize': ({ deps }) => deps.localOptimize.get(),
  'POST /local-optimize': { body: true, fn: async ({ deps }, body) => ({ ok: true, localOptimize: await deps.localOptimize.set(body) }) },
  'GET /clients': ({ deps }) => deps.clients(),
  'GET /forward/key': ({ deps }) => ({ key: deps.settings.get().forwardKey ?? '' }),
  'POST /forward/rotate': ({ deps }) => ({ key: deps.rotateKey() }),
  'GET /forward/lan/key': ({ deps }) => ({ key: deps.settings.get().forwardLanKey ?? '' }),
  'POST /forward/lan/rotate': ({ deps }) => ({ key: deps.rotateLanKey() }),
  'GET /forward/lan/addresses': ({ deps }) => ({ addresses: deps.lanAddresses() }),
  'GET /egress/url': ({ deps }) => ({ url: deps.settings.get().egress?.url ?? '' }),
}

export async function handleGatewayRoutes(ctx) {
  return dispatchRoutes(ctx, ROUTES)
}
