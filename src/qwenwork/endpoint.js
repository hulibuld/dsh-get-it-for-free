// 实测依据（2026-10-23，企业 VPC 租户探针脚本，已清理）：

import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { DEFAULT_BASE_URL } from './auth.js';

export const VPC_MARKER = '.vpc.';

export function decodeJwtPayload(token) {
  if (typeof token !== 'string' || token.length === 0) return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(b64, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    return typeof payload === 'object' && payload !== null ? payload : null;
  } catch {
    return null;
  }
}

// 规则：JWT iss 的 origin 若含 ".vpc." → 该租户网关；否则公有云缺省。
export function resolveGatewayEndpoint(credential) {
  const iss = decodeJwtPayload(credential?.token ?? '')?.iss ?? '';
  if (typeof iss === 'string' && iss.length > 0) {
    try {
      const origin = new URL(iss).origin;
      if (origin.startsWith('https://') && origin.includes(VPC_MARKER)) return origin;
    } catch {
    }
  }
  return DEFAULT_BASE_URL;
}

export function isVpcEndpoint(endpoint) {
  return typeof endpoint === 'string' && endpoint.includes(VPC_MARKER);
}

const insecureAgent = new https.Agent({ keepAlive: false, rejectUnauthorized: false });

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade',
  'content-encoding', 'content-length',
]);

function headerRecord(headers) {
  const out = {};
  const list = new Headers(headers ?? {});
  for (const [key, value] of list) out[key] = value;
  return out;
}

function decodedBody(res) {
  const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
  if (encoding.includes('gzip')) return res.pipe(zlib.createGunzip());
  if (encoding.includes('deflate')) return res.pipe(zlib.createInflate());
  if (encoding.includes('br')) return res.pipe(zlib.createBrotliDecompress());
  return res;
}

function responseHeaders(res) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers)) {
    if (HOP_BY_HOP.has(key) || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      try { headers.append(key, String(item)); } catch { /* fetch 禁止的头 */ }
    }
  }
  return headers;
}

export function fetchWithoutTlsVerify(url, init = {}) {
  const target = new URL(url);
  const secure = target.protocol === 'https:';
  const transport = secure ? https : http;
  const signal = init.signal;
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('The operation was aborted'));
  }
  const payload = init.body === undefined || init.body === null ? null : Buffer.from(init.body);
  return new Promise((resolve, reject) => {
    const req = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (secure ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: init.method ?? 'GET',
      headers: headerRecord(init.headers),
      agent: secure ? insecureAgent : undefined,
      rejectUnauthorized: false,
    }, (res) => {
      const stream = decodedBody(res);
      resolve(new Response(Readable.toWeb(stream), {
        status: res.statusCode ?? 0,
        headers: responseHeaders(res),
      }));
    });
    const fail = (error) => reject(error);
    req.on('error', fail);
    if (signal) {
      const onAbort = () => {
        req.destroy(signal.reason instanceof Error ? signal.reason : new Error('The operation was aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => signal.removeEventListener('abort', onAbort));
    }
    if (payload) req.end(payload);
    else req.end();
  });
}

export function relaxTlsForVpc(endpoint) {
  if (!isVpcEndpoint(endpoint)) return globalThis.fetch;
  return fetchWithoutTlsVerify;
}