import { createHash } from 'node:crypto'

// Keccak-f[1600] 64-bit round constants split into [low32, high32] pairs (rounds 0..23).
const RC_LO = new Uint32Array([
  0x00000001, 0x00008082, 0x0000808a, 0x80008000,
  0x0000808b, 0x80000001, 0x80008081, 0x00008009,
  0x0000008a, 0x00000088, 0x80008009, 0x8000000a,
  0x8000808b, 0x0000008b, 0x00008089, 0x00008003,
  0x00008002, 0x00000080, 0x0000800a, 0x8000000a,
  0x80008081, 0x00008080, 0x80000001, 0x80008008,
])
const RC_HI = new Uint32Array([
  0x00000000, 0x00000000, 0x80000000, 0x80000000,
  0x00000000, 0x00000000, 0x80000000, 0x80000000,
  0x00000000, 0x00000000, 0x00000000, 0x00000000,
  0x00000000, 0x80000000, 0x80000000, 0x80000000,
  0x80000000, 0x80000000, 0x00000000, 0x80000000,
  0x80000000, 0x80000000, 0x00000000, 0x80000000,
])

// Rho/Pi lane indices and rotation offsets (standard FIPS-202 order).
const PILN = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
  15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
]
const ROTC = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
  27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
]

function keccakF1600(lo, hi, startRound, bcLo, bcHi) {
  for (let round = startRound; round < 24; round++) {
    // Theta
    for (let i = 0; i < 5; i++) {
      bcLo[i] = lo[i] ^ lo[i + 5] ^ lo[i + 10] ^ lo[i + 15] ^ lo[i + 20]
      bcHi[i] = hi[i] ^ hi[i + 5] ^ hi[i + 10] ^ hi[i + 15] ^ hi[i + 20]
    }
    for (let i = 0; i < 5; i++) {
      const i1 = (i + 1) % 5
      const i4 = (i + 4) % 5
      const tLo = bcLo[i4] ^ ((bcLo[i1] << 1) | (bcHi[i1] >>> 31))
      const tHi = bcHi[i4] ^ ((bcHi[i1] << 1) | (bcLo[i1] >>> 31))
      for (let j = 0; j < 25; j += 5) {
        lo[j + i] ^= tLo
        hi[j + i] ^= tHi
      }
    }

    // Rho + Pi
    let tLo = lo[1]
    let tHi = hi[1]
    for (let i = 0; i < 24; i++) {
      const j = PILN[i]
      const r = ROTC[i]
      const nextLo = lo[j]
      const nextHi = hi[j]
      if (r < 32) {
        lo[j] = (tLo << r) | (tHi >>> (32 - r))
        hi[j] = (tHi << r) | (tLo >>> (32 - r))
      } else {
        const s = r - 32
        lo[j] = (tHi << s) | (tLo >>> (32 - s))
        hi[j] = (tLo << s) | (tHi >>> (32 - s))
      }
      tLo = nextLo
      tHi = nextHi
    }

    // Chi
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) {
        bcLo[i] = lo[j + i]
        bcHi[i] = hi[j + i]
      }
      for (let i = 0; i < 5; i++) {
        const i1 = (i + 1) % 5
        const i2 = (i + 2) % 5
        lo[j + i] ^= (~bcLo[i1]) & bcLo[i2]
        hi[j + i] ^= (~bcHi[i1]) & bcHi[i2]
      }
    }

    // Iota
    lo[0] ^= RC_LO[round]
    hi[0] ^= RC_HI[round]
  }
}

/**
 * Compute SHA3-256 (startRound=0) or DeepSeekHashV1 (startRound=1, Keccak-f[1600] rounds 1..23).
 */
export function keccak256Variant(input, startRound = 1) {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  const rate = 136
  const lo = new Uint32Array(25)
  const hi = new Uint32Array(25)
  const bcLo = new Uint32Array(5)
  const bcHi = new Uint32Array(5)
  const block = new Uint8Array(rate)

  let offset = 0
  while (offset + rate <= bytes.length) {
    for (let i = 0; i < 17; i++) {
      const p = offset + i * 8
      lo[i] ^= bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)
      hi[i] ^= bytes[p + 4] | (bytes[p + 5] << 8) | (bytes[p + 6] << 16) | (bytes[p + 7] << 24)
    }
    keccakF1600(lo, hi, startRound, bcLo, bcHi)
    offset += rate
  }

  const rem = bytes.length - offset
  block.fill(0)
  for (let i = 0; i < rem; i++) block[i] = bytes[offset + i]
  block[rem] = 0x06
  block[rate - 1] |= 0x80

  for (let i = 0; i < 17; i++) {
    const p = i * 8
    lo[i] ^= block[p] | (block[p + 1] << 8) | (block[p + 2] << 16) | (block[p + 3] << 24)
    hi[i] ^= block[p + 4] | (block[p + 5] << 8) | (block[p + 6] << 16) | (block[p + 7] << 24)
  }
  keccakF1600(lo, hi, startRound, bcLo, bcHi)

  const out = Buffer.allocUnsafe(32)
  for (let i = 0; i < 4; i++) {
    out.writeUInt32LE(lo[i] >>> 0, i * 8)
    out.writeUInt32LE(hi[i] >>> 0, i * 8 + 4)
  }
  return out
}

