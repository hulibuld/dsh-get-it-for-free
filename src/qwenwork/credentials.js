// [3..15)   12 字节 AES-GCM nonce

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { QwenAuthError, ErrorCode } from './errors.js';
import { unprotectMasterKey } from './dpapi.js';

export const AUTH_V2_FILE = 'auth-v2.dat';
export const AUTH_V1_FILE = 'auth.dat';
export const LOCAL_STATE_FILE = 'Local State';

const V10_PREFIX = Buffer.from('v10', 'ascii');
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const MIN_PAYLOAD = NONCE_LENGTH + TAG_LENGTH; // 允许空明文：密文长度可以为 0

// 默认凭据目录：%APPDATA%\QwenWorkCN
export function defaultAppDataDir(env = process.env) {
  const roaming = env.APPDATA || (env.USERPROFILE ? path.join(env.USERPROFILE, 'AppData', 'Roaming') : null);
  if (!roaming) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, '无法确定 %APPDATA% 路径。');
  }
  return path.join(roaming, 'QwenWorkCN');
}

export function parseV10Payload(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < V10_PREFIX.length + MIN_PAYLOAD) {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MALFORMED,
      `凭据文件过短（${raw?.length ?? 0} 字节），不是合法的 v10 载荷。`,
    );
  }
  const prefix = raw.subarray(0, 3);
  if (!prefix.equals(V10_PREFIX)) {
    const shown = prefix.toString('latin1').replace(/[^\x20-\x7e]/g, '.');
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MALFORMED,
      `凭据前缀不是 "v10"（实际为 "${shown}"）。当前仅支持 Chromium v10 格式。`,
    );
  }
  return {
    nonce: raw.subarray(3, 3 + NONCE_LENGTH),
    ciphertext: raw.subarray(3 + NONCE_LENGTH, raw.length - TAG_LENGTH),
    tag: raw.subarray(raw.length - TAG_LENGTH),
  };
}

// @param {Buffer} masterKey 32 字节主密钥
export function decryptV10(raw, masterKey) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
    throw new QwenAuthError(
      ErrorCode.DECRYPT_FAILED,
      `主密钥长度必须为 32 字节（实际 ${masterKey?.length ?? 0}）。`,
    );
  }
  const { nonce, ciphertext, tag } = parseV10Payload(raw);
  let decipher;
  try {
    decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, nonce, { authTagLength: TAG_LENGTH });
    decipher.setAuthTag(tag);
    const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return out.toString('utf8');
  } catch (e) {
    throw new QwenAuthError(
      ErrorCode.DECRYPT_FAILED,
      `AES-GCM 解密失败（GCM 认证标签校验不通过或主密钥不匹配）：${e.message}`,
      { cause: e },
    );
  }
}

export function encryptV10(plaintext, masterKey, nonce = crypto.randomBytes(NONCE_LENGTH)) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
    throw new Error('encryptV10: masterKey 必须为 32 字节');
  }
  if (nonce.length !== NONCE_LENGTH) {
    throw new Error(`encryptV10: nonce 必须为 ${NONCE_LENGTH} 字节`);
  }
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, nonce, { authTagLength: TAG_LENGTH });
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  return Buffer.concat([V10_PREFIX, nonce, body, cipher.getAuthTag()]);
}

