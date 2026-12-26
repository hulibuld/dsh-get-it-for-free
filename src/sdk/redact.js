export function redactSecrets(input) {
  return String(input ?? '')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
    .replace(/__client=[^;\s]+/gi, '__client=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3')
    .replace(/((?:cookie|authorization)\s*[:=]\s*)([^\r\n]+)/gi, '$1[REDACTED]')
}
