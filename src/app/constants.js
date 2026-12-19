import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PKG_URL = new URL('../../', import.meta.url)
export const PKG_DIR = fileURLToPath(PKG_URL)
export const ENTRY_URL = new URL('../../index.js', import.meta.url).href
export const ANNOUNCEMENT_VERSION = '2026-10-17.3'
export const MANAGED_MESSAGE = 'this installation is managed; updates are handled by the pack that installed it'

export function readPackageVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version ?? '')
  } catch {
    return ''
  }
}

export const version = readPackageVersion()

export function distributionOf(config, settings) {
  if (config?.distribution === 'managed' || settings.get().distribution === 'managed') return 'managed'
  return 'self'
}

export function sweepAppleDoubleFiles(root) {
  let removed = 0
  const walk = (dir, depth) => {
    if (depth > 6) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.name === '.DS_Store' || entry.name.startsWith('._')) {
        try {
          fs.rmSync(full, { recursive: true, force: true })
          removed += 1
        } catch {
          // 删不掉就算了，不能影响启动
        }
        continue
      }
      if (entry.isDirectory() && entry.name !== 'node_modules') walk(full, depth + 1)
    }
  }
  walk(root, 0)
  return removed
}
