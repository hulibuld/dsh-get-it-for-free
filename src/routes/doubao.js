import { readJson } from '../app/helpers.js'

export async function handleDoubaoRoutes(ctx) {
  const { req, url, routePath, method, send, deps } = ctx
  if (!routePath.startsWith('/doubao/')) return false
  if (method === 'GET' && routePath === '/doubao/status') {
    const force = url.searchParams.get('refresh') === '1'
    try {
      send(200, await deps.doubao.status({ force }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/accounts') {
    try {
      const body = await readJson(req)
      send(200, await deps.doubao.addAccount({ cookie: body?.cookie, name: body?.name }))
    } catch (error) {
      send(400, { error: String(error?.message ?? error).slice(0, 300), code: String(error?.code ?? '') })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/accounts/remove') {
    try {
      const body = await readJson(req)
      if (typeof body?.id !== 'string' || body.id === '') {
        send(400, { error: 'id required' })
        return true
      }
      send(200, await deps.doubao.removeAccount(body.id))
    } catch (error) {
      send(400, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/refresh') {
    try {
      const body = await readJson(req)
      const part = ['probe', 'quota', 'models'].includes(body?.part) ? body.part : 'all'
      const force = body?.force === true
      send(200, await deps.doubao.refresh({ id: typeof body?.id === 'string' ? body.id : '', part, force }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/models/toggle') {
    try {
      const body = await readJson(req)
      const disabled = body?.disabled !== false
      let ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string') : []
      if (body?.all === true) {
        const rows = await deps.doubao.status()
        const set = new Set()
        for (const account of rows.accounts) for (const model of account.modelList ?? []) set.add(model.id)
        ids = [...set]
      }
      send(200, await deps.doubao.setModelsDisabled({ ids, disabled }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/accounts/update') {
    try {
      const body = await readJson(req)
      if (typeof body?.id !== 'string' || body.id === '') {
        send(400, { error: 'id is required' })
        return true
      }
      const patch = typeof body?.enabled === 'boolean' ? { enabled: body.enabled } : {}
      send(200, await deps.doubao.updateAccount(body.id, patch))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/degrade') {
    try {
      const body = await readJson(req)
      const id = typeof body?.id === 'string' ? body.id : ''
      const modelId = typeof body?.modelId === 'string' && body.modelId !== '' ? body.modelId : '0'
      send(200, await deps.doubao.degrade({ id, modelId }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/chat') {
    try {
      const body = await readJson(req)
      if (typeof body?.prompt !== 'string' || body.prompt === '') {
        send(400, { error: 'prompt is required' })
        return true
      }
      const id = typeof body?.id === 'string' ? body.id : ''
      send(200, await deps.doubao.talk(id, {
        prompt: body.prompt,
        modelId: typeof body?.modelId === 'string' && body.modelId !== '' ? body.modelId : '0',
        reasoningLevel: Number(body?.reasoningLevel) || 0,
        taskMode: body?.taskMode === true,
        conversationId: typeof body?.conversationId === 'string' ? body.conversationId : '',
      }))
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'POST' && routePath === '/doubao/login') {
    try {
      let direct = { created: 0, skipped: 0, accounts: [], error: '' }
      try {
        direct = await deps.doubao.importFromBrowser()
      } catch (error) {
        deps.logger?.warn?.(`get-it-for-free: 豆包直读本机浏览器失败（${error?.message ?? error}）`)
      }
      if (Number(direct.created) > 0) {
        const done = deps.doubao.login.remember(direct)
        send(200, done ?? {
          status: 'done',
          at: Date.now(),
          account: direct.accounts[0] ?? null,
          error: null,
          browser: '',
          steps: [],
          accounts: direct.accounts,
          created: direct.created,
          skipped: direct.skipped,
        })
        return true
      }
      const started = await deps.doubao.login.start()
      send(200, {
        ...started,
        browser: '',
        note: '本机浏览器没有豆包登录态，将打开新窗口登录',
        skipped: Number(direct.skipped) || 0,
      })
    } catch (error) {
      send(500, { error: String(error?.message ?? error).slice(0, 300) })
    }
    return true
  }
  if (method === 'GET' && routePath === '/doubao/login') {
    send(200, deps.doubao.login.status())
    return true
  }
  if (method === 'POST' && routePath === '/doubao/login/cancel') {
    send(200, deps.doubao.login.cancel())
    return true
  }
  return false
}