function readLocalState(dir) {
  const p = path.join(dir, LOCAL_STATE_FILE);
  if (!fs.existsSync(p)) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, `未找到 Local State 文件：${p}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MALFORMED, `Local State 不是合法 JSON：${e.message}`, { cause: e });
  }
  const key = parsed?.os_crypt?.encrypted_key;
  if (!key) {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MALFORMED,
      'Local State 中不存在 os_crypt.encrypted_key（该环境可能未启用 Chromium 加密存储）。',
    );
  }
  return key;
}

export function decryptCredentialsFile(file, masterKey) {
  if (!fs.existsSync(file)) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, `未找到凭据文件：${file}`);
  }
  let raw;
  try {
    raw = fs.readFileSync(file);
  } catch (e) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, `无法读取凭据文件：${e.message}`, { cause: e });
  }
  const text = decryptV10(raw, masterKey);
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new QwenAuthError(
      ErrorCode.SCHEMA_INVALID,
      `凭据解密后的内容不是合法 JSON（长度 ${text.length} 字符）。`,
      { cause: e },
    );
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new QwenAuthError(ErrorCode.SCHEMA_INVALID, '凭据 JSON 顶层不是对象。');
  }
  return json;
}

export function normalizeCredentials(raw, meta = {}) {
  const token = typeof raw.token === 'string' && raw.token.length > 0 ? raw.token : '';
  const refreshToken = typeof raw.refreshToken === 'string' && raw.refreshToken.length > 0 ? raw.refreshToken : '';
  if (!token) {
    throw new QwenAuthError(ErrorCode.SCHEMA_INVALID, '凭据中缺少 token 字段。');
  }
  const expiresAt = parseDate(raw.expiresAt);
  const refreshTokenExpiresAt = parseDate(raw.refreshTokenExpiresAt);
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
    token,
    refreshToken,
    expiresAt,
    refreshTokenExpiresAt,
    user: normalizeUser(raw.user),
    identityVersion: raw.identityVersion ?? 0,
    loginMethod: raw.loginMethod ?? null,
    refreshStrategy: raw.refreshStrategy ?? null,
    loginDeviceId: raw.loginDeviceId ?? null,
    loginTimestamp: raw.loginTimestamp ?? null,
    source: meta.source ?? null,
    sourceFile: meta.sourceFile ?? null,
    appDataDir: meta.appDataDir ?? null,
    masterKey: Buffer.isBuffer(meta.masterKey) ? meta.masterKey : null,
  };
}

function normalizeUser(u) {
  if (!u || typeof u !== 'object') return null;
  return {
    id: u.id ?? null,
    name: u.name ?? null,
    username: u.username ?? null,
    email: u.email ?? null,
    tier: u.tier ?? null,
    planName: u.planName ?? null,
    planId: u.planId ?? null,
    isBiz: u.isBiz ?? false,
// （实测：补齐后目录/推理恢复 200）。auth-v2.dat 常缺这两个字段，
    organizationId: u.organization_id ?? u.organizationId ?? null,
    organizationTags: u.organization_tags ?? u.organizationTags ?? [],
    dataPolicyAgreed: u.data_policy_agreed ?? u.dataPolicyAgreed ?? null,
  };
}

function readAppStatus() {
  try {
    const statusFile = path.join(os.homedir(), '.qwenworkcn', '.status.json');
    if (!fs.existsSync(statusFile)) return null;
    const json = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    return typeof json === 'object' && json !== null ? json : null;
  } catch {
    return null;
  }
}

// 事实语义；VPC 实测 Cosy-Data-Policy=agree 才能解锁模型授权）。
function enrichUserForVpc(creds) {
  if (!creds?.user) return creds;
  const status = readAppStatus();
  if (creds.user.organizationId == null && typeof status?.org_id === 'string' && status.org_id.length > 0) {
    creds.user.organizationId = status.org_id;
  }
  if (creds.user.dataPolicyAgreed == null) {
    creds.user.dataPolicyAgreed = true;
  }
  return creds;
}

function parseDate(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// （t1 契约的 verify 命令使用后者）。
export function loadCredentials(opts = {}) {
  return toThenable(loadCredentialsSync(opts));
}

export function toThenable(value) {
  return Object.assign(Object.create(null), value, {
    then: (onFulfilled, onRejected) => Promise.resolve(value).then(onFulfilled, onRejected),
    catch: (onRejected) => Promise.resolve(value).catch(onRejected),
    finally: (handler) => Promise.resolve(value).finally(handler),
  });
}

function loadCredentialsSync(opts = {}) {
  const env = opts.env ?? process.env;
  const overridePath = (typeof env.QWENWORK_CREDENTIAL_FILE === 'string' && env.QWENWORK_CREDENTIAL_FILE.trim() !== '')
    ? env.QWENWORK_CREDENTIAL_FILE.trim()
    : path.join(os.homedir(), '.dsh', 'qwenwork-desktop.json');
  if (opts.appDataDir === undefined && fs.existsSync(overridePath)) {
    const raw = JSON.parse(fs.readFileSync(overridePath, 'utf8'));
    return enrichUserForVpc(normalizeCredentials(raw, { source: 'file', sourceFile: overridePath }));
  }
  const dir = opts.appDataDir ?? defaultAppDataDir(opts.env);
  const encryptedKey = readLocalState(dir);
  const masterKey = unprotectMasterKey(encryptedKey); // 失败直接抛带提示的错误
  const order = opts.prefer === 'v1'
    ? [AUTH_V1_FILE, AUTH_V2_FILE]
    : [AUTH_V2_FILE, AUTH_V1_FILE];
  const failures = [];
  for (const name of order) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      failures.push(new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, `未找到凭据文件：${file}`));
      continue;
    }
    try {
      const raw = decryptCredentialsFile(file, masterKey);
      return enrichUserForVpc(normalizeCredentials(raw, {
        source: name === AUTH_V2_FILE ? 'auth-v2' : 'auth-v1',
        sourceFile: file,
        appDataDir: dir,
        masterKey,
      }));
    } catch (e) {
      failures.push(e);
    }
  }
  const meaningful = failures.find(
    (e) => e.code !== ErrorCode.CREDENTIALS_MISSING,
  );
  throw meaningful ?? failures[0] ?? new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, `凭据目录 ${dir} 下没有可用凭据文件。`);
}

// 判断 token 是否已过期（带提前量，默认 60s，避免边界请求失败）。
export function isTokenExpired(creds, skewMs = 60_000, now = Date.now()) {
  if (!creds?.expiresAt) return false; // 无过期信息时不主动刷新
  const at = parseDate(creds.expiresAt);
  if (at === null) return false;
  return at.getTime() - skewMs <= now;
}

function maskId(id) {
  if (typeof id !== 'string' || id.length <= 8) return id ?? null;
  return `${id.slice(0, 8)}...`;
}