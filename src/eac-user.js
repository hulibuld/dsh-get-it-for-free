import fs from 'node:fs'
import path from 'node:path'
import { resolveDshHome, DATA_DIR_NAME } from './store.js'

export const EAC_USER_FILE = 'eac-user.json'

export function eacUserPath() {
  return path.join(resolveDshHome(), DATA_DIR_NAME, EAC_USER_FILE)
}

export function readEacUser(file = eacUserPath()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return null
    const token = typeof parsed.token === 'string' ? parsed.token : ''
    if (token === '') return null
    return {
      token,
      login: typeof parsed.login === 'string' ? parsed.login : '',
      avatar: typeof parsed.avatar === 'string' ? parsed.avatar : '',
      savedAt: Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
    }
  } catch {
    return null
  }
}

export function writeEacUser({ token, login = '', avatar = '' }, file = eacUserPath()) {
  if (typeof token !== 'string' || token === '') return null
  const record = { token, login, avatar, savedAt: Date.now() }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, JSON.stringify(record, undefined, 2), { mode: 0o600 })
    fs.renameSync(temp, file)
    return record
  } catch {
    return null
  }
}

export function clearEacUser(file = eacUserPath()) {
  try {
    fs.rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}