import { QWENWORK_STATUS_PATH } from './status-paths.js';
import { loopbackRequest } from './loopback.js';

const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu;
const SECRET_KV_RE = /(\b(?:code|token|refresh_token|access_token|id_token|secret|password)=)[^&\s]+/giu;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/giu;

export function safeMessage(error) {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return raw
    .replace(JWT_RE, '[redacted token]')
    .replace(BEARER_RE, '$1[redacted]')
    .replace(SECRET_KV_RE, '$1[redacted]')
    .slice(0, 500);
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

// 不同的模块实例/加载路径下，`instanceof` 会因双份类而失效。
function isCodedError(error) {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (/** @type {any} */ (error).code) === 'string'
  );
}

function toErrorPayload(error) {
  if (isCodedError(error)) {
    const e = /** @type {any} */ (error);
    return {
      code: e.code,
      message: safeMessage(e.message),
      ...(typeof e.recovery === 'string' && e.recovery !== ''
        ? { recovery: safeMessage(e.recovery) }
        : {}),
      ...(typeof e.retryable === 'boolean' ? { retryable: e.retryable } : {}),
    };
  }
  return { code: 'UNKNOWN', message: safeMessage(error) };
}

export async function qwenWorkWebStatus(deps) {
  const status = {
    status: 'unknown',
    provider: deps.provider,
  };
  try {
    const context = await deps.getAccountContext();
    const user = context?.user;
    const plan = context?.plan;
    const quota = context?.quota;
    status.status = 'signed-in';
    if (context?.degraded === true) status.degraded = true;
    const nickname = user?.name ?? user?.nickname ?? user?.displayName;
    if (typeof nickname === 'string' && nickname !== '') status.nickname = nickname;
    const account = user?.username ?? user?.email ?? user?.phone ?? user?.mobile;
    if (typeof account === 'string' && account !== '') status.account = account;
    const remaining = normaliseRemaining(quota);
    if (remaining !== undefined) status.remaining = remaining;
    const used = normaliseUsed(quota);
    if (used !== undefined) status.used = used;
    const total = normaliseTotal(quota);
    if (total !== undefined) status.total = total;
    const tierName = plan?.name ?? plan?.tierName ?? plan?.tier_name ?? plan?.displayName;
    if (typeof tierName === 'string' && tierName !== '') status.tierName = tierName;
    const tier = plan?.pid ?? plan?.tier ?? plan?.level ?? plan?.code;
    if (typeof tier === 'string' || typeof tier === 'number') status.tier = tier;
    const isPersonal = plan?.isPersonalVersion ?? plan?.isPersonal ?? plan?.is_personal_version;
    if (typeof isPersonal === 'boolean') status.isPersonal = isPersonal;
    const nextDue = plan?.nextDueDate ?? plan?.next_due_date;
    if (typeof nextDue === 'string' && nextDue !== '') status.nextDueDate = nextDue;
    const entitlements = buildEntitlements({ quota: context?.quota, plan, page: context?.page });
    if (entitlements.length > 0) status.entitlements = entitlements;
    if (status.remaining !== undefined) {
      const credits = entitlements.find((e) => e.key === 'credits');
      if (credits?.size === undefined) {
        const baseline = creditBaseline(status.remaining);
        if (baseline !== undefined) status.creditBaseline = baseline;
      }
    }
  } catch (error) {
// quota-unavailable（2026-10-28 实测：官方 App 自己也命中同样的 503，
    const e = /** @type {any} */ (error);
    if (e?.retryable === true) {
      status.status = 'signed-in';
      status.degraded = true;
    } else {
      status.status = 'signed-out';
    }
    status.error = toErrorPayload(error);
  }
  try {
    const models = deps.models();
    if (Array.isArray(models) && models.length > 0) status.models = models;
  } catch {
  }

// ---- 上游性能指标（来自 shim 的实测采样）-----------------------------
  try {
    const perf = deps.perf?.();
    if (perf !== null && perf !== undefined && typeof perf === 'object') {
      status.perf = perf;
    }
  } catch {
  }
  return status;
}

// ⚠️ 必须先排除 `null` / `undefined` / 空串，再 `Number()`：
function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function normaliseRemaining(quota) {
  if (quota === undefined || quota === null) return undefined;
  return firstFinite(
    quota.remaining,
    quota.remaining_credits,
    quota.credits_remaining,
    quota.balance,
    quota.left,
  );
}

function normaliseUsed(quota) {
  if (quota === undefined || quota === null) return undefined;
  return firstFinite(quota.used, quota.used_credits, quota.consumed, quota.total_used);
}

function normaliseTotal(quota) {
  if (quota === undefined || quota === null) return undefined;
  return firstFinite(quota.total, quota.total_credits, quota.quota, quota.limit);
}

function firstFinite(...candidates) {
  for (const value of candidates) {
    const n = toFiniteNumber(value);
    if (n !== undefined) return n;
  }
  return undefined;
}

// 月度请求 / 月度流量——那些是套餐权益上限，与日常使用无关，反而把真正
function buildEntitlements(ctx) {
  const out = [];
  const quota = ctx.quota ?? {};
  const remaining = firstFinite(quota.remaining, quota.remaining_credits, quota.left);
  const total = firstFinite(quota.total, quota.total_credits, quota.limit);
  if (remaining !== undefined) {
    out.push({
      key: 'credits',
      label: '积分',
      remain: remaining,
      ...(total !== undefined ? { size: total } : {}),
      unit: 'credits',
    });
  }
  return out;
}

// 背景：Free 套餐的 `quota.total` 为 `null`（实测），没有真实分母就画不出
function creditBaseline(remaining) {
  if (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining <= 0) {
    return undefined;
  }
  if (PBASELINE_SEED > maxObservedCredits) maxObservedCredits = PBASELINE_SEED;
  if (remaining > maxObservedCredits) maxObservedCredits = remaining;
  return maxObservedCredits;
}

// 实测余额 2095.3 ≈ 2000 + 100×1 - 少量消耗）。
const PBASELINE_SEED = 2000;

let maxObservedCredits = 0;

export function qwenWorkStatusHandler(deps) {
  return async (req, res) => {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'method not allowed' });
      return;
    }
    if (!loopbackRequest(req)) {
      json(res, 403, { error: 'request-not-trusted' });
      return;
    }
    try {
      json(res, 200, await qwenWorkWebStatus(deps));
    } catch (error) {
      json(res, 500, { error: safeMessage(error) });
    }
  };
}