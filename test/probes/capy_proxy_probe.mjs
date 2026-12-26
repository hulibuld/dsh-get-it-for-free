/**
 * M1 P0 Probe: Verify Capy isolated mihomo + 3-stage node screening on a real subscription.
 * Usage:
 *   CAPY_SUB_URL="https://..." CAPY_MIHOMO_PATH="/path/to/mihomo" node test/probes/capy_proxy_probe.mjs
 */
import { createCapyProxyManager } from '../../src/capy/proxy.js'

const url = String(process.env.CAPY_SUB_URL ?? '').trim()
const mihomoPath = String(process.env.CAPY_MIHOMO_PATH ?? '').trim()
if (!url) {
  console.error('Set CAPY_SUB_URL (or CAPY_SINGLE_PROXY) to run this live probe.')
  process.exit(2)
}

const proxy = createCapyProxyManager()
try {
  await proxy.configure({ mode: 'subscription', url, mihomoPath })
  const res = await proxy.testEgress()
  console.log(JSON.stringify(res, null, 2))
} finally {
  await proxy.dispose()
}
