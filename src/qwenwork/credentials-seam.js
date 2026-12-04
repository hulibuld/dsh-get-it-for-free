// ── 与「统一契约」的偏差说明（重要）

import { QwenAuthError, ErrorCode } from './errors.js';

// ⚠️ 实测教训：t1 在开发过程中把模块从 `src/` **整体移到了 `lib/`**
const AUTH_MODULE_CANDIDATES = ['./auth.js', '../src/auth.js'];
const REST_MODULE_CANDIDATES = ['./rest.js', '../src/rest.js'];
const CREDENTIALS_MODULE_CANDIDATES = ['./credentials.js', '../src/credentials.js'];

let impl = null;
let loadNote = '';

// ⚠️ 错误诊断的关键细节：不能只保留**最后一个**失败。
async function importFirst(candidates) {
  const failures = [];
  for (const specifier of candidates) {
    try {
      const module = await import(specifier);
      return { module, url: specifier };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      failures.push({
        specifier,
        error: err,
        code: /** @type {any} */ (err).code ?? err.name,
      });
    }
  }
  const broken = failures.find((f) => f.code !== 'MODULE_NOT_FOUND');
  const chosen = broken ?? failures[failures.length - 1];
  loadNote =
    chosen === undefined
      ? ''
      : `候选 ${chosen.specifier} 加载失败 [${chosen.code}]：${chosen.error.message}` +
        (failures.length > 1
          ? `（另 ${failures.length - 1} 条候选也未成功）`
          : '');
  return null;
}

export async function loadImplementation() {
  if (impl !== null) return impl;
  const auth = await importFirst(AUTH_MODULE_CANDIDATES);
  if (auth === null) return null;
  const rest = await importFirst(REST_MODULE_CANDIDATES);
  if (rest === null) return null;
  const credentials = await importFirst(CREDENTIALS_MODULE_CANDIDATES);
  impl = { auth: auth.module, rest: rest.module, credentials: credentials?.module ?? null };
  loadNote = '';
  return impl;
}

function notWired(what) {
  return new QwenAuthError(
    ErrorCode.CREDENTIALS_MISSING,
    `dsh-qwenwork-connect: ${what} 尚未接入（等待 t1 凭据/REST 模块交付）。`,
    {
      recovery:
        loadNote === ''
          ? '凭据模块尚未交付，请在 t1 完成后重试。'
          : `凭据模块加载失败：${loadNote}`,
      retryable: true,
    },
  );
}

// `{ token, credentials, refreshed }` **对象**，而契约写的是 `Promise<string>`。
function unwrapToken(value) {
  if (typeof value === 'string') {
    if (value === '') {
      throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, '凭据中的 token 为空。', {
        recovery: '请重新登录千问办公桌面应用。',
      });
    }
    return value;
  }
  if (typeof value === 'object' && value !== null) {
    const token = /** @type {any} */ (value).token;
    if (typeof token === 'string' && token !== '') return token;
  }
  throw new QwenAuthError(
    ErrorCode.CREDENTIALS_MISSING,
    `凭据模块返回的 token 形态不符合预期（收到 ${typeof value}）。`,
    { recovery: '内部接口不匹配，请联系插件维护者。' },
  );
}

export async function getValidToken(opts) {
  const loaded = await loadImplementation();
  if (loaded === null || typeof loaded.auth?.getValidToken !== 'function') {
    throw notWired('getValidToken()');
  }
  return unwrapToken(await loaded.auth.getValidToken(opts));
}

// 1. token 已过期时拿到的是失效 token（签名请求会被 401/403 拒绝）；
export async function getValidCredential(opts) {
  const loaded = await loadImplementation();
  if (loaded === null || typeof loaded.auth?.getValidToken !== 'function') {
    throw notWired('getValidCredential()');
  }
  const raw = await loaded.auth.getValidToken(opts);

// 兼容两种形态：t1 现返回 `{ token, credentials, refreshed }`；
  if (typeof raw === 'object' && raw !== null && typeof raw.credentials === 'object' && raw.credentials !== null) {
    return raw.credentials;
  }
  const token = unwrapToken(raw);
  const fallback = loaded.credentials?.loadCredentials;
  if (typeof fallback !== 'function') {
    throw notWired('loadCredentials()');
  }
  return { ...fallback(opts), token };
}

export async function getAccountContext(opts = {}) {
  const loaded = await loadImplementation();
  if (loaded === null) throw notWired('getAccountContext()');
  const { resolveGatewayEndpoint, relaxTlsForVpc } = await import('./endpoint.js');
// 调用方显式给了 VPC baseUrl 时，刷新请求也必须走同一跳的宽松 TLS
  const hinted = typeof opts.baseUrl === 'string' ? opts.baseUrl : '';
  const credential = await getValidCredential({
    ...opts,
    fetchImpl: opts.fetchImpl ?? relaxTlsForVpc(hinted),
  });
  const token = typeof credential?.token === 'string' ? credential.token : unwrapToken(credential);
  if (typeof loaded.rest?.fetchAccountOverview !== 'function') {
    throw notWired('fetchAccountOverview()');
  }
  const baseUrl = opts.baseUrl ?? resolveGatewayEndpoint(
    typeof credential === 'object' && credential !== null && credential.token ? credential : { token },
  );
  const fetchImpl = opts.fetchImpl ?? relaxTlsForVpc(baseUrl);
  return loaded.rest.fetchAccountOverview(token, { ...opts, baseUrl, fetchImpl });
}

export async function fetchQuota(opts) {
  const overview = await getAccountContext(opts);
  const quota = overview?.quota ?? {};
  return {
    remaining: quota.remaining ?? null,
    total: quota.total ?? null,
    used: quota.used ?? null,
    exceeded: overview?.usage?.isQuotaExceeded ?? null,
    usedPercentage: quota.usedPercentage ?? null,
  };
}