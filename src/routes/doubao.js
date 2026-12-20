import { readJson } from '../app/helpers.js'
import { dispatchRoutes, errPayload, errorText } from './helpers.js'

const ROUTES = {
  'GET /doubao/status': ({ url, deps }) => deps.doubao.status({ force: url.searchParams.get('refresh') === '1' }),
  'POST /doubao/accounts': {
    body: true,
    status: 400,
    formatError: error => errPayload(error, { code: String(error?.code ?? '') }),
    fn: ({ deps }, body) => deps.doubao.addAccount({ cookie: body?.cookie, name: body?.name }),
  },
  'POST /doubao/refresh': {
    body: true,
    fn: ({ deps }, body) => deps.doubao.refresh({
      id: typeof body?.id === 'string' ? body.id : '',
      part: ['probe', 'quota', 'models'].includes(body?.part) ? body.part : 'all',
      force: body?.force === true,
    }),
  },
  'POST /doubao/models/toggle': {
    body: true,
    fn: async ({ deps }, body) => {
      const disabled = body?.disabled !== false
      let ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string') : []
      if (body?.all === true) {
        const rows = await deps.doubao.status()
        const set = new Set()
        for (const account of rows.accounts) for (const model of account.modelList ?? []) set.add(model.id)
        ids = [...set]
      }
      return deps.doubao.setModelsDisabled({ ids, disabled })
    },
  },
  'POST /doubao/degrade': {
    body: true,
    fn: ({ deps }, body) => deps.doubao.degrade({
      id: typeof body?.id === 'string' ? body.id : '',
      modelId: typeof body?.modelId === 'string' && body.modelId !== '' ? body.modelId : '0',
    }),
  },
  'POST /doubao/login': async ({ deps }) => {
    let direct = { created: 0, skipped: 0, accounts: [], error: '' }
    try {
      direct = await deps.doubao.importFromBrowser()
    } catch (error) {
      deps.logger?.warn?.(`get-it-for-free: 豆包直读本机浏览器失败（${error?.message ?? error}）`)
    }
    if (Number(direct.created) > 0) {
      return deps.doubao.login.remember(direct) ?? {
        status: 'done', at: Date.now(), account: direct.accounts[0] ?? null, error: null,
        browser: '', steps: [], accounts: direct.accounts, created: direct.created, skipped: direct.skipped,
      }
    }
    const started = await deps.doubao.login.start()
    return {
      ...started, browser: '', note: '本机浏览器没有豆包登录态，将打开新窗口登录', skipped: Number(direct.skipped) || 0,
    }
  },
}

export async function handleDoubaoRoutes(ctx) {
  const { req, routePath, method, send, deps } = ctx
  if (!routePath.startsWith('/doubao/')) return false
  if (method === 'GET' && routePath === '/doubao/login') { send(200, deps.doubao.login.status()); return true }
  if (method === 'POST' && routePath === '/doubao/login/cancel') { send(200, deps.doubao.login.cancel()); return true }
  if (method === 'POST' && (routePath === '/doubao/accounts/remove' || routePath === '/doubao/accounts/update' || routePath === '/doubao/chat')) {
    const isRemove = routePath === '/doubao/accounts/remove'
    const isUpdate = routePath === '/doubao/accounts/update'
    try {
      const body = await readJson(req)
      if ((isRemove || isUpdate) && (typeof body?.id !== 'string' || body.id === '')) {
        send(400, { error: isRemove ? 'id required' : 'id is required' }); return true
      }
      if (!isRemove && !isUpdate && (typeof body?.prompt !== 'string' || body.prompt === '')) {
        send(400, { error: 'prompt is required' }); return true
      }
      if (isRemove) send(200, await deps.doubao.removeAccount(body.id))
      else if (isUpdate) send(200, await deps.doubao.updateAccount(body.id, typeof body?.enabled === 'boolean' ? { enabled: body.enabled } : {}))
      else send(200, await deps.doubao.talk(typeof body?.id === 'string' ? body.id : '', {
        prompt: body.prompt,
        modelId: typeof body?.modelId === 'string' && body.modelId !== '' ? body.modelId : '0',
        reasoningLevel: Number(body?.reasoningLevel) || 0,
        taskMode: body?.taskMode === true,
        conversationId: typeof body?.conversationId === 'string' ? body.conversationId : '',
      }))
    } catch (error) {
      send(isRemove ? 400 : 500, { error: errorText(error) })
    }
    return true
  }
  return dispatchRoutes(ctx, ROUTES)
}
