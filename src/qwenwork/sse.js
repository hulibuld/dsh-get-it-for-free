// ── 上游协议（阶段 A-1 实测）

import { decodeBody, looksEncoded } from './cosy.js';
import { parseUpstreamFailureText } from './upstream-errors.js';

export const MAX_SSE_BUFFER_BYTES = 8 * 1024 * 1024;

export class SseParser {
  constructor() {
    this.buffer = '';
    this.done = false;
    this.droppedFrames = 0;
// ⚠️ 必须是**有状态、跨 push 复用**的实例：一个多字节字符（如中文）
    this.decoder = new TextDecoder('utf-8');
  }
  push(chunk) {
    if (this.done) return [];
    if (chunk !== undefined && chunk !== null && chunk !== '') {
      this.buffer += typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true });
    }
    return this.#drain(false);
  }
  flush() {
    const out = this.#drain(true);
    try {
      const tail = this.decoder.decode();
      if (tail !== '') this.buffer += tail;
    } catch {
    }
    if (this.buffer !== '') {
      const payload = extractData(this.buffer);
      this.buffer = '';
      if (payload !== null && payload !== '' && payload !== '[DONE]') out.push(payload);
    }
    return out;
  }
  #drain(atEnd) {
    const out = [];
    if (this.buffer.length > MAX_SSE_BUFFER_BYTES) {
      this.droppedFrames += 1;
      this.buffer = '';
      return out;
    }
    while (true) {
      const nl = this.buffer.indexOf('\n');
      if (nl === -1) break;
      let line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const payload = extractData(line);
      if (payload !== null) {
        if (payload === '[DONE]') {
          this.done = true;
          return out;
        }
        if (payload === '') {
          this.droppedFrames += 1; // 空 data 帧：跳过，不当作错误
          continue;
        }
        out.push(payload);
      }
    }
    if (atEnd && this.buffer !== '') {
      const payload = extractData(this.buffer);
      this.buffer = '';
      if (payload !== null && payload !== '' && payload !== '[DONE]') out.push(payload);
    }
    return out;
  }
}

export function extractData(line) {
  if (line === '' || line.startsWith(':')) return null;
  if (!line.startsWith('data:')) return null;
  let payload = line.slice(5);
  if (payload.startsWith(' ')) payload = payload.slice(1);
  return payload.trim();
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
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
    let text = inner;
    if (looksEncoded(text)) {
      try {
        text = decodeBody(text).trim();
      } catch {
        return { kind: 'skip' };
      }
    }
    try {
      inner = JSON.parse(text);
    } catch {
      return { kind: 'skip' };
    }
  }
  if (inner === null || typeof inner !== 'object') return { kind: 'skip' };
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
  const choice = Array.isArray(inner.choices) ? inner.choices[0] : undefined;
  if (choice === undefined || choice === null) return { kind: 'skip' };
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
    ...(inner.raw_usage === undefined ? {} : { rawUsage: inner.raw_usage }),
  };
}

// **为什么必须转发**：DSH 依据 OpenAI `usage` 显示 token 统计；
export function parseRawUsage(rawUsage) {
  if (rawUsage === null || typeof rawUsage !== 'object') return null;
  const data = /** @type {any} */ (rawUsage).data ?? rawUsage;
  const prompt = toCount(data?.prompt_tokens);
  const completion = toCount(data?.completion_tokens);
  const total = toCount(data?.total_tokens);
  if (prompt === null && completion === null && total === null) return null;
  const cached = toCount(data?.prompt_tokens_details?.cached_tokens);
  const usage = {
    prompt_tokens: prompt ?? 0,
    completion_tokens: completion ?? 0,
    total_tokens: total ?? (prompt ?? 0) + (completion ?? 0),
  };
  if (cached !== null && cached > 0) {
    usage.prompt_tokens_details = { cached_tokens: cached };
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

export const SSE_DONE = 'data: [DONE]\n\n';