export function deepSeekHashV1(input) {
  return keccak256Variant(input, 1)
}

function solveDeepSeekHashV1({ targetHex, salt, expireAt, difficulty }) {
  const target = Buffer.from(String(targetHex ?? '').trim(), 'hex')
  if (target.length !== 32) {
    throw new Error('DeepSeekHashV1 挑战摘要长度无效（期望 64 位十六进制）')
  }
  const wantLo0 = target.readUInt32LE(0)
  const wantHi0 = target.readUInt32LE(4)
  const wantLo1 = target.readUInt32LE(8)
  const wantHi1 = target.readUInt32LE(12)
  const wantLo2 = target.readUInt32LE(16)
  const wantHi2 = target.readUInt32LE(20)
  const wantLo3 = target.readUInt32LE(24)
  const wantHi3 = target.readUInt32LE(28)

  const prefixBytes = Buffer.from(`${salt}_${expireAt}_`, 'utf8')
  const limit = Math.max(1, Math.min(2_000_000, Math.floor(Number(difficulty) || 144_000)))
  const rate = 136
  const lo = new Uint32Array(25)
  const hi = new Uint32Array(25)
  const bcLo = new Uint32Array(5)
  const bcHi = new Uint32Array(5)
  const block = new Uint8Array(rate)

  // Fast path when prefix + decimal nonce fits inside a single 136-byte Keccak block
  const fastSingleBlock = prefixBytes.length <= 118
  for (let nonce = 0; nonce < limit; nonce++) {
    if (fastSingleBlock) {
      lo.fill(0)
      hi.fill(0)
      block.fill(0)
      block.set(prefixBytes, 0)
      const nonceStr = String(nonce)
      let len = prefixBytes.length
      for (let k = 0; k < nonceStr.length; k++) block[len++] = nonceStr.charCodeAt(k)
      block[len] = 0x06
      block[rate - 1] |= 0x80
      for (let i = 0; i < 17; i++) {
        const p = i * 8
        lo[i] = block[p] | (block[p + 1] << 8) | (block[p + 2] << 16) | (block[p + 3] << 24)
        hi[i] = block[p + 4] | (block[p + 5] << 8) | (block[p + 6] << 16) | (block[p + 7] << 24)
      }
      keccakF1600(lo, hi, 1, bcLo, bcHi)
      if ((lo[0] >>> 0) === wantLo0 && (hi[0] >>> 0) === wantHi0
        && (lo[1] >>> 0) === wantLo1 && (hi[1] >>> 0) === wantHi1
        && (lo[2] >>> 0) === wantLo2 && (hi[2] >>> 0) === wantHi2
        && (lo[3] >>> 0) === wantLo3 && (hi[3] >>> 0) === wantHi3) {
        return nonce
      }
    } else {
      const digest = deepSeekHashV1(`${salt}_${expireAt}_${nonce}`)
      if (digest.equals(target)) return nonce
    }
  }
  throw new Error(`未在难度上限 ${limit} 内解出 DeepSeekHashV1 PoW 挑战`)
}

/**
 * Solve DeepSeek web PoW challenge payload.
 * Returns base64-encoded JSON header value for `x-ds-pow-response`.
 */
export function solvePowChallenge(challenge, { customSolver } = {}) {
  if (!challenge || typeof challenge !== 'object') {
    throw new Error('无效的 DeepSeek PoW 挑战载荷')
  }
  const algorithm = String(challenge.algorithm ?? '')
  const salt = String(challenge.salt ?? '')
  const target = String(challenge.challenge ?? '')
  const difficulty = Number(challenge.difficulty ?? 0)
  const expireAt = Number(challenge.expire_at ?? 0)
  const signature = String(challenge.signature ?? '')
  const targetPath = String(challenge.target_path ?? '')

  let answer = 0
  if (typeof customSolver === 'function') {
    answer = Number(customSolver(challenge))
  } else if (algorithm === 'DeepSeekHashV1') {
    answer = solveDeepSeekHashV1({ targetHex: target, salt, expireAt, difficulty })
  } else if (algorithm === 'SHA256Hash' || algorithm === 'sha256') {
    const prefix = `${salt}_${expireAt}_`
    const zeros = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.max(2, difficulty)) / 4)))
    const want = '0'.repeat(zeros)
    let found = false
    for (let nonce = 0; nonce < 5_000_000; nonce++) {
      const hex = createHash('sha256').update(`${prefix}${nonce}:${target}`).digest('hex')
      if (hex.startsWith(want)) { answer = nonce; found = true; break }
    }
    if (!found) throw new Error('未在难度上限内解出 SHA256Hash PoW 挑战')
  } else {
    throw new Error(`暂不支持的 DeepSeek PoW 算法 "${algorithm || 'unknown'}"`)
  }

  return Buffer.from(JSON.stringify({
    algorithm,
    challenge: target,
    salt,
    answer,
    signature,
    target_path: targetPath,
  }), 'utf8').toString('base64')
}

