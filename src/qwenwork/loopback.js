import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function extraTrustedHosts() {
  const parts = [];
  const fromEnv = process.env.QWENWORK_TRUSTED_HOSTS;
  if (typeof fromEnv === 'string' && fromEnv.length > 0) parts.push(fromEnv);
  try {
    const file = path.join(os.homedir(), '.dsh', 'qwenwork-trusted-hosts');
    parts.push(fs.readFileSync(file, 'utf8'));
  } catch {
  }
  return new Set(
    parts
      .join(',')
      .split(/[\s,]+/)
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function hostnameOfHost(host) {
  let hostname = host.trim().toLowerCase();
  if (hostname.startsWith('[')) {
    const end = hostname.indexOf(']');
    return end === -1 ? hostname : hostname.slice(0, end + 1);
  }
  const colon = hostname.lastIndexOf(':');
  if (
    colon !== -1 &&
    !hostname.slice(0, colon).includes(':') &&
    /^\d+$/.test(hostname.slice(colon + 1))
  ) {
    hostname = hostname.slice(0, colon);
  }
  return hostname;
}

// 请求的 Host 头必须指向环回接口。
export function hostIsLoopback(host) {
  if (host === undefined || host.trim() === '') return false;
  const hostname = hostnameOfHost(host);
  return LOOPBACK_HOSTS.has(hostname) || extraTrustedHosts().has(hostname);
}

// 浏览器发出的 Origin（存在该头时）必须是环回。非浏览器客户端（插件自身
export function originIsLoopback(origin) {
  if (origin === undefined || origin.trim() === '') return true;
  try {
    const { hostname } = new URL(origin);
    return LOOPBACK_HOSTS.has(hostname) || hostname === '::1' || extraTrustedHosts().has(hostname);
  } catch {
    return false;
  }
}

export function loopbackRequest(req) {
  return hostIsLoopback(req.headers.host) && originIsLoopback(req.headers.origin);
}