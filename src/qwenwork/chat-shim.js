import http from 'node:http';
import crypto from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

import { loopbackRequest } from './loopback.js';
import { safeMessage } from './web-status.js';
import {
  SseParser,
  parseQwenWorkFrame,
  parseRawUsage,
  encodeOpenAiChunk,
  SSE_DONE,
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

// shim 对外暴露的 OpenAI 兼容路径。
export const CHAT_COMPLETIONS_PATH = '/v1/chat/completions';

// 默认的上游流空闲上限（毫秒）。
export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;

// trace 实测发现的真实故障模式（见 analyze-slow-detail 的输出）：
export const FIRST_CONTENT_TIMEOUT_MS = 90_000;

export const RETRYABLE_STATUS = Object.freeze([408, 409, 425, 429, 500, 502, 503, 504]);

export const UPSTREAM_MAX_ATTEMPTS = 3;

export const UPSTREAM_RETRY_BASE_DELAY_MS = 400;

export function isRetryableStatus(status) {
  return RETRYABLE_STATUS.includes(status);
}

export const UPSTREAM_HEADER_TIMEOUT_MS = 180_000;

// ⚠️ 调用方必须保证这发生在「向客户端写任何 SSE 之前」——一旦响应开始，
async function fetchUpstreamWithRetry(session, bodyJson, modelKey, log, opts = {}) {
  const headerTimeoutMs = opts.headerTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS;
  const doFetch = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  let lastError = null;
  for (let attempt = 1; attempt <= UPSTREAM_MAX_ATTEMPTS; attempt++) {
// 每次尝试都重新签名：签名内含时间戳，重试时必须刷新，否则会被判过期。
    const signed = session.signInferRequest(bodyJson, { modelKey, modelSource: 'system' });
    let response;
// 响应头到手立刻 clearTimeout，header 超时从此不再约束 body 流。
    const headerAbort = new AbortController();
    let headerTimer = null;
    try {
// 响应头超时：上游不响应时明确失败，而不是让客户端无限等待。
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
// header 超时 = 180s。若重试，最坏 3×180s ≈ 9 分钟都耗在这一个请求上；
      const isTimeout = /timeout|aborted/i.test(safeMessage(error));
      if (attempt < UPSTREAM_MAX_ATTEMPTS && !isTimeout) {
        log.warn?.(
          `dsh-qwenwork-connect: upstream network error (attempt ${attempt}/${UPSTREAM_MAX_ATTEMPTS})`,
          safeMessage(error),
        );
        await delay(UPSTREAM_RETRY_BASE_DELAY_MS * attempt);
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
      await delay(UPSTREAM_RETRY_BASE_DELAY_MS * attempt);
      continue;
    }
    return response; // 最后一次仍失败：交给调用方按原状态码处理
  }
  if (lastError !== null) throw lastError;
  throw new Error('upstream retry loop exited unexpectedly');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function generateSharedSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

// SHA-256（固定 32 字节）再比较——既规避长度陷阱，又保留常量时间语义。
export function secretMatches(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string') return false;
  const a = crypto.createHash('sha256').update(received, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function extractBearer(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return undefined;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : undefined;
}

// **但 tool_calls 必须降级到上游转换器能吃的形态**（t4 定位的 400 根因）：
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

// 实测结论（见 research/probes-2026-09-14/probe-image-format.mjs 的变体对照）：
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

// 多轮对话的关键：同一会话的多次请求必须带**同一个** `session_id`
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

// models.js 的静态目录（其注释注明取自 App `rawModels` 的 `is_vl` 等实测值）：
function resolveModelCapabilities(modelKey) {
  const info = FALLBACK_QWENWORK_MODELS.find((m) => m.id === modelKey);
  if (info === undefined) return { isVl: false, isReasoning: false };
  return { isVl: info.supportsImages === true, isReasoning: true };
}

export function createChatShimHandler(deps) {
  const idleTimeoutMs = deps.getIdleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
// 上游「响应头」等待上限。默认 60s；测试可传更小值验证不悬挂。
  const headerTimeoutMs = deps.getHeaderTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS;
  const log = deps.logger ?? {};
  const signerFactory = deps.signerFactory ?? createSignerSession;
// 否则在此处生成——保证「无密钥即拒绝」始终成立，密钥绝不缺省为空。
  const sharedSecret = deps.sharedSecret ?? generateSharedSecret();
  let sessionPromise = null;
// 会话对应的 token，用于在凭据变更时失效。
  let sessionToken = null;
  let gatewayFetch = globalThis.fetch;
  async function getSession() {
    const credential = await deps.getCredential();
    const token = credential?.token ?? '';
    if (sessionPromise !== null && token !== '' && token === sessionToken) return sessionPromise;
    if (sessionPromise !== null) {
      sessionPromise.then((s) => s.dispose?.()).catch(() => {});
    }
    sessionToken = token;
    const resolvedEndpoint = deps.endpoint ?? resolveGatewayEndpoint(credential);
    gatewayFetch = relaxTlsForVpc(resolvedEndpoint);
    sessionPromise = signerFactory({
      credential,
      endpoint: resolvedEndpoint,
      ...(deps.identity === undefined ? {} : { identity: deps.identity }),
    });
    sessionPromise.catch(() => {
      sessionPromise = null;
      sessionToken = null;
    });
    return sessionPromise;
  }
  return async function handleChatShim(req, res) {
    const reqT0 = Date.now();
    const requestId = crypto.randomUUID();
    const trace = (event, data = {}) => appendTrace(event, { requestId, ...data });
    trace('request-in', { method: req.method, url: req.url });
    let stage = 'request-in';
    let settled = false;
    const reject = (reason, status, message, type) => {
      stage = `reject:${reason}`;
// 一条终止记录，否则下游统计会重复计数。
      if (!settled) {
        settled = true;
        trace('reject', { reason, status, ms: Date.now() - reqT0, message });
      }
      jsonError(res, status, message, type);
    };
    res.on('close', () => {
      if (settled) return;
      trace('request-end', {
        stage,
        ended: res.writableEnded === true,
        ms: Date.now() - reqT0,
      });
      settled = true;
    });
    if (req.method !== 'POST') {
      reject('method', 405, 'method not allowed', 'invalid_request_error');
      return;
    }
    if (!loopbackRequest(req)) {
      reject('loopback', 403, 'request-not-trusted', 'permission_error');
      return;
    }
    if (!secretMatches(extractBearer(req), sharedSecret)) {
      reject('auth', 401, 'unauthorized', 'authentication_error');
      return;
    }
    let raw;
    try {
      raw = await readBody(req);
    } catch (error) {
// 超上限与「客户端中途挂断」都从这里出来，必须分开记。
      const oversize = /too large/i.test(safeMessage(error));
      reject(oversize ? 'body-too-large' : 'body-read-failed', 413, safeMessage(error), 'invalid_request_error');
      return;
    }
    stage = 'body-read';
    let body;
    try {
      body = JSON.parse(raw === '' ? '{}' : raw);
    } catch {
      reject('invalid-json', 400, 'request body is not valid JSON', 'invalid_request_error');
      return;
    }
    stage = 'body-parsed';
    const messages = toQwenWorkMessages(body, { onDegrade: (info) => trace('convert-degrade', info) });
    if (messages.length === 0) {
      reject('no-messages', 400, 'messages is required', 'invalid_request_error');
      return;
    }
// 必须至少有一条 user 消息：上游以「最后一条 user 消息」作为 chat_context.text，
    if (!messages.some((m) => m.role === 'user')) {
      reject('no-user-message', 400, 'messages must contain at least one user message', 'invalid_request_error');
      return;
    }
    const modelKey = resolveModelKey(body);
    const sessionId = deriveSessionId(body, undefined);
    let session;
    try {
      session = await getSession();
    } catch (error) {
      log.warn?.('dsh-qwenwork-connect: chat shim could not build signer session', safeMessage(error));
      reject('signer-session', 503, safeMessage(error), 'authentication_error');
      return;
    }
    stage = 'session-ready';

// ⚠️ `upstreamAbort` 必须在此**声明**（下方多处引用它）：它的声明位置曾晚于
    const upstreamAbort = new AbortController();
    let upstream;
    const upstreamRequestIds = {};
    try {
// tools 必须一并透传：否则模型收不到工具 schema，会编造自由文本格式。
      const capabilities = resolveModelCapabilities(modelKey);
      const bodyJson = buildInferBody({
        messages,
        modelKey,
        sessionId,
        tools: body?.tools,
        isVl: capabilities.isVl,
        isReasoning: capabilities.isReasoning,
// ⚠️ t7 实测：该字段**无实际作用**，真正生效的通道是 messages[].content[]
        imageUrls: collectImageUrls(body),
        maxOutputTokens: resolveOutputCeiling(body),
      });
      stage = 'upstream-fetch';
      upstream = await fetchUpstreamWithRetry(session, bodyJson, modelKey, log, {
        signal: upstreamAbort.signal,
        fetchImpl: gatewayFetch,
        ...(headerTimeoutMs === undefined ? {} : { headerTimeoutMs }),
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
      settled = true;
      trace('upstream-fail', { ms: Date.now() - reqT0, error: safeMessage(error) });
      log.warn?.('dsh-qwenwork-connect: upstream request failed', safeMessage(error));
      jsonError(res, 502, safeMessage(error), 'api_error');
      return;
    }
    stage = 'upstream-headers';
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '');
      const failure = classifyUpstreamFailure({
        status: upstream.status,
        ...parseUpstreamFailureText(text),
      });
      settled = true;
      trace('upstream-rejected', {
        ms: Date.now() - reqT0,
        status: upstream.status,
        code: failure.code,
        retryAfter: failure.retryAfter ?? null,
      });
      log.warn?.(
        `dsh-qwenwork-connect: upstream rejected (${upstream.status}/${failure.code})`,
      );
      jsonError(res, failure.status, safeMessage(failure.message), errorTypeFor(failure));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
// 明确禁止缓冲，保证真流式
      'X-Accel-Buffering': 'no',
    });
    settled = true;
    const chunkId = `chatcmpl-${requestId}`;
    const created = Math.floor(Date.now() / 1000);
    const parser = new SseParser();
    let finished = false;
    let clientGone = false;
// 上游在流中途报错；置位后不得再补正常收尾帧，否则会掩盖真实错误。
    let errored = false;
    let usage = null;
    const startedAt = Date.now();
    let firstContentAt = null;
// 累加的正文长度（不含思考链）——速率只看正文，否则思考会虚高。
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
// 见 FIRST_CONTENT_TIMEOUT_MS 的文档（trace 实测的排队态卡死模式）。

    res.on('close', () => {
      clientGone = true;
      try {
        upstreamAbort.abort('client disconnected');
      } catch {
      }
    });
    const write = (text) => {
      if (clientGone || res.writableEnded) return false;
      try {
        res.write(text);
        return true;
      } catch {
        clientGone = true;
        return false;
      }
    };
    const handlePayload = (payload) => {
      const frame = parseQwenWorkFrame(payload);
      if (frame.kind === 'skip') return true;
      if (frame.kind === 'error') {
// 终止读取。否则下游会把「错误」误读成「正常结束但内容为空」，
        const failure = classifyUpstreamFailure(frame.error);
        const message = formatFailureMessage(failure);
        trace('upstream-error-frame', {
          code: failure.code,
          status: failure.status,
          retryAfter: failure.retryAfter ?? null,
        });
        write(
          `data: ${JSON.stringify({
            error: { message, type: errorTypeFor(failure), code: failure.code },
          })}\n\n`,
        );
        errored = true;
        return false;
      }
      if (frame.rawUsage !== undefined) {
        usage = parseRawUsage(frame.rawUsage);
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
        write(encodeOpenAiChunk({ model: modelKey, id: chunkId, created, delta: frame.delta }));
      }
      if (frame.finishReason !== null && frame.finishReason !== undefined) {
        let reason = frame.finishReason;
        if (toolCallsEmitted && (reason === 'stop' || reason === 'end')) reason = 'tool_calls';
// 报错才能让它重试——实测过 340 秒思考、9.5 万字符思考链、0 正文。
        if (!toolCallsEmitted && outputChars === 0) {
          trace('empty-answer', { ms: Date.now() - reqT0, thinkingChars });
          write(
            `data: ${JSON.stringify({
              error: {
                message: `upstream finished without any answer (thinking ${thinkingChars} chars, no content, no tool calls)`,
                type: 'empty_answer',
              },
            })}\n\n`,
          );
          reason = 'network_error';
        }
        write(
          encodeOpenAiChunk({
            model: modelKey,
            id: chunkId,
            created,
            finishReason: reason,
            usage,
          }),
        );
        finished = true;
// 已带 usage 时无需再补一帧；否则继续读，等可能的 raw_usage 帧。
        return usage === null;
      }
      return true;
    };
    const idleTimer = { current: null };
    let idleFired = false;
    const armIdle = (deadlineMs = idleTimeoutMs) => {
      clearTimeout(idleTimer.current);
      const dueAt = performance.now() + deadlineMs;
      idleTimer.current = setTimeout(() => {
// ⚠️ 关键：必须**先给客户端一个明确结果**，再收摊。
        idleFired = true;
        trace('idle-watchdog-fired', {
          ms: Date.now() - reqT0,
          deadlineMs,
          watchdogDelayMs: Math.max(0, performance.now() - dueAt),
          ...streamDiagnostics(),
        });
        if (!res.writableEnded) {
          try {
            res.write(
              `data: ${JSON.stringify({
                error: {
// DSH pi-ai 按错误消息识别 TIMEOUT，由宿主策略控制重试。
                  message: `upstream idle timeout: no data for ${deadlineMs}ms`,
                  type: 'api_error',
                },
              })}\n\n`,
            );
            res.write(SSE_DONE);
          } catch {
          }
        }
        clientGone = true;
        try {
          upstreamAbort.abort('upstream idle timeout');
        } catch {
        }
      }, deadlineMs);
    };
    try {
      eventLoopDelay.enable();
      armIdle(FIRST_CONTENT_TIMEOUT_MS);
      const decoder = new TextDecoder('utf-8');
      for await (const chunk of upstream.body) {
        if (clientGone) break;
        lastChunkAt = Date.now();
        upstreamChunks += 1;
        upstreamBytes += chunk.byteLength;
        armIdle();
        if (upstreamChunks === 1) {
          trace('first-upstream-chunk', { ms: lastChunkAt - reqT0, bytes: chunk.byteLength });
        }
        const payloads = parser.push(decoder.decode(chunk, { stream: true }));
        let keepGoing = true;
        for (const payload of payloads) {
          if (!handlePayload(payload)) {
            keepGoing = false;
            break;
          }
        }
        if (!keepGoing) break;
      }
      if (!clientGone && !parser.done) {
        for (const payload of parser.flush()) {
          if (!handlePayload(payload)) break;
        }
      }

// 否则 pi-ai 会一直等下去（"挂起"）。
      if (!clientGone) {
        if (errored) {
          write(SSE_DONE);
        } else {
          if (!finished) {
// 两种情况都必须给下游一个明确的结束信号，不能挂起。
            if (outputChars > 0 || toolCallsEmitted) {
              trace('truncated', { ms: Date.now() - reqT0, outputChars, thinkingChars });
              write(
                encodeOpenAiChunk({
                  model: modelKey,
                  id: chunkId,
                  created,
                  finishReason: 'length',
                  usage,
                }),
              );
            } else {
              trace('empty-answer', { ms: Date.now() - reqT0, thinkingChars });
              write(
                `data: ${JSON.stringify({
                  error: {
                    message: `upstream ended without any answer (thinking ${thinkingChars} chars, no content, no tool calls)`,
                    type: 'empty_answer',
                  },
                })}\n\n`,
              );
              write(
                encodeOpenAiChunk({
                  model: modelKey,
                  id: chunkId,
                  created,
                  finishReason: 'network_error',
                  usage,
                }),
              );
            }
          } else if (usage !== null) {
            write(
              `data: ${JSON.stringify({
                id: chunkId,
                object: 'chat.completion.chunk',
                created,
                model: modelKey,
                choices: [],
                usage,
              })}\n\n`,
            );
          }
          write(SSE_DONE);
        }
      }
    } catch (error) {
      log.warn?.('dsh-qwenwork-connect: upstream stream interrupted', safeMessage(error));
      if (!clientGone) {
        write(`data: ${JSON.stringify({ error: { message: safeMessage(error), type: 'api_error' } })}\n\n`);
        write(
          encodeOpenAiChunk({
            model: modelKey,
            id: chunkId,
            created,
            finishReason: outputChars > 0 || toolCallsEmitted ? 'length' : 'network_error',
            usage,
          }),
        );
        write(SSE_DONE);
      }
    } finally {
      clearTimeout(idleTimer.current);
      eventLoopDelay.disable();
      trace('stream-end', {
        ms: Date.now() - reqT0,
        clientGone,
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
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {
        }
      }
    }
  };
}

// 读取请求体，带大小上限。
function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const parts = [];
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        parts.length = 0;
        finish(reject, new Error('request body too large'));
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => finish(resolve, Buffer.concat(parts).toString('utf8')));
    req.on('error', (error) => finish(reject, error));
    req.on('close', () => finish(reject, new Error('request body was not delivered (client closed)')));
  });
}

function errorTypeFor(failure) {
  if (failure.code === 'AUTH') return 'authentication_error';
  if (failure.code === 'QUOTA_EXCEEDED') return 'insufficient_quota';
  if (failure.status === 429) return 'rate_limit_error';
  return 'api_error';
}

function jsonError(res, status, message, type) {
  if (res.writableEnded) return;
  const payload = JSON.stringify({ error: { message, type } });
  try {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
    });
    res.end(payload);
  } catch {
  }
}

export function startChatShim(deps) {
  const sharedSecret = deps.sharedSecret ?? generateSharedSecret();
  const handler = createChatShimHandler({ ...deps, sharedSecret });
  const server = http.createServer((req, res) => {
    if (!req.url || !req.url.startsWith(CHAT_COMPLETIONS_PATH)) {
      jsonError(res, 404, 'not found', 'invalid_request_error');
      return;
    }
    handler(req, res).catch(() => {
      jsonError(res, 500, 'internal error', 'api_error');
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}${CHAT_COMPLETIONS_PATH}`,
        port,
        sharedSecret,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}