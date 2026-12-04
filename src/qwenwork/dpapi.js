// 还原成 32 字节 AES-256 主密钥。

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { QwenAuthError, ErrorCode } from './errors.js';

const nodeRequire = createRequire(import.meta.url);

const POWERSHELL_CANDIDATES = [
  path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  'powershell.exe',
  'pwsh.exe',
];

const DPAPI_PREFIX = Buffer.from('DPAPI', 'ascii'); // 5 字节标记，必须剥离后才能交给 DPAPI

export function isSupportedPlatform() {
  return process.platform === 'win32';
}

export function stripDpapiPrefix(blob) {
  if (!Buffer.isBuffer(blob) || blob.length <= DPAPI_PREFIX.length) {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MALFORMED,
      `os_crypt.encrypted_key 长度异常（${blob?.length ?? 0} 字节）。`,
    );
  }
  if (!blob.subarray(0, DPAPI_PREFIX.length).equals(DPAPI_PREFIX)) {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MALFORMED,
      'os_crypt.encrypted_key 缺少 "DPAPI" 前缀，不是标准的 Windows Chromium 密文。',
    );
  }
  return blob.subarray(DPAPI_PREFIX.length);
}

// ⚠️ 必须**只初始化一次**：`koffi.struct(name, …)` 在重复注册同名类型时抛
let nativeBinding = null;
let nativeBindingUnavailable = false;

// 变成仓库真实路径。实测本机：
function loadKoffi() {
  try {
    return nodeRequire('koffi');
  } catch {
// 继续尝试宿主布局
  }

// ② 宿主布局兜底：createRequire 的 resolve 会自动逐级向上遍历 node_modules
  const seeds = new Set();
  for (const p of [process.execPath, process.argv[1]]) {
    if (typeof p === 'string' && p !== '') seeds.add(path.dirname(p));
  }
  for (const seed of seeds) {
    try {
      const hostRequire = createRequire(path.join(seed, '__resolve_probe__.cjs'));
      return nodeRequire(hostRequire.resolve('koffi'));
    } catch {
    }
  }
  return null;
}

function getNativeBinding() {
  if (nativeBinding !== null) return nativeBinding;
  if (nativeBindingUnavailable) return null;
  try {
    const koffi = loadKoffi();
    if (koffi === null) {
      nativeBindingUnavailable = true;
      return null;
    }
    koffi.struct('DATA_BLOB', { cbData: 'uint32', pbData: 'void *' });
    nativeBinding = {
      koffi,
      CryptUnprotectData: koffi
        .load('crypt32.dll')
        .func('bool CryptUnprotectData(DATA_BLOB *pDataIn, void *ppszDataDescr, DATA_BLOB *pOptionalEntropy, void *pvReserved, void *pPromptStruct, uint32 dwFlags, DATA_BLOB *pDataOut)'),
      LocalFree: koffi.load('kernel32.dll').func('void *LocalFree(void *hMem)'),
    };
    return nativeBinding;
  } catch {
    nativeBindingUnavailable = true;
    return null;
  }
}

// OUT 参数必须是**原生内存**：koffi 的指针参数对 JS 对象是**值语义**（调用后
function tryNativeKoffi(cipher) {
  const binding = getNativeBinding();
  if (binding === null) return null;
  const { koffi, CryptUnprotectData, LocalFree } = binding;
  let outPtr = null;
  try {
    const inBuf = Buffer.from(cipher);
    const blobIn = { cbData: inBuf.length, pbData: inBuf };
    outPtr = koffi.alloc('DATA_BLOB', 1);
    const ok = CryptUnprotectData(blobIn, null, null, null, null, 0, outPtr);
    if (!ok) return null;
    const out = koffi.decode(outPtr, 'DATA_BLOB');
    if (out.pbData === null || out.cbData === 0) return null;
    try {
      return Buffer.from(koffi.decode(out.pbData, 'uint8', out.cbData));
    } finally {
      LocalFree(out.pbData);
    }
  } catch {
    return null; // 结构/绑定不兼容时静默降级到 PowerShell
  } finally {
    if (outPtr !== null) {
      try {
        koffi.free(outPtr);
      } catch {
      }
    }
  }
}

