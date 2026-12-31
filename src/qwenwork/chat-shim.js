import crypto from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

import { safeMessage } from './errors.js';
import {
  SseParser,
  parseQwenWorkFrame,
  parseRawUsage,
} from './sse.js';
import { buildInferBody, createSignerSession } from './signer-session.js';
import {
  classifyUpstreamFailure,
  formatFailureMessage,
  parseUpstreamFailureText,
} from './upstream-errors.js';
import { resolveGatewayEndpoint, relaxTlsForVpc } from './endpoint.js';
import { FALLBACK_QWENWORK_MODELS, MAX_OUTPUT_TOKENS, normalizeModelKey } from './models.js';
import { recordSample } from './perf.js';
import { trace as appendTrace } from './trace.js';

// 上游流空闲上限（毫秒）。
export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;

// 首字内容等待上限（毫秒），用于捕获上游排队卡死。
export const FIRST_CONTENT_TIMEOUT_MS = 90_000;

export const RETRYABLE_STATUS = Object.freeze([408, 409, 425, 429, 500, 502, 503, 504]);

export const UPSTREAM_MAX_ATTEMPTS = 3;

export const UPSTREAM_RETRY_BASE_DELAY_MS = 400;

export const UPSTREAM_HEADER_TIMEOUT_MS = 180_000;

export function isRetryableStatus(status) {
  return RETRYABLE_STATUS.includes(status);
}

