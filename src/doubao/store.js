import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

const FILE_VERSION = 1

export function storePath(home) {
  return path.join(home, 'doubao.json')
}

function emptyStore() {
  return { version: FILE_VERSION, accounts: [], disabledModels: [], roster: [], rosterAt: 0, updatedAt: 0 }
}

// 上一次从上游拉到的模型目录要落盘。原因不是省一次请求，而是宿主的模型选择器
function normalizeRoster(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const row of list.slice(0, 200)) {
    if (!row || typeof row !== 'object') continue
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (id === '' || id.length > 64) continue
    out.push({
      id,
      name: typeof row.name === 'string' && row.name !== '' ? row.name : id,
      contextWindow: Number(row.contextWindow) > 0 ? Number(row.contextWindow) : 0,
      ratio: typeof row.ratio === 'string' ? row.ratio.slice(0, 16) : '',
      reasoning: normalizeReasoning(row.reasoning),
      isTaskMode: row.isTaskMode === true,
    })
  }
  return out
}

function normalizeReasoning(list) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  for (const row of list.slice(0, 8)) {
    const level = String(row?.level ?? '').trim()
    if (level === '' || level.length > 8 || seen.has(level)) continue
    seen.add(level)
    const name = typeof row?.name === 'string' ? row.name.trim().slice(0, 24) : ''
    out.push({ level, name })
  }
  return out
}

function normalizeAccount(row) {
  if (!row || typeof row !== 'object') return null
  const cookieHeader = typeof row.cookieHeader === 'string' ? row.cookieHeader.trim() : ''
  const id = typeof row.id === 'string' && row.id !== '' ? row.id : ''
  if (id === '' || cookieHeader === '') return null
  return {
    id,
    name: typeof row.name === 'string' && row.name !== '' ? row.name : `豆包 ${id}`,
    uid: typeof row.uid === 'string' ? row.uid : '',
    cookieHeader,
    savedAt: Number(row.savedAt) || 0,
    source: typeof row.source === 'string' ? row.source : 'manual',
    enabled: row.enabled !== false,
    lastCheckin: row.lastCheckin && typeof row.lastCheckin === 'object' ? row.lastCheckin : null,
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

export async function readStore(home) {
  try {
    const raw = await readFile(storePath(home), 'utf8')
    const parsed = JSON.parse(raw)
    const accounts = Array.isArray(parsed?.accounts) ? parsed.accounts.map(normalizeAccount).filter(Boolean) : []
    return {
      version: FILE_VERSION,
      accounts,
      disabledModels: normalizeDisabled(parsed?.disabledModels),
      roster: normalizeRoster(parsed?.roster),
      rosterAt: Number(parsed?.rosterAt) || 0,
      updatedAt: Number(parsed?.updatedAt) || 0,
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyStore()
    return emptyStore()
  }
}

export async function writeStore(home, store) {
  const next = {
    version: FILE_VERSION,
    accounts: (store.accounts ?? []).map(normalizeAccount).filter(Boolean),
    disabledModels: normalizeDisabled(store.disabledModels),
    roster: normalizeRoster(store.roster),
    rosterAt: Number(store.rosterAt) || 0,
    updatedAt: Date.now(),
  }
  await mkdir(home, { recursive: true })
  const target = storePath(home)
  const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  await rename(tmp, target)
  return next
}

export function parseCookieText(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') return ''
  const fromJson = /"cookie"\s*:\s*"([^"]+)"/i.exec(raw)
  const body = fromJson ? fromJson[1] : raw
  return body
    .replace(/\r?\n/g, ' ')
    .split(';')
    .map(part => part.trim())
    .filter(part => part.includes('=') && !part.toLowerCase().startsWith('cookie:'))
    .join('; ')
}