export function buildPowerShellScript(cipherB64) {
  return [
    '$ErrorActionPreference = "Stop"',
// 5.1 默认不加载该程序集，必须显式 Add-Type，否则 [Security.Cryptography.ProtectedData] 找不到
    'Add-Type -AssemblyName System.Security',
    `$b = [Convert]::FromBase64String('${cipherB64}')`,
    "$mk = [Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser')",
    '[Convert]::ToBase64String($mk)',
  ].join('; ');
}

function resolvePowerShell() {
  for (const cand of POWERSHELL_CANDIDATES) {
    if (cand.includes(path.sep)) {
      if (fs.existsSync(cand)) return cand;
    } else {
      return cand; // 交给 PATH 解析
    }
  }
  return null;
}

export function unprotectWithPowerShell(cipher) {
  const exe = resolvePowerShell();
  if (!exe) {
    throw new QwenAuthError(
      ErrorCode.DPAPI_FAILED,
      '未找到可用的 PowerShell 可执行文件，无法调用 Windows DPAPI。',
    );
  }
  const script = buildPowerShellScript(cipher.toString('base64'));
  let res;
  try {
    res = spawnSync(
      exe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024 },
    );
  } catch (e) {
    throw new QwenAuthError(ErrorCode.DPAPI_FAILED, `调用 PowerShell 解 DPAPI 失败：${e.message}`, { cause: e });
  }
  if (res.error) {
    throw new QwenAuthError(ErrorCode.DPAPI_FAILED, `PowerShell 进程启动失败：${res.error.message}`, { cause: res.error });
  }
  if (res.status !== 0) {
    const raw = (res.stderr || '').trim().split(/\r?\n/)[0]?.slice(0, 200) ?? '';
    const hint = process.env.DSH_QWEN_CONNECT_DEBUG
      ? `（原始 stderr 可能因 GBK/UTF-8 不一致而乱码：${raw}）`
      : '';
    throw new QwenAuthError(
      ErrorCode.DPAPI_FAILED,
      `DPAPI 解包失败（PowerShell 退出码 ${res.status}）。`
        + '请确认当前 Windows 用户与保存凭据的用户一致，且凭据文件未被其他程序占用。'
        + hint,
    );
  }
  const out = (res.stdout || '').trim();
  if (!out) {
    throw new QwenAuthError(ErrorCode.DPAPI_FAILED, 'DPAPI 解包返回空结果。');
  }
  const key = Buffer.from(out, 'base64');
  if (key.length !== 32) {
    throw new QwenAuthError(
      ErrorCode.DPAPI_FAILED,
      `DPAPI 解出的主密钥长度异常（期望 32 字节，实际 ${key.length} 字节）。`,
    );
  }
  return key;
}

// @returns {Buffer} 32 字节主密钥
export function unprotectMasterKey(encryptedKeyB64) {
  if (!isSupportedPlatform()) {
    throw new QwenAuthError(
      ErrorCode.UNSUPPORTED_PLATFORM,
      `凭据解密仅支持 Windows DPAPI，当前平台为 ${process.platform}。`,
    );
  }
  if (typeof encryptedKeyB64 !== 'string' || encryptedKeyB64.length === 0) {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MALFORMED,
      'Local State 中缺少 os_crypt.encrypted_key。',
    );
  }
  let decoded;
  try {
    decoded = Buffer.from(encryptedKeyB64, 'base64');
  } catch (e) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MALFORMED, 'os_crypt.encrypted_key 不是合法 base64。', { cause: e });
  }
  if (decoded.length === 0) {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MALFORMED, 'os_crypt.encrypted_key 解码后为空。');
  }
  const cipher = stripDpapiPrefix(decoded);
  const native = tryNativeKoffi(cipher);
  if (native && native.length === 32) return native;
  return unprotectWithPowerShell(cipher);
}