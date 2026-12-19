#!/usr/bin/env node
// CodeArts（华为云）STS 令牌续期。
//
// 背景：渠道包只在 401 时触发续期，而华为这里过期返回的是
// 400 + APIG.0602 "the security token has expired"，于是凭据过了
// expires_at 之后就再也没人去换，所有 codearts 模型开始"操作失败"。
// 这个脚本按 expires_at 判断，提前把 access_key_id / secret_access_key /
// security_token / refresh_token 一整套换新，按行写回 .credentials.yaml。
//
// 用法：
//   node scripts/codearts-refresh.mjs                 # 只续期将要过期的（提前 30 分钟）
//   node scripts/codearts-refresh.mjs --force         # 强制续期全部 codearts 账号
//   node scripts/codearts-refresh.mjs --dry           # 只看状态，不联网不写盘
//   node scripts/codearts-refresh.mjs --file <path>   # 指定凭据文件（默认 ~/.dsh/.credentials.yaml）
//
// 依赖：只用 node 内置模块。ES256 签名自己拼（不依赖 jose）。

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, copyFileSync, unlinkSync, statSync, linkSync, mkdirSync } from 'node:fs';
import { createPrivateKey, sign as cryptoSign, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STS_TOKEN_ENDPOINT = 'https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens';
const CLIENT_ID = 'codearts-agent';
const GRANT_REFRESH_TOKEN = 'refresh_token';
const TIMEOUT_MS = 20000;
const EARLY_MS = 30 * 60 * 1000; // 提前 30 分钟续，别等真的过期

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const dry = argv.includes('--dry');
const fileArg = argv.indexOf('--file');
const credPath = fileArg >= 0 && argv[fileArg + 1]
  ? argv[fileArg + 1]
  : join(homedir(), '.dsh', '.credentials.yaml');

const REF_LINE_RE = /^(\s{2})(CODEARTS_[A-Z0-9_]+):\s*'(.*)'\s*$/;

const b64url = (buf) => Buffer.from(buf).toString('base64url');

// node 的 ECDSA 签名是 DER，JWS 要 R||S 定长拼接。
function derToJose(der, size = 32) {
  let off = 0;
  if (der[off++] !== 0x30) throw new Error('bad DER');
  if (der[off] & 0x80) off += 1 + (der[off] & 0x7f); else off += 1;
  const readInt = () => {
    if (der[off++] !== 0x02) throw new Error('bad DER int');
    let len = der[off++];
    let start = off;
    if (len & 0x80) {
      const n = len & 0x7f;
      len = 0;
      for (let i = 0; i < n; i++) len = (len << 8) | der[off++];
      start = off;
    }
    let end = start + len;
    while (end - start > size) start++;
    const out = Buffer.alloc(size);
    der.copy(out, size - (end - start), start, end);
    off = end;
    return out;
  };
  const r = readInt();
  const s = readInt();
  return Buffer.concat([r, s]);
}

function signDpop(jwk, htm, htu) {
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  const header = { alg: 'ES256', typ: 'dpop+jwt', jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } };
  const payload = { htm, htu, iat: Math.floor(Date.now() / 1000), jti: randomBytes(32).toString('hex') };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const der = cryptoSign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'der' });
  return `${signingInput}.${b64url(derToJose(der))}`;
}

async function refreshCredential(cred) {
  const dpop = signDpop(cred.dpop_private_key_jwk, 'POST', STS_TOKEN_ENDPOINT);
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    code_verifier: cred.code_verifier,
    grant_type: GRANT_REFRESH_TOKEN,
    refresh_token: cred.refresh_token,
  }).toString();
  const res = await fetch(STS_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { DPoP: dpop, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data?.credentials) {
    const msg = `STS ${res.status}${data ? ' ' + JSON.stringify(data) : ''}`;
    const err = new Error(msg);
    const code = String(data?.error_code ?? '');
    const tokenUsed = res.status === 400 && (code === 'STS5.1806' || /has been used|invalid refresh token/i.test(String(data?.error_msg ?? data?.error ?? '')));
    err.tokenUsed = tokenUsed;
    err.terminal = !tokenUsed && (data?.error === 'invalid_grant' || code.includes('ExpiredRefreshToken'));
    throw err;
  }
  return {
    access_key_id: data.credentials.access_key_id ?? '',
    secret_access_key: data.credentials.secret_access_key ?? '',
    security_token: data.credentials.security_token ?? '',
    expires_at: data.credentials.expiration ?? '',
    refresh_token: data.refresh_token,
    code_verifier: cred.code_verifier,
    dpop_private_key_jwk: cred.dpop_private_key_jwk,
  };
}

