// `~/.dsh/qwenwork-desktop.json`（字段契约见 `login-device-flow.js` 的

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { requestTokenRefresh } from './auth.js'
import { decodeJwt, resolveCredentialPath } from './login-device-flow.js'
import { isTokenExpired } from './credentials.js'

const EXPIRY_SKEW_MS = 120_000

export function credentialPathOf(explicit) {
  return resolveCredentialPath(explicit)
}

export function readLocalCredential(explicit) {
  const file = credentialPathOf(explicit)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    const raw = JSON.parse(text)
    if (typeof raw?.token !== 'string' || raw.token === '') return undefined
    return { ...raw, file }
  } catch {
    return undefined
  }
}

function writeBack(file, previous, refreshed) {
  const next = {
    ...previous,
    token: refreshed.token,
    refreshToken: refreshed.refreshToken ?? previous.refreshToken,
    expiresAt: refreshed.expiresAt ?? previous.expiresAt,
    refreshedAt: new Date().toISOString(),
  }
  delete next.file
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 })
  } catch {
  }
  return next
}

export async function getLocalCredential(explicit) {
  const held = readLocalCredential(explicit)
  if (held === undefined) return undefined
  if (isTokenExpired(held, EXPIRY_SKEW_MS) !== true) return held
  if (typeof held.refreshToken !== 'string' || held.refreshToken === '') return held
  try {
    const refreshed = await requestTokenRefresh(held.refreshToken)
    if (typeof refreshed?.token === 'string' && refreshed.token !== '') {
      return writeBack(held.file, held, refreshed)
    }
  } catch {
  }
  return held
}

export function describeHold(credential) {
  if (credential === undefined || credential === null) return undefined
  const user = credential.user ?? {}
  let claims = {}
  try {
    claims = credential.token === undefined ? {} : decodeJwt(credential.token)
  } catch {
    claims = {}
  }
  const name = user.name ?? user.username ?? claims.username ?? claims.email ?? user.email
  const email = user.email ?? claims.email
  const text = typeof name === 'string' && name !== '' ? name : undefined
  return {
    name: text,
    email: typeof email === 'string' && email !== '' ? email : undefined,
    source: credential.source ?? 'desktop-app',
    expiresAt: credential.expiresAt ?? undefined,
  }
}

export function clearLocalCredential(explicit) {
  const file = credentialPathOf(explicit)
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}