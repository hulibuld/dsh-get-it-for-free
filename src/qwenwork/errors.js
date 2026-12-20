export const ErrorCode = {
  CREDENTIALS_MISSING: 'CREDENTIALS_MISSING',
  CREDENTIALS_MALFORMED: 'CREDENTIALS_MALFORMED',
  UNSUPPORTED_PLATFORM: 'UNSUPPORTED_PLATFORM',
  DPAPI_FAILED: 'DPAPI_FAILED',
  DECRYPT_FAILED: 'DECRYPT_FAILED',
  SCHEMA_INVALID: 'SCHEMA_INVALID',
  TOKEN_EXPIRED_NO_REFRESH: 'TOKEN_EXPIRED_NO_REFRESH',
// 刷新请求被服务端拒绝（refresh_token 失效/被撤销）
  REFRESH_REJECTED: 'REFRESH_REJECTED',
  REFRESH_NETWORK: 'REFRESH_NETWORK',
  API_UNAUTHORIZED: 'API_UNAUTHORIZED',
  API_ERROR: 'API_ERROR',
};

const HINTS = {
  [ErrorCode.CREDENTIALS_MISSING]:
    '未找到千问办公（QwenWorkCN）登录凭据。请先启动 QwenWorkCN 桌面应用并完成登录。',
  [ErrorCode.CREDENTIALS_MALFORMED]:
    '凭据文件格式不是预期的 Chromium v10 加密格式，可能已损坏。请重新登录 QwenWorkCN 桌面应用。',
  [ErrorCode.UNSUPPORTED_PLATFORM]:
    '凭据解密依赖 Windows DPAPI，当前平台不受支持。',
  [ErrorCode.DPAPI_FAILED]:
    'DPAPI 解密主密钥失败。常见原因：凭据由另一个 Windows 用户加密、系统凭据库被重置。请重新登录 QwenWorkCN 桌面应用。',
  [ErrorCode.DECRYPT_FAILED]:
    '凭据 AES-GCM 解密失败（主密钥不匹配或文件损坏）。请重新登录 QwenWorkCN 桌面应用。',
  [ErrorCode.SCHEMA_INVALID]:
    '凭据内容结构不符合预期。请重新登录 QwenWorkCN 桌面应用以重建凭据。',
  [ErrorCode.TOKEN_EXPIRED_NO_REFRESH]:
    '登录已过期且自动续期失败。请重新打开 QwenWorkCN 桌面应用以刷新登录态。',
  [ErrorCode.REFRESH_REJECTED]:
    '续期请求被服务端拒绝（refresh token 可能已撤销）。请重新打开 QwenWorkCN 桌面应用完成登录。',
  [ErrorCode.REFRESH_NETWORK]:
    '续期时网络请求失败，请检查网络后重试。',
  [ErrorCode.API_UNAUTHORIZED]:
    '接口鉴权失败，登录态可能已失效。请重新打开 QwenWorkCN 桌面应用。',
  [ErrorCode.API_ERROR]:
    '接口调用失败。',
};

export class QwenAuthError extends Error {
  constructor(code, message, opts = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'QwenAuthError';
    this.code = code;
    this.recovery = opts.recovery ?? HINTS[code] ?? '';
    this.retryable = opts.retryable ?? false;
  }
  toUserMessage() {
    return this.recovery ? `${this.message} ${this.recovery}` : this.message;
  }
  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      recovery: this.recovery,
      retryable: this.retryable,
    };
  }
}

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