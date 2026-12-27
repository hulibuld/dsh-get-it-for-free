// ── 上游协议（阶段 A-1 实测）

import { decodeBody, looksEncoded } from './cosy.js';
import { parseUpstreamFailureText } from './upstream-errors.js';
import {
  DEFAULT_MAX_SSE_BUFFER_BYTES,
  SSE_DONE,
  SseLineParser,
  extractSseData,
} from '../sdk/sse.js';

export const MAX_SSE_BUFFER_BYTES = DEFAULT_MAX_SSE_BUFFER_BYTES;

export class SseParser extends SseLineParser {
  constructor() {
    super({ maxBufferBytes: MAX_SSE_BUFFER_BYTES });
  }
}

export function extractData(line) {
  return extractSseData(line);
}

export function parseQwenWorkFrame(payload) {
  if (typeof payload !== 'string') return { kind: 'skip' };
// 明确接受两种形态，避免这个边界成为隐蔽的踩坑点。
  const text = payload.startsWith('data:') ? payload.slice(5).trim() : payload.trim();
  if (text === '' || text === '[DONE]') return { kind: 'skip' };
  let outer;
  try {
    outer = JSON.parse(text);
  } catch {
    return { kind: 'skip' };
  }
  if (outer === null || typeof outer !== 'object') return { kind: 'skip' };
  const statusValue = typeof outer.statusCodeValue === 'number' ? outer.statusCodeValue : null;
  if (statusValue !== null && statusValue >= 400) {
    const parsed = parseUpstreamFailureText(outer.body);
    return {
      kind: 'error',
      error: { ...parsed, status: statusValue },
    };
  }
  const modelName = pickModelName(outer);
  let inner = outer.body;
  if (typeof inner === 'string') {
    let bodyText = inner.trim();
    if (bodyText === '') {
      inner = null;
    } else {
      if (looksEncoded(bodyText)) {
        try {
          bodyText = decodeBody(bodyText).trim();
        } catch {
          bodyText = '';
        }
      }
      if (bodyText === '') {
        inner = null;
      } else {
        try {
          inner = JSON.parse(bodyText);
        } catch {
          inner = null;
        }
      }
    }
  }
  if (inner === null || typeof inner !== 'object') {
    if (Array.isArray(outer.choices) || outer.raw_usage !== undefined || outer.usage !== undefined) {
      inner = outer;
    } else {
      return { kind: 'skip' };
    }
  }
  if (inner.code !== undefined && inner.code !== null && inner.message !== undefined) {
    return {
      kind: 'error',
      error: {
        code: String(inner.code),
        message: String(inner.message),
        ...(inner.queue !== null && typeof inner.queue === 'object' ? { queue: inner.queue } : {}),
      },
    };
  }
  const parsedUsage = pickBestUsage([inner.raw_usage, inner.usage, outer.raw_usage, outer.usage]);
  const choice = Array.isArray(inner.choices) ? inner.choices[0] : undefined;
  if (choice === undefined || choice === null) {
    if (parsedUsage !== null) {
      return {
        kind: 'chunk',
        delta: {},
        finishReason: null,
        modelName,
        rawUsage: parsedUsage,
      };
    }
    return { kind: 'skip' };
  }
  const rawDelta = choice.delta ?? {};
  const delta = {};
  if (typeof rawDelta.content === 'string' && rawDelta.content !== '') delta.content = rawDelta.content;
  if (typeof rawDelta.reasoning_content === 'string' && rawDelta.reasoning_content !== '') {
    delta.reasoning = rawDelta.reasoning_content;
  }
  if (Array.isArray(rawDelta.tool_calls) && rawDelta.tool_calls.length > 0) {
    delta.tool_calls = rawDelta.tool_calls;
  }
  return {
    kind: 'chunk',
    delta,
    finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    modelName,
    ...(parsedUsage === null ? {} : { rawUsage: parsedUsage }),
  };
}

function isZeroUsage(usage) {
  return usage.prompt_tokens === 0 && usage.completion_tokens === 0 && usage.total_tokens === 0;
}

function pickBestUsage(candidates) {
  let fallback = null;
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const parsed = parseRawUsage(candidate);
    if (parsed === null) continue;
    if (!isZeroUsage(parsed)) return parsed;
    if (fallback === null) fallback = parsed;
  }
  return fallback;
}

// **为什么必须转发**：DSH 依据 OpenAI `usage` 显示 token 统计；
export function parseRawUsage(rawUsage) {
  let source = rawUsage;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return null;
    }
  }
  if (source === null || typeof source !== 'object') return null;
  const data = source.data !== null && typeof source.data === 'object' ? source.data : source;
  const prompt = toCount(data?.prompt_tokens ?? data?.input_tokens);
  const completion = toCount(data?.completion_tokens ?? data?.output_tokens);
  const total = toCount(data?.total_tokens);
  if (prompt === null && completion === null && total === null) return null;
  const cached = toCount(data?.prompt_tokens_details?.cached_tokens ?? data?.input_tokens_details?.cached_tokens);
  const reasoning =
    toCount(data?.completion_tokens_details?.reasoning_tokens) ??
    toCount(data?.output_tokens_details?.reasoning_tokens) ??
    toCount(data?.reasoning_tokens) ??
    toCount(source?.completion_tokens_details?.reasoning_tokens) ??
    toCount(source?.reasoning_tokens);
  const usage = {
    prompt_tokens: prompt ?? 0,
    completion_tokens: completion ?? 0,
    total_tokens: total ?? (prompt ?? 0) + (completion ?? 0),
  };
  if (cached !== null && cached > 0) {
    usage.prompt_tokens_details = { cached_tokens: cached };
  }
  if (reasoning !== null && reasoning > 0) {
    usage.completion_tokens_details = { reasoning_tokens: reasoning };
  }
  return usage;
}

function toCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function pickModelName(outer) {
  const headers = outer.headers;
  if (headers !== null && typeof headers === 'object') {
    const name = headers['X-Model-Name'];
    if (Array.isArray(name) && typeof name[0] === 'string') return name[0];
    if (typeof name === 'string') return name;
  }
  return null;
}

export function encodeOpenAiChunk(params) {
  const delta = {};
  if (params.delta?.content !== undefined) delta.content = params.delta.content;
  if (params.delta?.reasoning !== undefined) delta.reasoning_content = params.delta.reasoning;
  if (Array.isArray(params.delta?.tool_calls) && params.delta.tool_calls.length > 0) {
    delta.tool_calls = params.delta.tool_calls;
  }
  if (Object.keys(delta).length === 0 && params.finishReason === undefined) delta.role = 'assistant';
  const chunk = {
    id: params.id,
    object: 'chat.completion.chunk',
    created: params.created,
    model: params.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: params.finishReason ?? null,
      },
    ],
    ...(params.usage == null ? {} : { usage: params.usage }),
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

export { SSE_DONE };