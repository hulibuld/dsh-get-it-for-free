// 实测确认的契约（2026-02-21 验证，HTTP 200）：

import { writeFileAtomicSync, writeJsonAtomicSync } from '../sdk/store.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QwenAuthError, ErrorCode } from './errors.js';
import { decryptV10, encryptV10, isTokenExpired, loadCredentials } from './credentials.js';

export const DEFAULT_BASE_URL = 'https://gateway.qwenwork.cn';
export const REFRESH_PATH = '/api/v1/deviceToken/refresh';
export function buildRefreshBody(refreshToken) {
  return { refresh_token: refreshToken };
}

// 解析刷新响应，保持字段名兼容（服务端用 snake_case，但做一次兜底）。
export function parseRefreshResponse(json) {
  const token = json?.device_token ?? json?.deviceToken ?? json?.token ?? null;
  if (typeof token !== 'string' || token.length === 0) {
    throw new QwenAuthError(
      ErrorCode.REFRESH_REJECTED,
      '刷新响应中未包含 device_token。',
    );
  }
  const rt = json?.refresh_token ?? json?.refreshToken ?? null;
  const expiresAtRaw = json?.expires_at ?? json?.expiresAt ?? null;
  return {
    token,
    refreshToken: typeof rt === 'string' && rt.length > 0 ? rt : null,
    expiresAt: expiresAtRaw ? toDate(expiresAtRaw) : null,
    expiresIn: typeof json?.expires_in === 'number' ? json.expires_in : null,
    createdAt: json?.created_at ? toDate(json.created_at) : null,
  };
}

function toDate(v) {
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function requestTokenRefresh(refreshToken, opts = {}) {
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    throw new QwenAuthError(
      ErrorCode.REFRESH_REJECTED,
      '凭据中没有 refresh token，无法自动续期。请重新打开 QwenWorkCN 桌面应用。',
    );
  }
  const baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
  const doFetch = opts.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw new QwenAuthError(ErrorCode.REFRESH_NETWORK, '当前运行环境没有可用的 fetch 实现。');
  }
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await doFetch(baseUrl + REFRESH_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'qoderwork/1.0.5',
      },
      body: JSON.stringify(buildRefreshBody(refreshToken)),
      signal: ac.signal,
    });
  } catch (e) {
    throw new QwenAuthError(
      ErrorCode.REFRESH_NETWORK,
      `续期请求失败（网络错误）：${e.message}`,
      { cause: e, retryable: true },
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
  }
  if (res.status === 401 || res.status === 403) {
    throw new QwenAuthError(
      ErrorCode.REFRESH_REJECTED,
      `续期请求被拒绝（HTTP ${res.status}${json?.errorCode ? `, ${json.errorCode}` : ''}）。`,
    );
  }
  if (!res.ok) {
    const detail = json?.errorCode ?? json?.errorMessage ?? text.slice(0, 200);
    if (res.status >= 400 && res.status < 500) {
      throw new QwenAuthError(
        ErrorCode.REFRESH_REJECTED,
        `续期请求被拒绝（HTTP ${res.status}）：${detail}`,
      );
    }
    throw new QwenAuthError(
      ErrorCode.REFRESH_NETWORK,
      `续期请求失败（HTTP ${res.status}）：${detail}`,
      { retryable: true },
    );
  }
  if (!json) {
    throw new QwenAuthError(ErrorCode.REFRESH_REJECTED, '续期响应不是合法 JSON。');
  }
  return parseRefreshResponse(json);
}