const rows = [];
let changed = 0;
// 与插件里的 sweeper 共用同一份只供一个写入方的约定：同一 credentialRef 靠跨进程文件锁互斥，
// 进锁后必须重读文件里最新的那一份；拿不到锁就跳过这个账号（下轮再来），绝不拿旧 refresh_token 去撞。
const LOCK_STALE_MS = 90_000;
const LOCK_WAIT_MS = 8_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function lockPathOf(ref) {
  const safe = String(ref || 'default').replace(/[^A-Za-z0-9_.-]/g, '_');
  return join(homedir(), '.dsh', 'channel-pack', 'locks', `codearts-${safe}.lock`);
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid || process.platform === 'win32') return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}
async function withLock(ref, fn) {
  const lockPath = lockPathOf(ref);
  try { mkdirSync(join(homedir(), '.dsh', 'channel-pack', 'locks'), { recursive: true }); } catch {}
  const deadline = Date.now() + LOCK_WAIT_MS;
  let payload;
  for (;;) {
    payload = { pid: process.pid, at: Date.now(), nonce: randomBytes(8).toString('hex') };
    const temp = lockPath + '.' + process.pid + '.' + payload.nonce + '.tmp';
    let acquired = false;
    try {
      writeFileSync(temp, JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
      linkSync(temp, lockPath);
      acquired = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') { try { unlinkSync(temp); } catch {} return undefined; }
    } finally {
      try { unlinkSync(temp); } catch {}
    }
    if (acquired) break;
    let held;
    try { held = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { held = undefined; }
    if (held === undefined) {
      let age = Infinity;
      try { age = Date.now() - statSync(lockPath).mtimeMs; } catch { age = Infinity; }
      if (age >= 1500) { try { unlinkSync(lockPath); } catch {} continue; }
      if (Date.now() >= deadline) return undefined;
      await sleep(50 + Math.floor(Math.random() * 50));
      continue;
    }
    if (Date.now() - held.at > LOCK_STALE_MS || !pidAlive(held.pid)) {
      try {
        const again = JSON.parse(readFileSync(lockPath, 'utf8'));
        if (again.pid === held.pid && again.at === held.at && again.nonce === held.nonce) unlinkSync(lockPath);
      } catch {}
      continue;
    }
    if (Date.now() >= deadline) return undefined;
    await sleep(50 + Math.floor(Math.random() * 50));
  }
  try { return await fn(); }
  finally {
    try {
      const now = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (now.pid === payload.pid && now.nonce === payload.nonce) unlinkSync(lockPath);
    } catch {}
  }
}
function lineFor(ref, cred) {
  const indent = '  ';
  return `${indent}${ref}: '${JSON.stringify(cred)}'`;
}

const originalLines = readFileSync(credPath, 'utf8').split('\n');

for (const line of originalLines) {
  const m = REF_LINE_RE.exec(line);
  if (!m) continue;
  const [, , ref, raw] = m;
  let cred;
  try { cred = JSON.parse(raw); } catch { continue; }
  const exp = cred.expires_at ? Date.parse(cred.expires_at) : NaN;
  const left = Number.isFinite(exp) ? exp - Date.now() : NaN;
  const row = { ref, expiresAt: cred.expires_at ?? null, minutesLeft: Number.isFinite(left) ? Math.round(left / 60000) : null };
  rows.push(row);

  const ready = Boolean(cred.refresh_token && cred.code_verifier && cred.dpop_private_key_jwk);
  if (dry) { row.action = ready ? 'would-check' : 'no-refresh-material'; continue; }
  if (!ready) { row.action = 'no-refresh-material'; continue; }
  if (!force && Number.isFinite(left) && left > EARLY_MS) { row.action = 'fresh'; continue; }

  try {
    await withLock(ref, async () => {
      // 锁内重读最新值：别的进程（插件 sweeper）可能刚轮换过，拿到新值就采纳，不再用旧 token。
      const freshText = readFileSync(credPath, 'utf8');
      const freshLine = freshText.split('\n').find((l) => l.startsWith(`  ${ref}: '`));
      const fresh = freshLine ? (() => { try { return JSON.parse(REF_LINE_RE.exec(freshLine)[3]); } catch { return null; } })() : null;
      if (fresh && fresh.refresh_token && fresh.refresh_token !== cred.refresh_token) {
        row.action = 'refreshed-externally';
        row.newExpiresAt = fresh.expires_at ?? null;
        return;
      }
      const next = await refreshCredential(fresh ?? cred);
      row.action = 'refreshed';
      row.newExpiresAt = next.expires_at;
      row.akChanged = next.access_key_id !== (fresh ?? cred).access_key_id;
      // 只改这一行，保留文件其余内容（注释、缩进、其它账号）不动。
      const latestLines = readFileSync(credPath, 'utf8').split('\n');
      const idx = latestLines.findIndex((l) => l.startsWith(`  ${ref}: '`));
      if (idx >= 0) latestLines[idx] = lineFor(ref, next);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      copyFileSync(credPath, `${credPath}.bak-codearts-${stamp}`);
      writeFileSync(credPath, latestLines.join('\n'));
      changed++;
    });
  } catch (err) {
    row.action = 'failed';
    row.error = String(err.message).slice(0, 300);
    row.terminal = Boolean(err.terminal);
    if (err?.tokenUsed) {
      await sleep(300);
      const again = readFileSync(credPath, 'utf8').split('\n').find((l) => l.startsWith(`  ${ref}: '`));
      let adopted = null;
      try { adopted = again ? JSON.parse(REF_LINE_RE.exec(again)[3]) : null; } catch {}
      if (adopted && adopted.refresh_token && adopted.refresh_token !== cred.refresh_token) {
        row.action = 'refreshed-externally';
        row.newExpiresAt = adopted.expires_at ?? null;
        row.terminal = false;
        delete row.error;
      }
    }
  }
}

console.log(JSON.stringify({ file: credPath, dry, force, refreshed: changed, accounts: rows }, null, 2));
process.exit(rows.some((r) => r.action === 'failed') ? 1 : 0);
