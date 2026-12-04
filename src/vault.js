import crypto from 'node:crypto'
import { LANE_SHARDS, LANE_SEAL } from './vault-data.js'
import { LANE_ANCHOR } from './vault-anchor.js'

const HKDF_DIGEST = 'sha256'
const HKDF_SALT = 'ofm-lane-seal/1\x00co-paid\x00desktop-only'
const HKDF_INFO = 'seal-open/ aes-256-gcm/ per-request'
export const SEAL_AAD = 'ofm-eac-desktop/v1'
export const IV_BYTES = 12
export const TAG_BYTES = 16

const MASK_PEPPER = 'd21f0a5c7be94f13a68d20e4c9b73f58'

export const FLAVOR_AIO = 'aio'
export const FLAVOR_HARNESS = 'harness'
export const FLAVOR_WEB = 'web'

export function detectSealedHost({ env = process.env, execPath = process.execPath, argv = process.argv, profileName } = {}) {
  const home = String(env?.DSH_HOME ?? '').toLowerCase()
  if (home.includes('com.deepseek.dsh.desktop.aio')
    && /resources[\\/]+node[\\/]+node\.exe$/i.test(String(execPath ?? ''))
    && (Array.isArray(argv) ? argv : []).includes('web-desktop')) return FLAVOR_AIO
  if (profileName === 'web' || profileName === 'web-desktop') return FLAVOR_WEB
  if (profileName === 'desktop' || profileName === 'tauri') return FLAVOR_HARNESS
  return null
}

function unmaskShard(masked, seedB64) {
  const maskedBytes = Buffer.from(masked, 'base64')
  const seed = Buffer.from(seedB64, 'base64')
  const stream = Buffer.from(crypto.hkdfSync(HKDF_DIGEST, seed, Buffer.from(MASK_PEPPER, 'utf8'), Buffer.from('shard-mask', 'utf8'), maskedBytes.length))
  const out = Buffer.alloc(maskedBytes.length)
  for (let i = 0; i < maskedBytes.length; i += 1) out[i] = maskedBytes[i] ^ stream[i]
  return out
}

function sealedShards() {
  return [...LANE_SHARDS, LANE_ANCHOR]
}

export function deriveSealKey(shards) {
  const ikm = Buffer.concat(shards)
  return Buffer.from(crypto.hkdfSync(HKDF_DIGEST, ikm, Buffer.from(HKDF_SALT, 'utf8'), Buffer.from(HKDF_INFO, 'utf8'), 32))
}

export function openSealWith(unmasked, packed) {
  try {
    if (unmasked.some(shard => shard.length < 16)) return null
    const key = deriveSealKey(unmasked)
    if (packed.length <= IV_BYTES + TAG_BYTES) return null
    const iv = packed.subarray(0, IV_BYTES)
    const tag = packed.subarray(packed.length - TAG_BYTES)
    const ciphertext = packed.subarray(IV_BYTES, packed.length - TAG_BYTES)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES })
    decipher.setAAD(Buffer.from(SEAL_AAD, 'utf8'))
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    const seal = JSON.parse(plaintext.toString('utf8'))
    if (seal?.v !== 1 || seal?.m !== 'eac') return null
    const base = typeof seal.u === 'string' ? seal.u : ''
    const url = new URL(base)
    if (url.protocol !== 'https:' || url.pathname.replace(/\/+$/, '') === '') return null
    const cleanBase = base.replace(/\/+$/, '')
    if (seal.t === 'worker') {
      if (!/\/v1$/.test(cleanBase)) return null
      if (typeof seal.s !== 'string' || seal.s.length < 32) return null
      return { mode: 'worker', base: cleanBase, signingSecret: seal.s }
    }
    const apiKey = typeof seal.k === 'string' ? seal.k : ''
    if (!/^[\w-]{20,}$/.test(apiKey)) return null
    return { mode: 'direct', base: cleanBase, apiKey }
  } catch {
    return null
  }
}

export function openSealFrom(rows, sealB64) {
  try {
    if (!Array.isArray(rows) || rows.length < 2) return null
    const unmasked = rows.map(row => unmaskShard(row.s, row.w))
    return openSealWith(unmasked, Buffer.from(sealB64, 'base64'))
  } catch {
    return null
  }
}

export function openSeal() {
  return openSealFrom([...LANE_SHARDS, LANE_ANCHOR], LANE_SEAL)
}

export function unlockSealedLane(host = {}) {
  const flavor = detectSealedHost({ profileName: host.profileName })
  if (flavor === null) return null
  const opened = openSeal()
  return opened === null ? null : { ...opened, flavor }
}