// 仅在向调用方产出任何 chunk 之前调用；每次重试必须重新签名。
async function fetchUpstreamWithRetry(session, bodyJson, modelKey, log, opts = {}) {
  const headerTimeoutMs = opts.headerTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS;
  const retryBaseDelayMs = opts.retryBaseDelayMs ?? UPSTREAM_RETRY_BASE_DELAY_MS;
  const doFetch = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  let lastError = null;
  for (let attempt = 1; attempt <= UPSTREAM_MAX_ATTEMPTS; attempt++) {
    const signed = session.signInferRequest(bodyJson, { modelKey, modelSource: 'system' });
    let response;
    const headerAbort = new AbortController();
    let headerTimer = null;
    try {
      headerTimer = setTimeout(() => {
        headerAbort.abort(
          new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
        );
      }, headerTimeoutMs);
      const signal =
        opts.signal === undefined
          ? headerAbort.signal
          : AbortSignal.any([opts.signal, headerAbort.signal]);
      response = await doFetch(signed.url, {
        method: 'POST',
        headers: signed.headers,
        body: signed.body,
        signal,
      });
    } catch (error) {
      lastError = error;
      const rawCode = String(error?.code ?? error?.cause?.code ?? '');
      const rawMsg = safeMessage(error);
      const isTransientNet = /^(?:NGHTTP2_|UND_ERR_|ECONNRESET|EPIPE|ETIMEDOUT)/i.test(rawCode) || /NGHTTP2_|UND_ERR_|ECONNRESET/i.test(rawMsg);
      const isHeaderOrCallerAbort = headerAbort.signal.aborted === true || opts.signal?.aborted === true;
      const isTimeout = isHeaderOrCallerAbort || (!isTransientNet && /timeout|aborted/i.test(rawMsg));
      if (attempt < UPSTREAM_MAX_ATTEMPTS && !isTimeout) {
        log.warn?.(
          `dsh-qwenwork-connect: upstream network error (attempt ${attempt}/${UPSTREAM_MAX_ATTEMPTS})`,
          rawMsg,
        );
        await delay(retryBaseDelayMs * attempt);
        continue;
      }
      throw error;
    } finally {
      if (headerTimer !== null) clearTimeout(headerTimer);
    }
    if (response.ok || !isRetryableStatus(response.status)) return response;
    if (attempt < UPSTREAM_MAX_ATTEMPTS) {
      await response.text().catch(() => '');
      log.warn?.(
        `dsh-qwenwork-connect: upstream ${response.status} (attempt ${attempt}/${UPSTREAM_MAX_ATTEMPTS}), retrying`,
      );
      await delay(retryBaseDelayMs * attempt);
      continue;
    }
    return response;
  }
  if (lastError !== null) throw lastError;
  throw new Error('upstream retry loop exited unexpectedly');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const EFFORT_CEILING = { low: 4096, medium: 8192, high: MAX_OUTPUT_TOKENS };

export function resolveOutputCeiling(body) {
  const effort = typeof body?.reasoning_effort === 'string' ? body.reasoning_effort.trim().toLowerCase() : '';
  const rung = EFFORT_CEILING[effort] ?? MAX_OUTPUT_TOKENS;
  const asked = Number(body?.max_tokens);
  const bounded = Number.isFinite(asked) && asked > 0 ? Math.min(rung, asked) : rung;
  return Math.max(1024, Math.trunc(bounded));
}

export function toQwenWorkMessages(body, options = {}) {
  const onDegrade = typeof options.onDegrade === 'function' ? options.onDegrade : () => {};
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const out = [];
  for (const [messageIndex, message] of messages.entries()) {
    if (message === null || typeof message !== 'object') continue;
    const role = typeof message.role === 'string' ? message.role : 'user';
    const content = flattenContent(message.content);
    if (role === 'tool') {
      const entry = { role, content };
      if (typeof message.tool_call_id === 'string') entry.tool_call_id = message.tool_call_id;
      if (typeof message.name === 'string') entry.name = message.name;
      out.push(entry);
      continue;
    }
    if (role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      const { calls, notes } = sanitizeToolCalls(message.tool_calls, onDegrade, messageIndex);
      if (calls.length === 0) {
        if (content !== '') out.push({ role, content });
        continue;
      }
      const entry = { role, content: notes.length === 0 ? content : [content, ...notes].filter((s) => s !== '').join('\n\n') };
      entry.tool_calls = calls;
      out.push(entry);
      continue;
    }

    const multimodal = toMultimodalContent(message.content);
    if (multimodal !== null) {
      out.push({ role, content: multimodal });
      continue;
    }
    if (content === '') continue;
    out.push({ role, content });
  }
  return out;
}

const DEGRADE_SNIPPET_MAX = 240;

function firstJsonValue(text) {
  const begin = text.search(/[{[]/);
  if (begin < 0) return null;
  const open = text[begin];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = begin; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        const raw = text.slice(begin, i + 1);
        try {
          return { value: JSON.parse(raw), raw, end: i + 1 };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function normalizeToolArguments(raw) {
  if (raw !== null && typeof raw === 'object') {
    return { arguments: JSON.stringify(raw), degrade: 'arguments-object', rest: '' };
  }
  if (typeof raw !== 'string') return { arguments: '{}', degrade: 'arguments-empty', rest: '' };
  const text = raw.trim();
  if (text === '') return { arguments: '{}', degrade: 'arguments-empty', rest: '' };
  try {
    const value = JSON.parse(text);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return { arguments: text, degrade: null, rest: '' };
    }
    return { arguments: JSON.stringify({ value }), degrade: 'arguments-not-object', rest: '' };
  } catch {
  }
  const head = firstJsonValue(text);
  if (head !== null && head.value !== null && typeof head.value === 'object' && !Array.isArray(head.value)) {
    return { arguments: JSON.stringify(head.value), degrade: 'arguments-concat', rest: text.slice(head.end).trim() };
  }
  return { arguments: '{}', degrade: 'arguments-unparsable', rest: text };
}

function sanitizeToolCalls(toolCalls, onDegrade, messageIndex) {
  const calls = [];
  const notes = [];
  for (const [index, raw] of toolCalls.entries()) {
    if (raw === null || typeof raw !== 'object') {
      onDegrade({ messageIndex, index, kind: 'tool-call-dropped', reason: 'not-an-object' });
      continue;
    }
    const fn = raw.function !== null && typeof raw.function === 'object' ? raw.function : raw;
    const name = typeof fn.name === 'string' ? fn.name : typeof raw.name === 'string' ? raw.name : '';
    if (name === '') {
      onDegrade({ messageIndex, index, kind: 'tool-call-dropped', reason: 'no-name' });
      continue;
    }
    const { arguments: args, degrade, rest } = normalizeToolArguments(fn.arguments);
    const extraFields = Object.keys(raw).filter((k) => !['id', 'type', 'function', 'name'].includes(k));
    const call = { type: 'function', function: { name, arguments: args } };
    if (typeof raw.id === 'string' && raw.id !== '') call.id = raw.id;
    calls.push(call);
    if (degrade !== null) {
      const snippet = rest.length > DEGRADE_SNIPPET_MAX ? `${rest.slice(0, DEGRADE_SNIPPET_MAX)}…` : rest;
      onDegrade({
        messageIndex,
        index,
        kind: 'tool-call-arguments',
        tool: name,
        reason: degrade,
        rawChars: typeof fn.arguments === 'string' ? fn.arguments.length : 0,
        keptChars: args.length,
        droppedFields: extraFields,
        snippetChars: snippet.length,
      });
      if (snippet !== '') {
        notes.push(`[tool: ${name} ← 未合并进 arguments 的参数片段：${snippet}]`);
      } else {
        notes.push(`[tool: ${name} ← arguments 无法解析（${degrade}），已按空对象处理]`);
      }
    } else if (extraFields.length > 0) {
      onDegrade({ messageIndex, index, kind: 'tool-call-fields', tool: name, droppedFields: extraFields });
    }
  }
  return { calls, notes };
}

function toMultimodalContent(content) {
  if (!Array.isArray(content)) return null;
  const parts = [];
  let hasImage = false;
  for (const part of content) {
    if (part === null || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string' && part.text !== '') {
      parts.push({ type: 'text', text: part.text });
      continue;
    }
    if (part.type === 'image' || part.type === 'image_url') {
      const url = extractImageUrl(part);
      if (url === null) continue;
      hasImage = true;
      parts.push({ type: 'image_url', image_url: { url } });
    }
  }
  return hasImage ? parts : null;
}

function flattenContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
      continue;
    }
    if (part === null || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
      continue;
    }
    if (part.type === 'image' && extractImageUrl(part) !== null) {
      parts.push('[图片]');
      continue;
    }
    if (part.type === 'image' || part.type === 'image_url') {
      parts.push('[图片：格式无法识别，已忽略]');
    }
  }
  return parts.join('');
}

function extractImageUrl(part) {
  if (part.type === 'image_url') {
    const url = part.image_url?.url ?? part.image_url;
    if (typeof url === 'string' && url !== '') return url;
    return null;
  }
  if (typeof part.data === 'string' && part.data !== '') {
    const mime = typeof part.mimeType === 'string' && part.mimeType !== '' ? part.mimeType : 'image/png';
    return `data:${mime};base64,${part.data}`;
  }
  if (typeof part.url === 'string' && part.url !== '') return part.url;
  return null;
}

export function collectImageUrls(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user' || !Array.isArray(m.content)) continue;
    const urls = [];
    for (const part of m.content) {
      if (part === null || typeof part !== 'object') continue;
      if (part.type !== 'image' && part.type !== 'image_url') continue;
      const url = extractImageUrl(part);
      if (url !== null) urls.push(url);
    }
    return urls;
  }
  return [];
}

