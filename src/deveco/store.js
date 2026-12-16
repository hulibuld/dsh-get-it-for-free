// DevEco 通道的落盘：一份凭据 + 一份模型目录缓存 + 一堆「用户关掉的模型」。
//
// 凭据里存的是长期 jwtToken（30 分钟的 access token 每次现换，不落盘）。
// 文件权限 0600：它不是加密存储，只是不交给别人读。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const FILE_MODE = 0o600

export function devecoHome(env = process.env) {
  const base = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== ''
    ? env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  return path.join(base, 'get-it-for-free')
}

function paths(env) {
  const dir = devecoHome(env)
  return {
    dir,
    credential: path.join(dir, 'deveco.json'),
    models: path.join(dir, 'deveco-models.json'),
  }
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeJson(file, value) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: FILE_MODE })
  try { fs.chmodSync(tmp, FILE_MODE) } catch { /* 有些文件系统不认 chmod，权限已经够紧 */ }
  fs.renameSync(tmp, file)
}

export function validJwt(value) {
  return typeof value === 'string' && value !== '' && value.split('.').length === 3
}

// ---------------------------------------------------------------------------
// 凭据
// ---------------------------------------------------------------------------

const EMPTY_CREDENTIAL = Object.freeze({
  jwtToken: '',
  accounts: [],
  activeId: '',
  disabledModels: [],
})

export function readCredential(env = process.env) {
  const raw = readJson(paths(env).credential)
  if (raw === null) return { ...EMPTY_CREDENTIAL }
  const accounts = Array.isArray(raw.accounts)
    ? raw.accounts.filter(row => row !== null && typeof row === 'object' && validJwt(row.jwtToken))
      .map(row => ({
        id: String(row.id ?? ''),
        jwtToken: String(row.jwtToken),
        name: String(row.name ?? ''),
        userId: String(row.userId ?? ''),
        countryCode: String(row.countryCode ?? ''),
        realName: row.realName === true,
        realNameKnown: row.realNameKnown === true,
        savedAt: Number(row.savedAt) || 0,
        enabled: row.enabled !== false,
        dead: row.dead === true,
        deadReason: typeof row.deadReason === 'string' ? row.deadReason : '',
      }))
      .filter(row => row.id !== '')
    : []
  // 老格式：只有一根 jwtToken，没有账号列表。搬成一条账号，别让登录态凭空消失。
  if (accounts.length === 0 && validJwt(raw.jwtToken)) {
    accounts.push({
      id: `deveco-${String(raw.savedAt ?? Date.now()).toString(36)}`,
      jwtToken: raw.jwtToken,
      name: String(raw.name ?? ''),
      userId: String(raw.userId ?? ''),
      countryCode: String(raw.countryCode ?? ''),
      realName: raw.realName === true,
      realNameKnown: raw.realNameKnown === true,
      savedAt: Number(raw.savedAt) || 0,
      enabled: true,
      dead: false,
      deadReason: '',
    })
  }
  const activeId = accounts.some(row => row.id === raw.activeId)
    ? String(raw.activeId)
    : (accounts.find(row => row.enabled && !row.dead)?.id ?? accounts[0]?.id ?? '')
  return {
    jwtToken: accounts.find(row => row.id === activeId)?.jwtToken ?? '',
    accounts,
    activeId,
    disabledModels: Array.isArray(raw.disabledModels)
      ? raw.disabledModels.filter(id => typeof id === 'string' && id !== '')
      : [],
  }
}

export function writeCredential(patch, env = process.env) {
  const next = { ...readCredential(env), ...patch }
  try {
    writeJson(paths(env).credential, next)
    return true
  } catch {
    return false
  }
}

export function clearCredential(env = process.env) {
  const file = paths(env).credential
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}

export function activeAccount(credential) {
  const store = credential ?? readCredential()
  return store.accounts.find(row => row.id === store.activeId) ?? null
}

export function disabledModelSet(env = process.env) {
  return new Set(readCredential(env).disabledModels)
}

// ---------------------------------------------------------------------------
// 模型目录缓存
// ---------------------------------------------------------------------------

export function readModelCache(env = process.env) {
  const raw = readJson(paths(env).models)
  if (raw === null || !Array.isArray(raw.models)) return null
  const models = raw.models
    .filter(row => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
    .map(row => ({
      id: String(row.id),
      name: String(row.name ?? row.id),
      contextWindow: Number(row.contextWindow) || 0,
      maxTokens: Number(row.maxTokens) || 0,
      vision: row.vision === true,
      reasoning: row.reasoning === true,
      efforts: Array.isArray(row.efforts) ? row.efforts.filter(level => typeof level === 'string') : [],
      defaultEffort: typeof row.defaultEffort === 'string' ? row.defaultEffort : '',
      toolCall: row.toolCall === true,
    }))
  if (models.length === 0) return null
  return { fetchedAt: Number(raw.fetchedAt) || 0, models }
}

export function writeModelCache(entry, env = process.env) {
  try {
    writeJson(paths(env).models, { fetchedAt: Date.now(), models: entry })
    return true
  } catch {
    return false
  }
}

