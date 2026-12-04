// 顺手把 version 抬到 2 并落盘。抬过版本之后就不再回头看旧文件——否则用户把

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { readLocalCredential } from './local-credentials.js'
import { resolveDshHome } from '../store.js'

export const STORE_VERSION = 2

export const EXPIRY_SKEW_MS = 120_000

export function storePath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'qwenwork.json')
}

// （秒级数字）、device flow 结果（ISO 字符串）。**必须先归一化成 Date 再用
export function parseDate(value) {
  if (value === undefined || value === null || value === '') return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000
    const fromNumber = new Date(ms)
    return Number.isNaN(fromNumber.getTime()) ? null : fromNumber
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export function expiresAtMs(account) {
  const date = parseDate(account?.expiresAt)
  return date === null ? 0 : date.getTime()
}

export function isAccountExpired(account, skewMs = EXPIRY_SKEW_MS, now = Date.now()) {
  const at = expiresAtMs(account)
  if (at === 0) return false
  return at - skewMs <= now
}

export function mintAccountId() {
  return 'qw-' + crypto.randomBytes(4).toString('hex')
}

export function nicknameOf(row, fallback = '千问办公') {
  const direct = typeof row?.nickname === 'string' ? row.nickname.trim() : ''
  if (direct !== '') return direct.slice(0, 64)
  const user = row?.user ?? {}
  for (const candidate of [user.name, user.username, user.email]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim().slice(0, 64)
  }
  return fallback
}

export function normalizeAccount(row) {
  if (row === null || typeof row !== 'object') return null
  const token = typeof row.token === 'string' ? row.token.trim() : ''
  if (token === '') return null
  const id = typeof row.id === 'string' && row.id.trim() !== '' ? row.id.trim() : mintAccountId()
  const expires = parseDate(row.expiresAt)
  return {
    id,
    nickname: nicknameOf(row, '千问办公 ' + id),
    token,
    refreshToken: typeof row.refreshToken === 'string' ? row.refreshToken : '',
    expiresAt: expires === null ? '' : expires.toISOString(),
    user: row.user !== null && typeof row.user === 'object' ? row.user : null,
// 签名要它（COSY 的 Cosy-MachineId 必须和登录时一致），不能丢。
    loginDeviceId: typeof row.loginDeviceId === 'string' ? row.loginDeviceId : '',
    enabled: row.enabled !== false,
    addedAt: Number(row.addedAt) || Date.now(),
    lastUsedAt: Number(row.lastUsedAt) || 0,
  }
}

function normalizeDisabled(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  for (const item of list) {
    const id = typeof item === 'string' ? item.trim() : ''
    if (id !== '' && id.length <= 64) seen.add(id)
  }
  return [...seen]
}

export function pickActiveId(accounts, wanted) {
  const list = Array.isArray(accounts) ? accounts : []
  const id = typeof wanted === 'string' ? wanted.trim() : ''
  if (id !== '' && list.some(row => row.id === id && row.enabled !== false)) return id
  const first = list.find(row => row.enabled !== false)
  return first === undefined ? '' : first.id
}

export function pickUsableAccount(store) {
  const list = Array.isArray(store?.accounts) ? store.accounts : []
  const id = pickActiveId(list, store?.activeAccountId)
  if (id === '') return null
  return list.find(row => row.id === id) ?? null
}

function legacyAccount() {
  const held = readLocalCredential()
  if (held === undefined) return null
  return normalizeAccount({
    id: 'qwenwork',
    token: held.token,
    refreshToken: held.refreshToken,
    expiresAt: held.expiresAt,
    user: held.user,
    loginDeviceId: held.loginDeviceId,
    enabled: true,
    addedAt: Date.now(),
  })
}

export function readStore(file = storePath()) {
  let parsed = null
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    parsed = null
  }
  const disabledModels = normalizeDisabled(parsed?.disabledModels)
  const version = Number(parsed?.version) || 1
  const hasAccountsField = Array.isArray(parsed?.accounts)
  if (version >= STORE_VERSION || hasAccountsField) {
    const accounts = hasAccountsField ? parsed.accounts.map(normalizeAccount).filter(row => row !== null) : []
    return {
      version: STORE_VERSION,
      accounts,
      activeAccountId: pickActiveId(accounts, parsed?.activeAccountId),
      disabledModels,
      managed: true,
      migrated: false,
    }
  }
  const legacy = legacyAccount()
  const accounts = legacy === null ? [] : [legacy]
  return {
    version: STORE_VERSION,
    accounts,
    activeAccountId: legacy === null ? '' : legacy.id,
    disabledModels,
    managed: false,
    migrated: true,
  }
}

export function writeStore(store, file = storePath()) {
  const accounts = (Array.isArray(store?.accounts) ? store.accounts : [])
    .map(normalizeAccount)
    .filter(row => row !== null)
  const next = {
    version: STORE_VERSION,
    accounts,
    activeAccountId: pickActiveId(accounts, store?.activeAccountId),
    disabledModels: normalizeDisabled(store?.disabledModels),
    updatedAt: Date.now(),
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
    return { ok: true, store: next }
  } catch {
    return { ok: false, store: next }
  }
}

export function loadStore(file = storePath()) {
  const store = readStore(file)
  if (store.migrated !== true) return store
  if (store.accounts.length === 0) {
    return store
  }
  const written = writeStore(store, file)
  return { ...(written.ok ? written.store : store), managed: true, migrated: true }
}

export function accountCredential(account) {
  if (account === null || account === undefined) return undefined
  const expiresDate = parseDate(account.expiresAt)
  return {
    token: account.token,
    refreshToken: account.refreshToken,
    expiresAt: expiresDate,
    user: account.user ?? {},
    loginDeviceId: account.loginDeviceId,
    loginMethod: 'device-flow',
    source: 'account-store',
    accountId: account.id,
  }
}

export function applyRefreshed(store, accountId, refreshed) {
  const accounts = (Array.isArray(store?.accounts) ? store.accounts : []).slice()
  const index = accounts.findIndex(row => row.id === accountId)
  if (index === -1) return { store, account: null }
  const previous = accounts[index]
  const nextExpires = parseDate(refreshed?.expiresAt ?? previous.expiresAt)
  const updated = normalizeAccount({
    ...previous,
    token: typeof refreshed?.token === 'string' && refreshed.token !== '' ? refreshed.token : previous.token,
    refreshToken: typeof refreshed?.refreshToken === 'string' && refreshed.refreshToken !== ''
      ? refreshed.refreshToken
      : previous.refreshToken,
    expiresAt: nextExpires === null ? '' : nextExpires.toISOString(),
    lastUsedAt: Date.now(),
  })
  accounts[index] = updated
  return { store: { ...store, accounts }, account: updated }
}

export function publicAccount(account, activeAccountId) {
  const at = expiresAtMs(account)
  return {
    id: account.id,
    nickname: account.nickname,
    enabled: account.enabled !== false,
    active: account.id === activeAccountId,
    expiresAt: at,
    refreshable: typeof account.refreshToken === 'string' && account.refreshToken !== '',
    addedAt: Number(account.addedAt) || 0,
    lastUsedAt: Number(account.lastUsedAt) || 0,
    email: typeof account.user?.email === 'string' ? account.user.email : '',
  }
}