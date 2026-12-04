const QUEUED_CODE = '10605';

const QUOTA_CODES = new Set([
  '110', '112', '113', '114', '115', '116', '117', '118', '119', '122',
]);

const REQUEST_CODES = new Set([
  '406', '416', '430', '80411', '80412', '100400', '100401', '100403',
]);

const ALL_MODELS_FAILED_RE = /all models failed/i;
const UPSTREAM_FAILED_RE = /error in upstream response/i;
const QUOTA_TEXT_RE = /quota|credits?|usage limit|insufficient (?:balance|quota|credits?)|out of credits?|exceeded.*(?:quota|limit)|余额不足|额度/i;

// 上游未给出等待时间时的默认值（秒）。
const DEFAULT_BUSY_WAIT = 30;

export function parseUpstreamFailureText(text) {
  if (isObject(text)) return fromParsed(text);
  const raw = typeof text === 'string' ? text.trim() : '';
  if (raw === '') return {};
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    return { message: raw.slice(0, 400) };
  }
  if (!isObject(json)) return { message: raw.slice(0, 400) };
  return fromParsed(json);
}

function fromParsed(json) {

  const status = toStatus(json.statusCodeValue ?? json.statusCode);
  let code = json.code === undefined || json.code === null ? '' : String(json.code);
  let message = typeof json.message === 'string' ? json.message : '';
  let queue = isObject(json.queue) ? json.queue : undefined;
  if (json.details !== undefined) {
    const details = typeof json.details === 'string' ? tryParse(json.details) : json.details;
    const detailMessage = isObject(details) && isObject(details.error) ? details.error.message : undefined;
    if (typeof detailMessage === 'string' && detailMessage !== '') {
      message = message === '' ? detailMessage : `${message}: ${detailMessage}`;
    }
  }
  const nested = tryParse(message);
  if (isObject(nested)) {
    if (['', '401', '403'].includes(code) && nested.code !== undefined) {
      code = String(nested.code);
    }
    if (typeof nested.message === 'string' && nested.message !== '') message = nested.message;
    if (queue === undefined && isObject(nested.queue)) queue = nested.queue;
    if (queue === undefined && hasQueueFields(nested)) queue = nested;
  }
  return {
    ...(status === undefined ? {} : { status }),
    ...(code === '' ? {} : { code }),
    ...(message === '' ? {} : { message }),
    ...(queue === undefined ? {} : { queue }),
  };
}

export function classifyUpstreamFailure(input = {}) {
  const status = toStatus(input.status);
  const code = input.code === undefined || input.code === null ? '' : String(input.code);
  const message =
    typeof input.message === 'string' && input.message.trim() !== ''
      ? input.message.trim()
      : status === undefined
        ? 'upstream error'
        : `HTTP ${status}`;
  const queue = isObject(input.queue) ? input.queue : undefined;

// upstream response"}`。2026-11-30 实测（三个账号全部免费额度耗尽）：
  if (status === 402 || code === '402') {
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message:
        '千问办公这个账号的免费额度已用完（402 Payment Required，上游原文：' +
        `${message}）。换一条账号或等额度刷新再试；换模型没用，同一个号所有模型一起回 402。`,
    };
  }
  if (code === QUEUED_CODE || queue?.isQueued === true || queue?.serviceAvailable === false) {
    const wait = retryAfterOf(queue);
    const label = queue?.isQueued === true ? '已排队' : '正忙';
    return {
      status: 503,
      code: 'QUEUED',
      message: `千问办公${label}（queued），约 ${wait} 秒后重试：${message}`,
      retryAfter: wait,
    };
  }
  if (QUOTA_CODES.has(code)) {
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message: `用量已用完（insufficient quota）：${message}`,
    };
  }
  if (REQUEST_CODES.has(code)) {
    return {
      status: 400,
      code: 'INVALID_REQUEST',
      message: `千问办公拒绝了这次请求（${code}）：${message}`,
    };
  }
  if (UPSTREAM_FAILED_RE.test(message)) {
    return { status: 502, code: 'SERVER', message: `上游服务错误（HTTP 502）：${message}` };
  }
  if (ALL_MODELS_FAILED_RE.test(message)) {
    return {
      status: 503,
      code: 'MODEL_POOL_BUSY',
      message: `千问办公模型池暂时不可用（model pool busy），约 ${DEFAULT_BUSY_WAIT} 秒后重试：${message}`,
      retryAfter: DEFAULT_BUSY_WAIT,
    };
  }
  if (status === 401 || status === 403) {
    return {
      status: 401,
      code: 'AUTH',
      message: `登录已失效，请重新登录（上游 ${status}：${message}）`,
    };
  }
  if (QUOTA_TEXT_RE.test(message)) {
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message: `用量已用完（insufficient quota）：${message}`,
    };
  }
  if (status === 429) {
    return {
      status: 429,
      code: 'MODEL_POOL_BUSY',
      message: `上游限流（rate limit），约 ${DEFAULT_BUSY_WAIT} 秒后重试：${message}`,
      retryAfter: DEFAULT_BUSY_WAIT,
    };
  }
  if (status !== undefined && status >= 500) {
    return { status, code: 'SERVER', message };
  }
  if (status === 400) {
    return { status: 400, code: 'INVALID_REQUEST', message };
  }
  return {
    status: status ?? 502,
    code: status !== undefined && status >= 500 ? 'SERVER' : 'INVALID_REQUEST',
    message,
  };
}

// 给 in-band 错误帧用：pi-ai 只能从文案里认状态码，所以必须带 `HTTP <code>:`。
export function formatFailureMessage(failure) {
  const text = String(failure?.message ?? '');
  return text.startsWith('HTTP ') ? text : `HTTP ${failure.status}: ${text}`;
}

function retryAfterOf(queue) {
  const value = Number(queue?.retryAfterSeconds);
  if (Number.isFinite(value) && value > 0) return Math.ceil(value);
  return DEFAULT_BUSY_WAIT;
}

function hasQueueFields(value) {
  return isObject(value)
    && ('isQueued' in value || 'serviceAvailable' in value || 'retryAfterSeconds' in value);
}

function toStatus(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function tryParse(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}