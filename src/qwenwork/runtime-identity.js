// 本模块把两者都改为「**多来源探测 + 明确回退 + 可诊断**」。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// 阶段 A-1 实测可用于签名的版本。作为**最后一级回退**——它已在真实链路上
export const FALLBACK_COSY_VERSION = '1.1.32';

export function installRootCandidates(env = process.env) {
  const home = env.USERPROFILE ?? os.homedir();
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const out = [
    path.join(programFiles, 'Qwen', 'QwenWorkCN'),
    path.join(programFilesX86, 'Qwen', 'QwenWorkCN'),
    path.join(localAppData, 'Programs', 'QwenWorkCN'),
    path.join(localAppData, 'Qwen', 'QwenWorkCN'),
  ];
  for (const drive of enumerateFixedDrives(env)) {
    out.push(path.join(drive, 'Qwen', 'QwenWorkCN'));
    out.push(path.join(drive, 'Program Files', 'Qwen', 'QwenWorkCN'));
    out.push(path.join(drive, 'software', 'Qwen', 'QwenWorkCN'));
  }
  const seen = new Set();
  return out.filter((p) => {
    const key = p.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function enumerateFixedDrives(env = process.env) {
  const out = [];
  const override = env.QWEN_INSTALL_DRIVES;
  if (typeof override === 'string' && override !== '') {
    for (const d of override.split(',')) {
      const t = d.trim().replace(/\\+$/, '');
      if (/^[A-Za-z]:$/.test(t)) out.push(t.toUpperCase());
    }
    return out;
  }
  for (let i = 67; i <= 90; i += 1) {
    const drive = `${String.fromCharCode(i)}:`;
    if (drive === 'C:') continue; // C 盘已在候选里显式列出
    try {
      if (fs.existsSync(`${drive}\\`)) out.push(drive);
    } catch {
    }
  }
  return out;
}

const OBF_RELATIVE = path.join(
  'resources',
  'app.asar.unpacked',
  'node_modules',
  '@qoder-ai',
  'qoder-agent-sdk',
  'dist',
  '_worker',
  'qoder-worker-runtime.obf.mjs',
);

const PACKAGE_RELATIVE_CANDIDATES = [
  path.join('resources', 'app', 'package.json'),
  path.join('resources', 'app.asar.unpacked', 'package.json'),
  'package.json',
];

function asVersion(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
  return m === null ? null : `${m[1]}.${m[2]}.${m[3]}`;
}

function newestVersionedSubdir(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(entry.name);
    if (m === null) continue;
    found.push({
      version: `${m[1]}.${m[2]}.${m[3]}`,
      dir: path.join(root, entry.name),
      key: [Number(m[1]), Number(m[2]), Number(m[3])],
    });
  }
  if (found.length === 0) return null;
  found.sort((a, b) => {
    for (let i = 0; i < 3; i += 1) {
      if (a.key[i] !== b.key[i]) return b.key[i] - a.key[i];
    }
    return 0;
  });
  return { version: found[0].version, dir: found[0].dir };
}

function cosyVersionFromObf(obfPath) {
  let text;
  try {
    text = fs.readFileSync(obfPath, 'utf8');
  } catch {
    return null;
  }
  const aliasMatch = /COSY_VERSION:\(\)=>([A-Za-z_$][\w$]*)/.exec(text);
  if (aliasMatch !== null) {
    const alias = aliasMatch[1];
// 注意：别名可能以 `$` 开头（如 `$AA`），此时不能用 `\b` ——
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const direct = new RegExp(`${escaped}\\s*=\\s*[^;]{0,200}?"(\\d+\\.\\d+\\.\\d+)"`).exec(text);
    const v = asVersion(direct?.[1]);
    if (v !== null) return v;
    const refMatch = new RegExp(`${escaped}\\s*=\\s*([A-Za-z_$][\\w$]*)\\s*\\|\\|`).exec(text);
    if (refMatch !== null) {
      const inner = refMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const innerAssign = new RegExp(`${inner}\\s*=\\s*"(\\d+\\.\\d+\\.\\d+)"`).exec(text);
      const iv = asVersion(innerAssign?.[1]);
      if (iv !== null) return iv;
    }
  }
  const near = /COSY_VERSION[^\n]{0,200}?"(\d+\.\d+\.\d+)"/.exec(text);
  return asVersion(near?.[1]);
}

function versionFromPackageJson(installDir) {
  for (const rel of PACKAGE_RELATIVE_CANDIDATES) {
    try {
      const raw = fs.readFileSync(path.join(installDir, rel), 'utf8');
      const parsed = JSON.parse(raw);
      const v = asVersion(parsed.version);
      if (v !== null) return v;
    } catch {
    }
  }
  return null;
}

// ⚠️ 3–5 是 App **版本域**，与 Cosy **协议域**不同（实测 1.0.5 与 1.1.32
export function resolveCosyVersion(opts = {}) {
  const env = opts.env ?? process.env;
  const fromEnv = asVersion(env.QWEN_COSY_VERSION);
  if (fromEnv !== null) {
    return { version: fromEnv, source: 'env', detail: '环境变量 QWEN_COSY_VERSION' };
  }
  const root = opts.installRoot ?? null;
  const roots = root === null ? installRootCandidates(env) : [root];
  for (const candidateRoot of roots) {
    if (!fs.existsSync(candidateRoot)) continue;
    const versioned = newestVersionedSubdir(candidateRoot);
    const installDirs = versioned === null ? [candidateRoot] : [versioned.dir, candidateRoot];
    for (const installDir of installDirs) {
      const obfPath = path.join(installDir, OBF_RELATIVE);
      if (!fs.existsSync(obfPath)) continue;
      const v = cosyVersionFromObf(obfPath);
      if (v !== null) {
        return {
          version: v,
          source: 'obf',
          detail: 'qoder-agent-sdk 的 COSY_VERSION 常量（Cosy 协议域，权威）',
        };
      }
    }

// ② 次选：App 版本域（语义不同但实测可用）
    const fromAppEnv = asVersion(env.QWEN_APP_VERSION);
    if (fromAppEnv !== null) {
      return { version: fromAppEnv, source: 'env-app', detail: '环境变量 QWEN_APP_VERSION（App 版本域）' };
    }
    if (versioned !== null) {
      return {
        version: versioned.version,
        source: 'install-dir',
        detail: `安装目录名 ${path.basename(versioned.dir)}（App 版本域）`,
      };
    }
    const pkgVersion = versionFromPackageJson(candidateRoot);
    if (pkgVersion !== null) {
      return {
        version: pkgVersion,
        source: 'package-json',
        detail: 'App package.json 的 version（App 版本域）',
      };
    }
  }
  return {
    version: FALLBACK_COSY_VERSION,
    source: 'fallback',
    detail: '阶段 A-1 实测可用常量（未探测到 App 产物）',
  };
}

export function resolveMachineId(opts = {}) {
  const env = opts.env ?? process.env;
  const fromEnv = typeof env.QWEN_MACHINE_ID === 'string' ? env.QWEN_MACHINE_ID.trim() : '';
  if (fromEnv !== '') return { machineId: fromEnv, source: 'env' };
  const loginDeviceId = opts.credential?.loginDeviceId;
  if (typeof loginDeviceId === 'string' && loginDeviceId.trim() !== '') {
    return { machineId: loginDeviceId.trim(), source: 'credential.loginDeviceId' };
  }
  const fallback = typeof env.QWEN_MACHINE_ID_FALLBACK === 'string' ? env.QWEN_MACHINE_ID_FALLBACK.trim() : '';
  if (fallback !== '') return { machineId: fallback, source: 'env-fallback' };
  return null;
}

export function describeMachineId(opts = {}) {
  const resolved = resolveMachineId(opts);
  if (resolved === null) {
    return {
      available: false,
      source: null,
      reason:
        '未找到 machineId：凭据缺少 loginDeviceId，且未设置 QWEN_MACHINE_ID。'
        + '签名会失败（服务端将返回 403 Signature invalid），因此不继续。',
    };
  }
  const { machineId, source } = resolved;
  return {
    available: true,
    source,
    length: machineId.length,
    masked: machineId.length <= 8 ? '***' : `${machineId.slice(0, 4)}***${machineId.slice(-2)}`,
  };
}