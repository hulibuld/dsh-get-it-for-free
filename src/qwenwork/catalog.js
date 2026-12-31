// 目录以 5 分钟 TTL 缓存：`getModels()` 是同步接口，不能每次都等网络；

import { MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS, FALLBACK_QWENWORK_MODELS } from './models.js';
import { createSignerSession } from './signer-session.js';

export const CATALOG_PATH = '/algo/api/v2/model/list?Encode=1';

export const CATALOG_TTL_MS = 5 * 60 * 1000;

const SCENES = ['qwork', 'app', 'chat'];

export function parseCatalog(payload) {
  for (const scene of SCENES) {
    const list = payload?.[scene];
    if (!Array.isArray(list)) continue;
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const entry = toCatalogEntry(item);
      if (entry === null || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
    }
    if (out.length > 0) return out;
  }
  return [];
}

function toCatalogEntry(item) {
  if (item === null || typeof item !== 'object') return null;
  const id = typeof item.key === 'string' ? item.key.trim() : '';
  if (id === '') return null;
  const contextWindow =
    positiveNumber(item.max_input_tokens) ?? defaultContextWindow(item.context_config);
  return {
    id,
    ...(id === 'flash' ? { displayNameId: 'qwen3.8-flash' } : {}),
    shortName: nonEmpty(item.display_name) ?? id,
    ...(nonEmpty(item.description) === undefined ? {} : { description: item.description }),
    billingRate: nonNegativeNumber(item.price_factor) ?? 1,
    supportsImages: item.is_vl === true,
    contextWindow,
    maxTokens: MAX_OUTPUT_TOKENS,
// 用不了它」。2026-11-30 实测：同一天、同一 token，qwork 13 条全部
    ...(item.enable === false ? { upstreamDisabled: true } : {}),
    ...(item.is_default === true ? { isDefault: true } : {}),
    ...(item.is_new === true ? { isNew: true } : {}),
  };
}

function contextWindows(config, fallback) {
  const values = new Set();
  if (config !== null && typeof config === 'object') {
    for (const value of Object.values(config)) {
      const tokens = positiveNumber(value?.token_count);
      if (tokens !== undefined) values.add(tokens);
    }
  }
  values.add(fallback);
  return [...values].sort((a, b) => b - a);
}

function defaultContextWindow(config) {
  const windows = contextWindows(config, 0).filter((value) => value > 0);
  return windows[0] ?? MAX_INPUT_TOKENS;
}

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function nonEmpty(value) {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function createCatalogStore(seed = FALLBACK_QWENWORK_MODELS) {
  let models = seed;
  let fetchedAt = 0;
  let inflight = null;
  return {
    models: () => models,
    lastFetchedAt: () => fetchedAt,
    isFallback: () => models === seed,
    shouldRefresh: (force = false) => force || Date.now() - fetchedAt >= CATALOG_TTL_MS,
    refresh({ credential, endpoint, fetchImpl }) {
      if (credential === undefined || credential === null || typeof credential.token !== 'string' || credential.token.trim() === '') {
        return Promise.resolve(models);
      }
      if (inflight !== null) return inflight;
      const run = (async () => {
        const session = await createSignerSession({
          credential,
          ...(endpoint === undefined ? {} : { endpoint }),
        });
        try {
          const signed = session.signRequest({ path: CATALOG_PATH, method: 'GET' });
          const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
          const response = await doFetch(signed.url, {
            method: 'GET',
            headers: signed.headers,
          });
          if (!response.ok) {
            throw new Error(`model list HTTP ${response.status}`);
          }
          const payload = await response.json();
          const parsed = parseCatalog(payload);
          if (parsed.length === 0) {
// 实测形状（2026-11-28）：`qwork` 是唯一有内容的 scene，其余恒为空数组。
            const summary = SCENES
              .map(scene => `${scene}:${Array.isArray(payload?.[scene]) ? payload[scene].length : '-'}`)
              .join(' ');
            throw new Error(`model list returned no usable models（${summary}）`);
          }
          models = parsed;
          fetchedAt = Date.now();
          return parsed;
        } finally {
          try {
            session.dispose();
          } catch {
          }
        }
      })();
      inflight = run;
      run.then(
        () => {
          if (inflight === run) inflight = null;
        },
        () => {
          if (inflight === run) inflight = null;
        },
      );
      return run;
    },
  };
}