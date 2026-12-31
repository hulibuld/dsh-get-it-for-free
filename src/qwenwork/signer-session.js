// `Cosy-Organization-Id` —— 与客户端 1.2.0 实测一致。

import { QwenAuthError, ErrorCode } from './errors.js';
import { buildCosyHeaders, encodeBody } from './cosy.js';
import { resolveCosyVersion, resolveMachineId } from './runtime-identity.js';
// 输入/输出上限的唯一定义处：与 models.js 声明的 contextWindow 必须一致
import { MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS } from './models.js';

export const DEFAULT_ENDPOINT = 'https://gateway.qwenwork.cn';

export const CLIENT_METADATA = Object.freeze({
  client_type: '6',
  business_product: 'qoder_work',
  business_type: 'agent',
  scene: 'assistant',
});

export const INFER_PATH =
  '/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1';

export async function createSignerSession(params) {
  const credential = params.credential;
  if (credential === null || typeof credential !== 'object') {
    throw new QwenAuthError(ErrorCode.CREDENTIALS_MISSING, '签名会话缺少凭据对象。', {
      recovery: '请先登录千问办公桌面应用，或检查凭据文件是否可读。',
    });
  }
  const identityOpts = {
    credential,
    ...(params.identity?.installRoot === undefined ? {} : { installRoot: params.identity.installRoot }),
    ...(params.identity?.env === undefined ? {} : { env: params.identity.env }),
  };
  const cosy = resolveCosyVersion(identityOpts);
  const machine = resolveMachineId(identityOpts);
  if (machine === null) {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MISSING,
      '无法确定签名所需的 machineId，签名将不被服务端接受。',
      {
        recovery:
          '凭据缺少 loginDeviceId。请重新登录千问办公应用；'
          + '或显式设置环境变量 QWEN_MACHINE_ID。',
        retryable: false,
      },
    );
  }
  const user = credential.user ?? {};
  const uid = String(user.uid ?? user.id ?? '');
  const token = typeof credential.token === 'string' ? credential.token : '';
  if (uid === '' || token === '') {
    throw new QwenAuthError(
      ErrorCode.CREDENTIALS_MISSING,
      '签名会话缺少 uid 或 token，无法构造 COSY 信封。',
      {
        recovery: '请重新登录千问办公以刷新凭据。',
        retryable: false,
      },
    );
  }
  const endpoint = params.endpoint ?? DEFAULT_ENDPOINT;
  const inferUrl = endpoint + INFER_PATH;
  return {
    endpoint,
    cosyVersion: cosy,
    machineId: machine,
    signInferRequest(bodyJson, opts = {}) {
      const wire = encodeBody(normalizeBodyInput(bodyJson));
      const { headers } = buildCosyHeaders({
        url: inferUrl,
        credential,
        machineId: machine.machineId,
        cosyVersion: cosy.version,
        body: wire,
        mode: 'chat',
        modelKey: opts.modelKey,
      });
      return { url: inferUrl, headers, body: wire, headerCount: Object.keys(headers).length };
    },
    signRequest(req) {
      const url = endpoint + req.path;
      const wire = typeof req.body === 'string' && req.body !== '' ? encodeBody(req.body) : '';
      const { headers } = buildCosyHeaders({
        url,
        credential,
        machineId: machine.machineId,
        cosyVersion: cosy.version,
        body: wire,
        mode: 'json',
      });
      return {
        url,
        headers,
        ...(wire === '' ? {} : { body: wire }),
        headerCount: Object.keys(headers).length,
      };
    },
    describe() {
      return {
        endpoint,
        cosyVersion: cosy,
        machineId: {
          source: machine.source,
          length: machine.machineId.length,
          masked: maskIdentifier(machine.machineId),
        },
        uidPresent: uid !== '',
      };
    },
    dispose() {},
  };
}

// 这里兼容对象入参，便于测试与探针直接传结构化 body。
function normalizeBodyInput(body) {
  if (typeof body === 'string') return body;
  if (body !== null && typeof body === 'object') return JSON.stringify(body);
  throw new QwenAuthError(
    ErrorCode.SCHEMA_INVALID,
    `签名会话的请求体必须是 JSON 字符串或对象（实际为 ${body === null ? 'null' : typeof body}）。`,
    {
      recovery: '请用 buildInferBody() 构造请求体，或传入等价的 JSON 字符串。',
      retryable: false,
    },
  );
}

