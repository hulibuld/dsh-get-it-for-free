import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PROBES = [
  't4_sse_frames.mjs',
  't28_route_dispatch.mjs',
  't46_abort_crash_guard.mjs',
  't61_doubao_task_mode.mjs',
  't74_codearts_consume_and_transport.mjs',
  't76_codearts_prompt_and_trae_device.mjs',
  't77_buddy_images_and_trae_recovery.mjs',
  't78_codearts_refresh_race.mjs',
  't79_deveco_session_affinity.mjs',
  't80_pack_live_credentials.mjs',
  't81_trae_checkin_credit.mjs',
]

for (const probe of PROBES) {
  test(`regression probe: ${probe}`, () => {
    const file = path.join(ROOT, 'test', 'probes', probe)
    const result = spawnSync(process.execPath, [file], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    })
    assert.equal(
      result.status,
      0,
      `${probe} failed (status=${result.status}, signal=${result.signal})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    )
  })
}