// @param {Buffer} masterKey 32 字节主密钥
export function persistRefreshedCredentials(creds, masterKey, refreshed, opts = {}) {
  const file = creds.sourceFile;
  if (!file) return { written: false, reason: 'no-source-file' };
  if (opts.dryRun) return { written: false, reason: 'dry-run' };
  if (creds.source === 'file') {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      raw.token = refreshed.token;
      if (refreshed.refreshToken) raw.refreshToken = refreshed.refreshToken;
      if (refreshed.expiresAt) raw.expiresAt = refreshed.expiresAt.toISOString();
      if (refreshed.refreshTokenExpiresAt) raw.refreshTokenExpiresAt = refreshed.refreshTokenExpiresAt.toISOString();
      writeJsonAtomicSync(file, raw, { mode: 0o600, indent: 2, tempSuffix: '.tmp' });
      return { written: true, file };
    } catch (e) {
      return { written: false, reason: 'file-write-failed: ' + e.message };
    }
  }
  if (!masterKey || masterKey.length !== 32) {
    return { written: false, reason: `invalid-master-key(len=${masterKey?.length ?? 0})` };
  }
  let original;
  try {
    original = JSON.parse(readDecryptedRaw(file, masterKey));
  } catch (e) {
    return { written: false, reason: `re-read-failed: ${e.message}` };
  }
  original.token = refreshed.token;
  if (refreshed.refreshToken) original.refreshToken = refreshed.refreshToken;
  if (refreshed.expiresAt) original.expiresAt = refreshed.expiresAt.toISOString();
  if (refreshed.refreshTokenExpiresAt) {
    original.refreshTokenExpiresAt = refreshed.refreshTokenExpiresAt.toISOString();
  }
  const payload = encryptV10(JSON.stringify(original), masterKey);
  try {
    writeFileAtomicSync(file, payload, { mode: 0o600, tempSuffix: '.dsh-qwen-connect.tmp' });
  } catch (e) {
    return { written: false, reason: `write-failed: ${e.message}` };
  }
  return { written: true, file };
}

function readDecryptedRaw(file, masterKey) {
  return decryptV10(fs.readFileSync(file), masterKey);
}

const REFRESH_LOCK_STALE_MS = 30_000;
const REFRESH_LOCK_WAIT_MS = 12_000;

function lockFilePath(key) {
  const safe = String(key || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  return path.join(os.tmpdir(), `dsh-qwenwork-refresh-${safe}.lock`);
}

function tryAcquireFileLock(lockPath) {
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    fs.closeSync(fd);
    return true;
  } catch (err) {
    if (err?.code !== 'EEXIST') return false;
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs > REFRESH_LOCK_STALE_MS) {
        fs.unlinkSync(lockPath);
        const fd = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
        fs.closeSync(fd);
        return true;
      }
    } catch {
    }
    return false;
  }
}

export async function withRefreshLock(lockKey, fn) {
  const lockPath = lockFilePath(lockKey);
  const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
  let acquired = false;
  while (Date.now() < deadline) {
    if (tryAcquireFileLock(lockPath)) {
      acquired = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await fn();
  } finally {
    if (acquired) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
      }
    }
  }
}

export async function getValidToken(opts = {}) {
  const creds = opts.credentials ?? loadCredentials({ appDataDir: opts.appDataDir });
  const now = opts.now ?? Date.now();
  const expired = opts.forceRefresh === true || isTokenExpired(creds, opts.skewMs ?? 60_000, now);
  if (!expired) {
    return { token: creds.token, credentials: creds, refreshed: false };
  }
  if (!creds.refreshToken) {
    throw new QwenAuthError(
      ErrorCode.TOKEN_EXPIRED_NO_REFRESH,
      `登录已过期（expiresAt=${creds.expiresAt?.toISOString() ?? 'unknown'}）且凭据中没有 refresh token。`,
    );
  }
  const lockKey = creds.sourceFile ?? creds.user?.uid ?? 'local';
  return withRefreshLock(lockKey, async () => {
    if (opts.forceRefresh !== true && opts.credentials === undefined) {
      const reloaded = loadCredentials({ appDataDir: opts.appDataDir });
      if (!isTokenExpired(reloaded, opts.skewMs ?? 60_000, Date.now())) {
        return { token: reloaded.token, credentials: reloaded, refreshed: false };
      }
    }
    const refreshed = await requestTokenRefresh(creds.refreshToken, {
      baseUrl: opts.baseUrl,
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.timeoutMs,
    });
    let warning;
// 回写轮换后的 refresh token（默认开启；失败只警告不阻断本次调用）
    if (opts.persist !== false && creds.sourceFile) {
      const res = persistRefreshedCredentials(creds, creds.masterKey, refreshed, { dryRun: opts.dryRun });
      if (!res.written && !opts.dryRun) {
        warning = `续期成功但未能回写凭据文件（${res.reason}）；请重新打开 QwenWorkCN 以同步登录态。`;
      }
    }
    const next = {
      ...creds,
      token: refreshed.token,
      refreshToken: refreshed.refreshToken ?? creds.refreshToken,
      expiresAt: refreshed.expiresAt ?? creds.expiresAt,
      sourceFile: creds.sourceFile,
    };
    if (typeof opts.onRefresh === 'function') {
      opts.onRefresh(next, refreshed);
    }
    return { token: next.token, credentials: next, refreshed: true, warning };
  });
}