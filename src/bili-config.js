// 第三条路。我们实测过重签这条路：bili 自己的 resigner 会把 path 补成以 `/` 结尾

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SCHEME = 'sdk-hmac-sha256'

export function defaultBiliConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME !== ''
    ? env.XDG_CONFIG_HOME
    : path.join(os.homedir(), '.config')
  return path.join(base, 'billion-context', 'billion-context.json')
}

function readJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: '配置文件不是 JSON 对象', value: null }
    }
    return { ok: true, reason: '', value: parsed }
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: true, reason: 'missing', value: {} }
    return { ok: false, reason: String(error?.message ?? error).slice(0, 200), value: null }
  }
}

export function readBiliCompat({ configPath = defaultBiliConfigPath() } = {}) {
  const probe = readJson(configPath)
  if (!probe.ok) {
    return { configPath, present: false, mode: 'unknown', error: probe.reason }
  }
  const present = probe.reason !== 'missing'
  const resign = probe.value?.resign
  const scheme = resign !== null && typeof resign === 'object' ? resign[SCHEME] : undefined
  const passthrough = scheme?.passthrough === true
  const enabled = scheme?.enabled !== false
  const mode = passthrough ? 'passthrough' : enabled ? 'resign' : 'disabled'
  return { configPath, present, mode, passthrough, enabled, scheme: scheme ?? null }
}

// 让它回到自己的默认判断（有凭据就重签），少一个「我们替它决定」的地方。
export function setBiliPassthrough({ configPath = defaultBiliConfigPath(), enabled = true } = {}) {
  const probe = readJson(configPath)
  if (!probe.ok) throw Object.assign(new Error(`读不了 bili 配置：${probe.reason}`), { code: 'BAD_CONFIG' })
  const doc = probe.value
  const resign = doc.resign !== null && typeof doc.resign === 'object' && !Array.isArray(doc.resign) ? { ...doc.resign } : {}
  const scheme = resign[SCHEME] !== null && typeof resign[SCHEME] === 'object' && !Array.isArray(resign[SCHEME])
    ? { ...resign[SCHEME] }
    : {}
  if (enabled) scheme.passthrough = true
  else delete scheme.passthrough
  if (Object.keys(scheme).length === 0) delete resign[SCHEME]
  else resign[SCHEME] = scheme
  if (Object.keys(resign).length === 0) delete doc.resign
  else doc.resign = resign
  const dir = path.dirname(configPath)
  fs.mkdirSync(dir, { recursive: true })
  let backup = ''
  if (probe.reason !== 'missing') {
    backup = `${configPath}.bak-${Date.now()}`
    try { fs.copyFileSync(configPath, backup) } catch { backup = '' }
  }
  const tmp = `${configPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, configPath)
  return { ...readBiliCompat({ configPath }), backup, changed: true }
}