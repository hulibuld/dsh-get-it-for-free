/**
 * M1 P0 Probe: Verify Capy Cookie -> Clerk JWT -> /app/organizations -> /app/models over isolated proxy.
 * Usage:
 *   CAPY_COOKIE="..." CAPY_SINGLE_PROXY="socks5h://..." node test/probes/capy_protocol_probe.mjs
 */
import { createCapyCatalog } from '../../src/capy/catalog.js'
import { createCapyProxyManager } from '../../src/capy/proxy.js'
import { createCapySession } from '../../src/capy/session.js'

const cookie = String(process.env.CAPY_COOKIE ?? '').trim()
const proxyUrl = String(process.env.CAPY_SINGLE_PROXY ?? '').trim()
if (!cookie || !proxyUrl) {
  console.error('Set CAPY_COOKIE and CAPY_SINGLE_PROXY to run this live protocol probe.')
  process.exit(2)
}

const proxy = createCapyProxyManager()
try {
  await proxy.configure({ mode: 'single', url: proxyUrl })
  const geo = await proxy.testEgress()
  console.log('Egress check:', geo)
  if (!geo.qualified) process.exit(1)
  const session = createCapySession({ getDispatcher: () => proxy.getDispatcher() })
  const discovered = await session.discoverSession(cookie)
  session.writeStore({ cookie, ...discovered })
  const catalog = createCapyCatalog({ session, proxy })
  const models = await catalog.refresh({ force: true })
  console.log('Discovered session:', { accountName: discovered.accountName, modelsCount: models.models.length })
  console.log(models.models)
} finally {
  await proxy.dispose()
}
