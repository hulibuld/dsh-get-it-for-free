import fs from 'node:fs'
import { DATA_DIR_NAME, readJsonObjectSync, resolveDataPath, writeJsonAtomicSync } from './sdk/store.js'

export const EAC_USER_FILE = 'eac-user.json'

export function eacUserPath() {
  return resolveDataPath(EAC_USER_FILE, process.env, DATA_DIR_NAME)
}

export function readEacUser(file = eacUserPath()) {
  const parsed = readJsonObjectSync(file, null)
  if (parsed === null) return null
  const token = typeof parsed.token === 'string' ? parsed.token : ''
  if (token === '') return null
  return {
    token,
    login: typeof parsed.login === 'string' ? parsed.login : '',
    avatar: typeof parsed.avatar === 'string' ? parsed.avatar : '',
    savedAt: Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
  }
}

export function writeEacUser({ token, login = '', avatar = '' }, file = eacUserPath()) {
  if (typeof token !== 'string' || token === '') return null
  const record = { token, login, avatar, savedAt: Date.now() }
  try {
    writeJsonAtomicSync(file, record, { mode: 0o600, dirMode: 0o700, tempSuffix: `.${process.pid}.tmp` })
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