// 同一会话的多次请求使用同一个 session_id。
export function deriveSessionId(body, explicit) {
  if (typeof explicit === 'string' && explicit !== '') return explicit;
  if (typeof body?.user === 'string' && body.user !== '') return `user-${simpleHash(body.user)}`;
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const first = messages.find((m) => m !== null && typeof m === 'object');
  const seed = first === undefined ? '' : flattenContent(first.content);
  return seed === '' ? `sess-${Date.now().toString(36)}` : `conv-${simpleHash(seed)}`;
}

export function simpleHash(input) {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function resolveModelKey(body) {
  const model = body?.model;
  if (typeof model === 'string' && model !== '') return normalizeModelKey(model);
  return 'pro';
}

function resolveModelCapabilities(modelKey) {
  const info = FALLBACK_QWENWORK_MODELS.find((m) => m.id === modelKey);
  if (info === undefined) return { isVl: false, isReasoning: false };
  return { isVl: info.supportsImages === true, isReasoning: true };
}

function buildOpenAiChunk({ model, id, created, delta, finishReason, usage }) {
  const outDelta = {};
  if (delta?.content !== undefined) outDelta.content = delta.content;
  if (delta?.reasoning !== undefined) outDelta.reasoning_content = delta.reasoning;
  if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
    outDelta.tool_calls = delta.tool_calls;
  }
  if (Object.keys(outDelta).length === 0 && finishReason === undefined) outDelta.role = 'assistant';
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta: outDelta,
        finish_reason: finishReason ?? null,
      },
    ],
    ...(usage == null ? {} : { usage }),
  };
}

function makeChatError(status, message, errorType, extra = {}) {
  return Object.assign(new Error(message), {
    status,
    errorType,
    ...(extra.code === undefined ? {} : { code: extra.code }),
    ...(extra.retryAfter === undefined ? {} : { retryAfter: extra.retryAfter }),
  });
}