// ⚠️ `messages` 必须在**顶层**。阶段 A-1 实测：嵌套在 `chat.messages` 会被
export function buildInferBody(params) {
  const modelKey = params.modelKey ?? 'pro';
  const modelSource = params.modelSource ?? 'system';
// 依据：上游计费按模型倍率 + 实际用量；实测 200K / 1M 两种声明扣费一致。
  const maxInput = params.maxInputTokens ?? MAX_INPUT_TOKENS;
  const maxOutput = params.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
  const lastUserText = lastUserContent(params.messages);
  const imageUrls = Array.isArray(params.imageUrls) ? params.imageUrls : [];
  const requestId = params.requestId ?? randomId();
  const isVl = params.isVl === true;
  const isReasoning = params.isReasoning === true;
  const customModel = params.customModel;
  const body = {
    request_id: requestId,
    request_set_id: params.requestSetId ?? requestId,
    chat_record_id: requestId,
// 多轮关联的前提：同一对话的多次请求必须复用同一个 session_id
    session_id: params.sessionId ?? `sess-${Date.now().toString(36)}`,
    stream: true,           // `stream:!0`
    chat_task: 'FREE_INPUT',
    chat_context: {
      text: lastUserText,
      features: [],
      extra: {
        context: [],
// `source`——它是历史字段、实测未影响上游，按「只增不减」保留。
        modelConfig: { key: modelKey, source: modelSource, is_reasoning: isReasoning },
        originalContent: lastUserText,
      },
      chatPrompt: '',
// 本字段 **实测完全无作用**，且 SDK 在 1.0.6 就写死 `null`
      imageUrls: imageUrls.length > 0 ? imageUrls : null,
    },
    is_reply: true,
    is_retry: false,
    source: 1,        // 数字 1（非字符串）——字面量检查命中 `source:1,version`
    version: '3',     // 字符串 "3"
    agent_id: 'agent_common',
// 正常聊天场景恒为 "common"。这是 SDK 自身的默认产出值，上游必然接受。
    task_id: params.taskId ?? 'common',
// 表达式与默认值的依据见 resolveSessionType()（含规格 §5.1 未确定项处理）。
    session_type: params.sessionType ?? resolveSessionType(),
    aliyun_user_type: '',   // 全 SDK 仅此一次出现，恒为空串
// ⚠️ model_config **不含** max_output_tokens —— 输出上限走 parameters.max_tokens。
    model_config: {
      key: modelKey,
      display_name: modelKey,
      model: '',
      format: 'openai',
      is_vl: isVl,
      is_reasoning: isReasoning,
      api_key: '',
      url: '',
      source: modelSource,
      max_input_tokens: maxInput,
    },
// SDK 从不发空字符串，规格 §5.2 亦标注「能否为 ""」未确定——因此这里默认
    ...(customModel === undefined || customModel === null ? {} : { custom_model: customModel }),
// 提示时为 `[]`——**不是** 1.0.6 的字符串 `""`（真实契约变化之一）。
    system: [],
    messages: params.messages,
// 工具定义必须透传：兼容 flat 与 wrapped 格式
    tools: normalizeToolsForWire(params.tools),
// `enable_thinking` 固定 true：千问办公网关强制思考，关不掉（2026-11-08
    parameters: { enable_thinking: true, max_tokens: maxOutput, context_length: maxInput },
// ── §3.13 business（**503 根因字段**）
    business: buildInferBusiness(),
  };
  return JSON.stringify(body);
}

function normalizeToolsForWire(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const out = [];
  for (const raw of tools) {
    if (raw === null || typeof raw !== 'object') continue;
    if (raw.type === 'function' && raw.function !== null && typeof raw.function === 'object') {
      const name = typeof raw.function.name === 'string' ? raw.function.name.trim() : '';
      if (name === '') continue;
      out.push({
        type: 'function',
        function: {
          name,
          ...(typeof raw.function.description === 'string' ? { description: raw.function.description } : {}),
          parameters: raw.function.parameters ?? raw.function.input_schema ?? { type: 'object', properties: {} },
        },
      });
      continue;
    }
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (name === '') continue;
    out.push({
      type: 'function',
      function: {
        name,
        ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
        parameters: raw.parameters ?? raw.input_schema ?? { type: 'object', properties: {} },
      },
    });
  }
  return out;
}

// 并不是同一份，因此**不能**把 `dg()` 的判定结果当作「千问办公的真实取值」。
export function resolveSessionType(env = process.env) {
  const fromEnv = env?.QODERCN_SESSION_TYPE;
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv;
  return 'qoder_work';
}

// 构造 1.2.0 的 `business` 字段（规格 §3.13；**503 的根因字段**，§1.1b.1 实测）。
function buildInferBusiness() {
  return {
    product: CLIENT_METADATA.business_product, // "qoder_work"（kpe 的 ZRe 分支）
    type: CLIENT_METADATA.business_type,       // "agent"（ZXe，恒不受 dg() 影响）
    stage: 'init',                             // SDK 常量 Spe
  };
}

function lastUserContent(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .filter((p) => p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('');
    }
  }
  return '';
}

function randomId() {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  } catch {
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function maskIdentifier(value) {
  if (typeof value !== 'string' || value === '') return '';
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}***${value.slice(-2)}`;
}

export { randomId, MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS };