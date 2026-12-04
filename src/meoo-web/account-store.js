// 向后兼容：读到旧格式（没有 accounts 字段、但顶层有 cookie/token）时，把那份

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { resolveDshHome } from '../store.js'

export const STORE_VERSION = 2

export const ACCOUNT_SOURCES = ['browser', 'user', 'cli']

export function storePath() {
  return path.join(resolveDshHome(), 'get-it-for-free', 'meoo-web.json')
}

export function mintAccountId() {
  return 'mw-' + crypto.randomBytes(4).toString('hex')
}

export function nicknameOf(row, fallback = '秒悟') {
  const direct = typeof row?.nickname === 'string' ? row.nickname.trim() : ''
  if (direct !== '') return direct.slice(0, 64)
  const user = row?.user ?? {}
  for (const candidate of [user.username, user.nickname, user.name, user.phone, user.email]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim().slice(0, 64)
  }
  return fallback
}

export function sessionIdOf(cookieHeader) {
  const text = typeof cookieHeader === 'string' ? cookieHeader : ''
  if (text === '') return ''
  for (const part of text.split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    if (part.slice(0, at).trim() !== 'oneday_sid') continue
    return part.slice(at + 1).trim()
  }
  return ''
}

export function normalizeAccount(row) {
  if (row === null || typeof row !== 'object') return null
  const cookie = typeof row.cookie === 'string' ? row.cookie.trim() : ''
  const token = typeof row.token === 'string' ? row.token.trim() : ''
  if (cookie === '' && token === '') return null
  const id = typeof row.id === 'string' && row.id.trim() !== '' ? row.id.trim() : mintAccountId()
  const source = ACCOUNT_SOURCES.includes(row.source) ? row.source : 'user'
  return {
    id,
    nickname: nicknameOf(row, '秒悟 ' + id),
    cookie,
    token,
    source,
    user: row.user !== null && typeof row.user === 'object' ? row.user : null,
    enabled: row.enabled !== false,
    addedAt: Number(row.addedAt) || Date.now(),
    lastUsedAt: Number(row.lastUsedAt) || 0,
    userId: typeof row.userId === 'string' ? row.userId.trim() : '',
// 失效标记：只有授权类失败（401/NEED_LOGIN）才置位，卡片据此标红。
    dead: row.dead === true,
    deadReason: typeof row.deadReason === 'string' ? row.deadReason.trim().slice(0, 160) : '',
  }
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

export function readStore(file = storePath()) {
  let parsed = null
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    parsed = null
  }
  const version = Number(parsed?.version) || 1
  const hasAccountsField = Array.isArray(parsed?.accounts)
  if (version >= STORE_VERSION || hasAccountsField) {
    const accounts = hasAccountsField ? parsed.accounts.map(normalizeAccount).filter(row => row !== null) : []
    return {
      version: STORE_VERSION,
      accounts,
      activeAccountId: pickActiveId(accounts, parsed?.activeAccountId),
      migrated: false,
    }
  }
  const legacy = normalizeAccount({
    id: 'meoo-web',
    cookie: parsed?.cookie,
    token: parsed?.token,
    source: parsed?.source === 'browser' ? 'browser' : 'user',
    addedAt: Number(parsed?.savedAt) || Date.now(),
    enabled: true,
  })
  const accounts = legacy === null ? [] : [legacy]
  return {
    version: STORE_VERSION,
    accounts,
    activeAccountId: legacy === null ? '' : legacy.id,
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
    updatedAt: Date.now(),
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
    try { fs.chmodSync(file, 0o600) } catch { /* 非 POSIX 文件系统不管权限 */ }
    return { ok: true, store: next }
  } catch {
    return { ok: false, store: next }
  }
}

export function loadStore(file = storePath()) {
  const store = readStore(file)
  if (store.migrated !== true) return store
  if (store.accounts.length === 0) return store
  const written = writeStore(store, file)
  return { ...(written.ok ? written.store : store), migrated: true }
}

export function accountSecret(account) {
  if (account === null || account === undefined) return null
  const source = ACCOUNT_SOURCES.includes(account.source) ? account.source : 'user'
  if (typeof account.cookie === 'string' && account.cookie.trim() !== '') {
    return { kind: 'cookie', value: account.cookie.trim(), source, accountId: account.id }
  }
  if (typeof account.token === 'string' && account.token.trim() !== '') {
    return { kind: 'token', value: account.token.trim(), source, accountId: account.id }
  }
  return null
}

export function publicAccount(account, activeAccountId) {
  return {
    id: account.id,
    nickname: account.nickname,
    enabled: account.enabled !== false,
    active: account.id === activeAccountId,
    expiresAt: 0,
    refreshable: false,
    addedAt: Number(account.addedAt) || 0,
    lastUsedAt: Number(account.lastUsedAt) || 0,
    email: typeof account.user?.email === 'string' ? account.user.email : '',
    source: ACCOUNT_SOURCES.includes(account.source) ? account.source : 'user',
    dead: account.dead === true,
    deadReason: typeof account.deadReason === 'string' ? account.deadReason : '',
    userId: typeof account.userId === 'string' ? account.userId : '',
  }
}