function errorTypeFor(failure) {
  if (failure.code === 'AUTH') return 'authentication_error';
  if (failure.code === 'QUOTA_EXCEEDED') return 'insufficient_quota';
  if (failure.status === 429) return 'rate_limit_error';
  return 'api_error';
}

async function* runQwenWorkChatStream(body, opts = {}) {
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const firstContentTimeoutMs = opts.firstContentTimeoutMs ?? FIRST_CONTENT_TIMEOUT_MS;
  const headerTimeoutMs = opts.headerTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS;
  const retryBaseDelayMs = opts.retryBaseDelayMs ?? UPSTREAM_RETRY_BASE_DELAY_MS;
  const log = opts.logger ?? {};
  const reqT0 = Date.now();
  const requestId = crypto.randomUUID();
  const trace = (event, data = {}) => appendTrace(event, { requestId, ...data });

  trace('request-in', { mode: 'in-process' });
  const reject = (reason, status, message, type) => {
    trace('reject', { reason, status, ms: Date.now() - reqT0, message });
    throw makeChatError(status, message, type);
  };

  if (body === null || typeof body !== 'object') {
    reject('invalid-body', 400, 'request body must be an object', 'invalid_request_error');
  }
  const messages = toQwenWorkMessages(body, { onDegrade: (info) => trace('convert-degrade', info) });
  if (messages.length === 0) {
    reject('no-messages', 400, 'messages is required', 'invalid_request_error');
  }
  // 上游以最后一条 user 消息作为 chat_context.text。
  if (!messages.some((m) => m.role === 'user')) {
    reject('no-user-message', 400, 'messages must contain at least one user message', 'invalid_request_error');
  }

  const modelKey = resolveModelKey(body);
  const sessionId = deriveSessionId(body, undefined);
  let resolved;
  try {
    resolved = await opts.resolveSession();
  } catch (error) {
    log.warn?.('dsh-qwenwork-connect: could not build signer session', safeMessage(error));
    reject('signer-session', 503, safeMessage(error), 'authentication_error');
  }
  const { session, fetchImpl: gatewayFetch } = resolved;

  const upstreamAbort = new AbortController();
  const callerSignal = opts.signal;
  const onCallerAbort = () => {
    try {
      upstreamAbort.abort(callerSignal?.reason ?? 'caller aborted');
    } catch {
    }
  };
  if (callerSignal !== undefined && callerSignal !== null) {
    if (callerSignal.aborted === true) onCallerAbort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const upstreamRequestIds = {};
  let upstream;
  try {
    const capabilities = resolveModelCapabilities(modelKey);
    const bodyJson = buildInferBody({
      messages,
      modelKey,
      sessionId,
      tools: body?.tools,
      isVl: capabilities.isVl,
      isReasoning: capabilities.isReasoning,
      imageUrls: collectImageUrls(body),
      maxOutputTokens: resolveOutputCeiling(body),
    });
    upstream = await fetchUpstreamWithRetry(session, bodyJson, modelKey, log, {
      signal: upstreamAbort.signal,
      fetchImpl: opts.fetchImpl ?? gatewayFetch,
      headerTimeoutMs,
      retryBaseDelayMs,
    });
    for (const name of ['x-request-id', 'x-acs-request-id', 'request-id', 'x-trace-id', 'x-correlation-id', 'traceparent']) {
      const value = upstream.headers.get(name);
      if (value !== null) upstreamRequestIds[name] = value;
    }
    trace('upstream-headers', {
      ms: Date.now() - reqT0,
      status: upstream.status,
      model: modelKey,
      upstreamSessionId: sessionId,
      upstreamRequestIds,
      contentType: upstream.headers.get('content-type'),
    });
  } catch (error) {
    if (callerSignal !== undefined && callerSignal !== null) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
    const rawCode = String(error?.code ?? error?.cause?.code ?? '');
    const msg = safeMessage(error);
    const isTransport = /^(?:NGHTTP2_|UND_ERR_|ECONNRESET|EPIPE|ENOTFOUND|ECONNREFUSED)/i.test(rawCode) || /NGHTTP2_|UND_ERR_|ECONNRESET|fetch failed/i.test(msg);
    trace('upstream-fail', { ms: Date.now() - reqT0, error: msg });
    log.warn?.('dsh-qwenwork-connect: upstream request failed', msg);
    throw makeChatError(502, msg, 'api_error', { code: isTransport ? 'TRANSPORT' : 'SERVER' });
  }

  if (!upstream.ok) {
    if (callerSignal !== undefined && callerSignal !== null) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
    const text = await upstream.text().catch(() => '');
    const failure = classifyUpstreamFailure({
      status: upstream.status,
      ...parseUpstreamFailureText(text),
    });
    trace('upstream-rejected', {
      ms: Date.now() - reqT0,
      status: upstream.status,
      code: failure.code,
      retryAfter: failure.retryAfter ?? null,
    });
    log.warn?.(
      `dsh-qwenwork-connect: upstream rejected (${upstream.status}/${failure.code})`,
    );
    throw makeChatError(failure.status, safeMessage(failure.message), errorTypeFor(failure), {
      code: failure.code,
      retryAfter: failure.retryAfter,
    });
  }

  const chunkId = `chatcmpl-${requestId}`;
  const created = Math.floor(Date.now() / 1000);
  const parser = new SseParser();
  let finished = false;
  let errored = false;
  let usage = null;
  let usageEmitted = false;
  const startedAt = Date.now();
  let firstContentAt = null;
  let outputChars = 0;
  let thinkingChars = 0;
  let toolCallsEmitted = false;
  let lastChunkAt = null;
  let upstreamChunks = 0;
  let upstreamBytes = 0;
  const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
  const streamDiagnostics = () => ({
    responseId: chunkId,
    upstreamSessionId: sessionId,
    upstreamRequestIds,
    lastChunkAt: lastChunkAt === null ? null : new Date(lastChunkAt).toISOString(),
    idleMs: Date.now() - (lastChunkAt ?? startedAt),
    upstreamChunks,
    upstreamBytes,
    outputChars,
    thinkingChars,
    toolCallsEmitted,
    usageSeen: usage !== null,
    eventLoopDelayMs: eventLoopDelay.max === 0 ? null : {
      resolutionMs: 20,
      max: eventLoopDelay.max / 1e6,
      p99: eventLoopDelay.percentile(99) / 1e6,
    },
  });

  const handlePayload = (payload) => {
    const out = [];
    const frame = parseQwenWorkFrame(payload);
    if (frame.kind === 'skip') return { keepGoing: true, chunks: out };
    if (frame.kind === 'error') {
      const failure = classifyUpstreamFailure(frame.error);
      const message = formatFailureMessage(failure);
      trace('upstream-error-frame', {
        code: failure.code,
        status: failure.status,
        retryAfter: failure.retryAfter ?? null,
      });
      out.push({
        error: { message, type: errorTypeFor(failure), code: failure.code },
      });
      errored = true;
      return { keepGoing: false, chunks: out };
    }
    if (frame.rawUsage !== undefined) {
      const parsed = parseRawUsage(frame.rawUsage);
      if (parsed !== null) {
        const isZero =
          parsed.prompt_tokens === 0 &&
          parsed.completion_tokens === 0 &&
          parsed.total_tokens === 0;
        if (usage === null || !isZero) {
          usage = parsed;
        }
      }
    }
    if (frame.delta !== undefined && Object.keys(frame.delta).length > 0) {
      if (typeof frame.delta.content === 'string' && frame.delta.content !== '') {
        if (firstContentAt === null) {
          firstContentAt = Date.now();
          trace('first-content', { ms: firstContentAt - reqT0 });
        }
        outputChars += frame.delta.content.length;
      }
      if (typeof frame.delta.reasoning === 'string' && frame.delta.reasoning !== '') {
        thinkingChars += frame.delta.reasoning.length;
      }
      if (Array.isArray(frame.delta.tool_calls) && frame.delta.tool_calls.length > 0) {
        toolCallsEmitted = true;
      }
      out.push(buildOpenAiChunk({ model: modelKey, id: chunkId, created, delta: frame.delta }));
    }
    if (frame.finishReason !== null && frame.finishReason !== undefined) {
      let reason = frame.finishReason;
      if (toolCallsEmitted && (reason === 'stop' || reason === 'end')) reason = 'tool_calls';
      if (!toolCallsEmitted && outputChars === 0) {
        trace('empty-answer', { ms: Date.now() - reqT0, thinkingChars });
        out.push({
          error: {
            message: `upstream finished without any answer (thinking ${thinkingChars} chars, no content, no tool calls)`,
            type: 'empty_answer',
          },
        });
        reason = 'network_error';
      }
      out.push(
        buildOpenAiChunk({
          model: modelKey,
          id: chunkId,
          created,
          finishReason: reason,
          usage,
        }),
      );
      if (usage !== null) usageEmitted = true;
      finished = true;
      return { keepGoing: usage === null && reason !== 'network_error', chunks: out };
    }
    if (finished && usage !== null && !usageEmitted) {
      out.push({
        id: chunkId,
        object: 'chat.completion.chunk',
        created,
        model: modelKey,
        choices: [],
        usage,
      });
      usageEmitted = true;
      return { keepGoing: false, chunks: out };
    }
    return { keepGoing: true, chunks: out };
  };

  const idleTimer = { current: null };
  let idleFired = false;
  let idleDeadlineMs = firstContentTimeoutMs;
  const armIdle = (deadlineMs = idleTimeoutMs) => {
    clearTimeout(idleTimer.current);
    idleDeadlineMs = deadlineMs;
    const dueAt = performance.now() + deadlineMs;
    idleTimer.current = setTimeout(() => {
      idleFired = true;
      trace('idle-watchdog-fired', {
        ms: Date.now() - reqT0,
        deadlineMs,
        watchdogDelayMs: Math.max(0, performance.now() - dueAt),
        ...streamDiagnostics(),
      });
      try {
        upstreamAbort.abort('upstream idle timeout');
      } catch {
      }
    }, deadlineMs);
  };

  try {
    eventLoopDelay.enable();
    armIdle(firstContentTimeoutMs);
    if (upstream.body === null) {
      throw new Error('upstream response body is null');
    }
    const decoder = new TextDecoder('utf-8');
    let keepGoing = true;
    for await (const chunk of upstream.body) {
      if (callerSignal?.aborted === true || idleFired) break;
      lastChunkAt = Date.now();
      upstreamChunks += 1;
      upstreamBytes += chunk.byteLength;
      armIdle();
      if (upstreamChunks === 1) {
        trace('first-upstream-chunk', { ms: lastChunkAt - reqT0, bytes: chunk.byteLength });
      }
      const payloads = parser.push(decoder.decode(chunk, { stream: true }));
      for (const payload of payloads) {
        const result = handlePayload(payload);
        for (const out of result.chunks) yield out;
        if (!result.keepGoing) {
          keepGoing = false;
          break;
        }
      }
      if (!keepGoing) break;
    }
    if (keepGoing && callerSignal?.aborted !== true && !idleFired && !parser.done) {
      for (const payload of parser.flush()) {
        const result = handlePayload(payload);
        for (const out of result.chunks) yield out;
        if (!result.keepGoing) break;
      }
    }

    if (idleFired) {
      yield {
        error: {
          message: `upstream idle timeout: no data for ${idleDeadlineMs}ms`,
          type: 'api_error',
        },
      };
      return;
    }

    if (callerSignal?.aborted !== true && !errored) {
      if (!finished) {
        if (outputChars > 0 || toolCallsEmitted) {
          trace('truncated', { ms: Date.now() - reqT0, outputChars, thinkingChars });
          yield buildOpenAiChunk({
            model: modelKey,
            id: chunkId,
            created,
            finishReason: 'length',
            usage,
          });
        } else {
          trace('empty-answer', { ms: Date.now() - reqT0, thinkingChars });
          yield {
            error: {
              message: `upstream ended without any answer (thinking ${thinkingChars} chars, no content, no tool calls)`,
              type: 'empty_answer',
            },
          };
          yield buildOpenAiChunk({
            model: modelKey,
            id: chunkId,
            created,
            finishReason: 'network_error',
            usage,
          });
        }
      } else if (usage !== null && !usageEmitted) {
        yield {
          id: chunkId,
          object: 'chat.completion.chunk',
          created,
          model: modelKey,
          choices: [],
          usage,
        };
      }
    }
  } catch (error) {
    if (idleFired) {
      yield {
        error: {
          message: `upstream idle timeout: no data for ${idleDeadlineMs}ms`,
          type: 'api_error',
        },
      };
      return;
    }
    if (callerSignal?.aborted === true) {
      throw error;
    }
    log.warn?.('dsh-qwenwork-connect: upstream stream interrupted', safeMessage(error));
    yield { error: { message: safeMessage(error), type: 'api_error' } };
    yield buildOpenAiChunk({
      model: modelKey,
      id: chunkId,
      created,
      finishReason: outputChars > 0 || toolCallsEmitted ? 'length' : 'network_error',
      usage,
    });
  } finally {
    clearTimeout(idleTimer.current);
    if (callerSignal !== undefined && callerSignal !== null) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
    eventLoopDelay.disable();
    trace('stream-end', {
      ms: Date.now() - reqT0,
      callerAborted: callerSignal?.aborted === true,
      errored,
      finished,
      idleFired,
      abortReason: upstreamAbort.signal.aborted ? safeMessage(upstreamAbort.signal.reason) : null,
      ...streamDiagnostics(),
    });
    if (firstContentAt !== null && !errored) {
      const endedAt = Date.now();
      const genMs = endedAt - firstContentAt;
      recordSample({
        ttftMs: firstContentAt - startedAt,
        charsPerSec: genMs > 0 ? (outputChars / genMs) * 1000 : 0,
        totalMs: endedAt - startedAt,
        outputChars,
      });
    }
  }
}

export function createQwenWorkChatClient(deps = {}) {
  const signerFactory = deps.signerFactory ?? createSignerSession;
  let sessionPromise = null;
  let sessionToken = null;
  let gatewayFetch = globalThis.fetch;

  async function resolveSession() {
    const credential = await deps.getCredential();
    if (credential === undefined || credential === null) {
      throw new Error('未找到千问办公登录凭据，请先登录一次');
    }
    const token = credential?.token ?? '';
    if (sessionPromise !== null && token !== '' && token === sessionToken) {
      return { session: await sessionPromise, fetchImpl: gatewayFetch };
    }
    resetSession();
    sessionToken = token;
    const resolvedEndpoint = deps.endpoint ?? resolveGatewayEndpoint(credential);
    gatewayFetch = deps.fetchImpl ?? relaxTlsForVpc(resolvedEndpoint);
    sessionPromise = signerFactory({
      credential,
      endpoint: resolvedEndpoint,
      ...(deps.identity === undefined ? {} : { identity: deps.identity }),
    });
    sessionPromise.catch(() => {
      sessionPromise = null;
      sessionToken = null;
    });
    return { session: await sessionPromise, fetchImpl: gatewayFetch };
  }

  function resetSession() {
    const previous = sessionPromise;
    sessionPromise = null;
    sessionToken = null;
    if (previous !== null) {
      previous.then((s) => s.dispose?.()).catch(() => {});
    }
  }

  return {
    stream(body, callOpts = {}) {
      return runQwenWorkChatStream(body, {
        logger: deps.logger,
        idleTimeoutMs: callOpts.idleTimeoutMs ?? deps.idleTimeoutMs,
        firstContentTimeoutMs: callOpts.firstContentTimeoutMs ?? deps.firstContentTimeoutMs,
        headerTimeoutMs: callOpts.headerTimeoutMs ?? deps.headerTimeoutMs,
        retryBaseDelayMs: callOpts.retryBaseDelayMs ?? deps.retryBaseDelayMs,
        fetchImpl: callOpts.fetchImpl ?? deps.fetchImpl,
        signal: callOpts.signal,
        resolveSession,
      });
    },
    resetSession,
    dispose: resetSession,
  };
}

export async function* streamQwenWorkChat(body, opts = {}) {
  const signerFactory = opts.signerFactory ?? createSignerSession;
  let ownedSession = null;

  async function resolveSession() {
    const credential = typeof opts.getCredential === 'function'
      ? await opts.getCredential()
      : opts.credential;
    if (credential === undefined || credential === null) {
      throw new Error('未找到千问办公登录凭据，请先登录一次');
    }
    const resolvedEndpoint = opts.endpoint ?? resolveGatewayEndpoint(credential);
    const fetchImpl = opts.fetchImpl ?? relaxTlsForVpc(resolvedEndpoint);
    ownedSession = await signerFactory({
      credential,
      endpoint: resolvedEndpoint,
      ...(opts.identity === undefined ? {} : { identity: opts.identity }),
    });
    return { session: ownedSession, fetchImpl };
  }

  try {
    yield* runQwenWorkChatStream(body, {
      logger: opts.logger,
      idleTimeoutMs: opts.idleTimeoutMs,
      firstContentTimeoutMs: opts.firstContentTimeoutMs,
      headerTimeoutMs: opts.headerTimeoutMs,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      fetchImpl: opts.fetchImpl,
      signal: opts.signal,
      resolveSession,
    });
  } finally {
    ownedSession?.dispose?.();
  }
}
