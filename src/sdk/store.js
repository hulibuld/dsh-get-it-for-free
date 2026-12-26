import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const DATA_DIR_NAME = 'get-it-for-free'
export const LEGACY_DATA_DIR_NAME = 'free-ride'
export const SECRET_FILE_MODE = 0o600

export function resolveDshHome(env = process.env) {
  const fromEnv = env?.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

export function resolveDataDir(env = process.env, dirName = DATA_DIR_NAME) {
  return path.join(resolveDshHome(env), dirName)
}

export function resolveDataPath(filename, env = process.env, dirName = DATA_DIR_NAME) {
  return path.join(resolveDataDir(env, dirName), filename)
}

function makeTempPath(file, suffix) {
  if (typeof suffix === 'string' && suffix !== '') return `${file}${suffix}`
  return `${file}.${process.pid}.${Date.now().toString(36)}.${randomBytes(6).toString('hex')}.tmp`
}

export function readJsonSync(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function readJsonObjectSync(file, fallback = null) {
  const parsed = readJsonSync(file, null)
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
}

export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeFileAtomicSync(file, content, options = {}) {
  const mode = options.mode ?? SECRET_FILE_MODE
  const enforceSecretMode = mode <= SECRET_FILE_MODE && options.chmod !== false
  const dirMode = options.dirMode ?? (mode <= SECRET_FILE_MODE ? 0o700 : undefined)
  const dir = path.dirname(file)
  if (dirMode !== undefined) fs.mkdirSync(dir, { recursive: true, mode: dirMode })
  else fs.mkdirSync(dir, { recursive: true })
  const temp = makeTempPath(file, options.tempSuffix)
  try {
    fs.writeFileSync(temp, content, { mode })
    if (options.chmod === true || enforceSecretMode) {
      try { fs.chmodSync(temp, mode) } catch { /* non-POSIX filesystem */ }
    }
    fs.renameSync(temp, file)
    if (options.chmodFile === true || enforceSecretMode) {
      try { fs.chmodSync(file, mode) } catch { /* non-POSIX filesystem */ }
    }
  } catch (error) {
    try { fs.rmSync(temp, { force: true }) } catch { /* ignore cleanup error */ }
    throw error
  }
}

export function writeJsonAtomicSync(file, value, options = {}) {
  const indent = options.indent === undefined ? 2 : options.indent
  const suffix = options.trailingNewline === true ? '\n' : ''
  const text = JSON.stringify(value, undefined, indent) + suffix
  writeFileAtomicSync(file, text, options)
}

export async function writeFileAtomic(file, content, options = {}) {
  const mode = options.mode ?? SECRET_FILE_MODE
  const enforceSecretMode = mode <= SECRET_FILE_MODE && options.chmod !== false
  const dirMode = options.dirMode ?? (mode <= SECRET_FILE_MODE ? 0o700 : undefined)
  const dir = path.dirname(file)
  if (dirMode !== undefined) await fsp.mkdir(dir, { recursive: true, mode: dirMode })
  else await fsp.mkdir(dir, { recursive: true })
  const temp = makeTempPath(file, options.tempSuffix)
  try {
    await fsp.writeFile(temp, content, { mode })
    if (options.chmod === true || enforceSecretMode) {
      try { await fsp.chmod(temp, mode) } catch { /* non-POSIX filesystem */ }
    }
    await fsp.rename(temp, file)
    if (options.chmodFile === true || enforceSecretMode) {
      try { await fsp.chmod(file, mode) } catch { /* non-POSIX filesystem */ }
    }
  } catch (error) {
    try { await fsp.rm(temp, { force: true }) } catch { /* ignore cleanup error */ }
    throw error
  }
}

export async function writeJsonAtomic(file, value, options = {}) {
  const indent = options.indent === undefined ? 2 : options.indent
  const suffix = options.trailingNewline === true ? '\n' : ''
  const text = JSON.stringify(value, undefined, indent) + suffix
  await writeFileAtomic(file, text, options)
}