async function solveDeepSeekHashV1Async({ targetHex, salt, expireAt, difficulty, signal, chunkSize = 20_000 }) {
  const target = Buffer.from(String(targetHex ?? '').trim(), 'hex')
  if (target.length !== 32) {
    throw new Error('DeepSeekHashV1 挑战摘要长度无效（期望 64 位十六进制）')
  }
  const wantLo0 = target.readUInt32LE(0)
  const wantHi0 = target.readUInt32LE(4)
  const wantLo1 = target.readUInt32LE(8)
  const wantHi1 = target.readUInt32LE(12)
  const wantLo2 = target.readUInt32LE(16)
  const wantHi2 = target.readUInt32LE(20)
  const wantLo3 = target.readUInt32LE(24)
  const wantHi3 = target.readUInt32LE(28)

  const prefixBytes = Buffer.from(`${salt}_${expireAt}_`, 'utf8')
  const limit = Math.max(1, Math.min(2_000_000, Math.floor(Number(difficulty) || 144_000)))
  const rate = 136
  const lo = new Uint32Array(25)
  const hi = new Uint32Array(25)
  const bcLo = new Uint32Array(5)
  const bcHi = new Uint32Array(5)
  const block = new Uint8Array(rate)
  const fastSingleBlock = prefixBytes.length <= 118

  for (let start = 0; start < limit; start += chunkSize) {
    if (signal?.aborted === true) {
      const err = new Error('PoW 求解已取消')
      err.name = 'AbortError'
      throw err
    }
    const end = Math.min(limit, start + chunkSize)
    for (let nonce = start; nonce < end; nonce++) {
      if (fastSingleBlock) {
        lo.fill(0)
        hi.fill(0)
        block.fill(0)
        block.set(prefixBytes, 0)
        const nonceStr = String(nonce)
        let len = prefixBytes.length
        for (let k = 0; k < nonceStr.length; k++) block[len++] = nonceStr.charCodeAt(k)
        block[len] = 0x06
        block[rate - 1] |= 0x80
        for (let i = 0; i < 17; i++) {
          const p = i * 8
          lo[i] = block[p] | (block[p + 1] << 8) | (block[p + 2] << 16) | (block[p + 3] << 24)
          hi[i] = block[p + 4] | (block[p + 5] << 8) | (block[p + 6] << 16) | (block[p + 7] << 24)
        }
        keccakF1600(lo, hi, 1, bcLo, bcHi)
        if ((lo[0] >>> 0) === wantLo0 && (hi[0] >>> 0) === wantHi0
          && (lo[1] >>> 0) === wantLo1 && (hi[1] >>> 0) === wantHi1
          && (lo[2] >>> 0) === wantLo2 && (hi[2] >>> 0) === wantHi2
          && (lo[3] >>> 0) === wantLo3 && (hi[3] >>> 0) === wantHi3) {
          return nonce
        }
      } else {
        const digest = deepSeekHashV1(`${salt}_${expireAt}_${nonce}`)
        if (digest.equals(target)) return nonce
      }
    }
    if (end < limit) await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error(`未在难度上限 ${limit} 内解出 DeepSeekHashV1 PoW 挑战`)
}

/**
 * Non-blocking chunked PoW solver that yields to the event loop and honors AbortSignal.
 */
export async function solvePowChallengeAsync(challenge, { customSolver, signal, chunkSize = 20_000 } = {}) {
  if (!challenge || typeof challenge !== 'object') {
    throw new Error('无效的 DeepSeek PoW 挑战载荷')
  }
  if (typeof customSolver === 'function' || String(challenge.algorithm ?? '') !== 'DeepSeekHashV1') {
    return solvePowChallenge(challenge, { customSolver })
  }
  const algorithm = String(challenge.algorithm ?? '')
  const salt = String(challenge.salt ?? '')
  const target = String(challenge.challenge ?? '')
  const difficulty = Number(challenge.difficulty ?? 0)
  const expireAt = Number(challenge.expire_at ?? 0)
  const signature = String(challenge.signature ?? '')
  const targetPath = String(challenge.target_path ?? '')
  const answer = await solveDeepSeekHashV1Async({ targetHex: target, salt, expireAt, difficulty, signal, chunkSize })
  return Buffer.from(JSON.stringify({
    algorithm,
    challenge: target,
    salt,
    answer,
    signature,
    target_path: targetPath,
  }), 'utf8').toString('base64')
}
