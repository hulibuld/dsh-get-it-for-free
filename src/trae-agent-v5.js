/**
 * Trae CN agent-v5 encrypted chat transport (`POST /api/agent/v5/generate`).
 *
 * Since 2026-12-26 Trae CN began rejecting third-party traffic on the legacy
 * `/api/agent/v3/llm_utils_chat` endpoint with HTTP 403 +
 * `{"code":4011,"message":"access_rejected [U002]"}`. Official Trae CN 3.4.44+
 * uses `/api/agent/v5/generate` with an AES-256-GCM sealed body and translates
 * its SSE stream (`output_text_delta`, `reasoning_delta`, `tool_call_delta`,
 * `token_usage`, `request_completion`, `error`) into the named SSE events
 * (`output`, `token_usage`, `done`, `error`) consumed by `TraeAdapter`.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

export const TRAE_AGENT_V5_PATH = '/api/agent/v5/generate';
export const TRAE_AGENT_V5_CLIENT = Object.freeze({ version: '3.4.44', code: '20261222' });
export const V5_INPUT_TOKEN_BUDGET = 180_000;

const DEFAULT_BASE_KEY_HEX = '6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955';
const DEFAULT_CN_AGENT_HOST = 'https://trae-api-cn.mchost.guru';
const STALL_MS = 120_000;
const MAX_DISCOVERY_ROUNDS = 10;
const PROGRESS_EVENTS = new Set([
  'output_text_delta',
  'reasoning_delta',
  'tool_call_delta',
  'request_completion',
  'error',
  'token_usage',
]);
const TOOL_DISCOVERY = new Set(['ToolSearch', 'DeferExecuteTool']);
const HARD_FINISH_REASONS = new Set(['length', 'content_filter', 'network_error']);

const V5_MODEL_ALIAS = Object.freeze({
  Doubao_1_6: 'Doubao-Seed-Code',
  'doubao-for-auto': 'Doubao-Seed-Code',
});

const TRAE_AGENT_V5_TEMPLATE = {
  run_context: {
    agent: {
      agent_type: 'solo_agent',
      agent_id: 'solo_agent',
      agent_name: 'Agent',
      model_name: 'PLACEHOLDER_MODEL',
      config_name: 'PLACEHOLDER_MODEL',
      function: 'solo_agent',
      is_custom_model: false,
      provider: '',
      mode_type: 0,
      config_source: 1,
      access_type: 0,
    },
    capabilities: {
      available_tool_list: [],
      mcp_tool_names: {},
      mcp_tools: [],
      sub_session_agent_groups: {},
      skills: [],
      available_plugins: [],
      connectors: [],
      authorization_service_mode: 'connector',
      supports_server_skills: true,
      mcp_folder_base_path: '',
    },
    base_render_context: {
      render_context: {
        variables: JSON.stringify({
          agent_type: 'solo_agent',
          approvals_reviewer: 'user',
          assistant_onboarding_first_user_input: false,
          assistant_onboarding_messages: '',
          available_terminals: '',
          available_terminals_count: 5,
          badge_clickable: true,
          blacklist_commands: '',
          chat_memory_folder: '',
          computer_use_exec_version: 1,
          conversation_name: 'New chat',
          current_time: '',
          date: '',
          disable_prompt_selected_code: false,
          empty_todo_list: true,
          enable_dynamic_ui: true,
          enable_dynamic_ui_with_user_preference: true,
          enable_todo_list: true,
          environment_context: '',
          external_memory_context: '',
          finish_tool_name: 'finish',
          global_rule: '',
          has_terminal_info: true,
          home_dir: '',
          input: 'PLACEHOLDER_PROMPT',
          is_command: false,
          is_git_sandbox: false,
          is_inline_chat: false,
          is_remote_req: false,
          is_solo_mode: true,
          is_use_npmmirror: 'false',
          is_workspace_folder_changed: false,
          is_worktree: false,
          language_settings: 'zh-cn',
          locale: 'en',
          max_terminals_count: 5,
          os_version: 'Windows 11 Pro for Workstations',
          project_assistant_onboarding_first_user_input: false,
          project_chat_memory_folder: '',
          project_id_for_chat_memory: '',
          project_name: '',
          raw_input: 'PLACEHOLDER_PROMPT',
          response_can_be_text: false,
          runtime_environment_context: '',
          sandbox_mode_enabled: 'false',
          system_type: 'Windows',
          terminal_shell_type: 'powershell5',
          text_to_image_url: 'https://trae-api-cn.mchost.guru/api/ide/v1/text_to_image',
          unique_user_id: 'PLACEHOLDER_UID',
          upload_dir: '',
          user_data_dir: '',
          user_timezone: 'Asia/Shanghai',
          workspace_folder: '',
          workspace_folders: '',
          workspace_id: '',
          workspace_path: '',
          workspace_rule: '',
        }),
      },
      extra_config: {
        enable_todo_list: true,
        enable_core_memory: false,
        enable_ask_user_question_tool_user_config: true,
        enable_init_command_user_config: false,
        enable_chat_memory_user_config: true,
        hooks_configured: false,
        enable_cloud_memory_client_config: false,
      },
    },
    observation: {
      session_type: 'side_chat',
    },
    history_message_limit: 1000,
  },
  history_id_list: [],
  input: {
    user_message: {
      messages: [
        {
          type: 'text',
          text_content: 'PLACEHOLDER_PROMPT',
        },
      ],
      materials: {
        references: {
          current_file: null,
          hash_files: null,
          hash_codes: null,
          hash_folder_paths: null,
          hash_code_browser_selections: null,
          hash_log_messages: null,
          workspace_contexts: null,
          selected_code_snippets: null,
          terminal_selections: null,
          unit_test_target: null,
          user_interaction_contexts: null,
          document_contexts: null,
          search_reference_data: null,
          code_language_environment: null,
          file_changes_summary: null,
          hash_folder_ls_paths: null,
          lint_errors: null,
          hash_rules: null,
          file_changes_context: null,
          resolved_slash_commands: null,
          chat_memory_context: null,
          user_uploaded_files: null,
          user_comment_text_data: null,
          user_comment_sheet_data: null,
          hooks: null,
          scheduled_task_context: null,
          artifact_refs: null,
          lark_doc_refs: null,
          lark_contact_refs: null,
          conversation_selections: null,
          message_references: null,
        },
        chat_memory_context: {
          user_profile: null,
          project_memory: null,
          recent_topics: [],
        },
        goal: {
          reason: 4,
        },
        session_initial_items: null,
      },
      skill_list_changed: false,
    },
  },
  turn_context: {
    todo_list: [],
    explicit_skill_names: [],
    is_user_retry: false,
    todo_list_source: 'todo',
  },
  options: {
    reasoning_effort_level: 'high',
  },
  render_state: {
    current_mode: '',
    plan_mode_activated: false,
    notify_user_status: '',
  },
  turn: {
    user_message_id: 'PLACEHOLDER_USER_MESSAGE_ID',
    conversation_id: 'PLACEHOLDER_CONVERSATION_ID',
    agent_run_id: 'arun_PLACEHOLDER_AGENT_RUN_ID',
  },
  biz_context: {
    repo_urls: null,
    window_type: 'Agent',
  },
  compaction_capabilities: {
    recovery: true,
    precompute: true,
    finish_idle_precompute: true,
    sync_wait_async: true,
  },
  output_length_recovery_supported: true,
  trustlayer_context: {},
};

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value
    : undefined;
}

function baseKey() {
  const raw = process.env.TRAE_AGENT_V3_BASE_KEY || process.env.TRAE_BASE_KEY || DEFAULT_BASE_KEY_HEX;
  if (!/^[a-f0-9]{64}$/i.test(raw.trim())) {
    throw new Error('TRAE_AGENT_V3_BASE_KEY must be a 32-byte hex key');
  }
  return Buffer.from(raw.trim(), 'hex');
}

export function sealAgentV5Body(plaintext) {
  const salt = randomBytes(8);
  const nonce = randomBytes(12);
  const requestedAt = String(Math.floor(Date.now() / 1000));
  const key = baseKey();
  for (let i = 0; i < 8; i += 1) key[i] = (key[i] ?? 0) ^ (salt[i] ?? 0);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(requestedAt, 'ascii'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    body: Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString('base64'),
    pin: salt.toString('hex'),
    requestedAt,
  };
}

export function unsealAgentV5Body(body, pin, requestedAt) {
  const key = baseKey();
  const salt = Buffer.from(pin, 'hex');
  for (let i = 0; i < 8 && i < salt.length; i += 1) key[i] = (key[i] ?? 0) ^ (salt[i] ?? 0);
  const bytes = Buffer.from(body, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(requestedAt), 'ascii'));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return Buffer.concat([
    decipher.update(bytes.subarray(12, bytes.length - 16)),
    decipher.final(),
  ]).toString('utf8');
}

export function isTraeAgentV5Enabled() {
  const raw = String(process.env.DSH_TRAE_V5 ?? '1').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

export function isCnTraeHost(agentHost) {
  const host = String(agentHost || DEFAULT_CN_AGENT_HOST).toLowerCase();
  return host.includes('trae-api-cn') || host.includes('mchost.guru');
}

export function buildAgentV5Headers(credential, identity, sealed, url) {
  const trace = randomBytes(16).toString('hex');
  const span = randomBytes(8).toString('hex');
  const { version, code } = TRAE_AGENT_V5_CLIENT;
  const deviceId = String(identity?.deviceId || credential?.deviceId || '');
  const machineId = String(identity?.machineId || credential?.machineId || '');
  const headers = {
    Authorization: `Cloud-IDE-JWT ${credential.accessToken}`,
    'x-ide-token': credential.accessToken,
    'x-uid': String(credential.userId || ''),
    'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
    'Content-Type': 'application/json',
    Accept: '*/*',
    'User-Agent': 'TraeClient/TTNet',
    'app-version': version,
    'package-type': 'stable_cn',
    'x-app-version': version,
    'x-app-version-code': code,
    'x-ide-version': version,
    'x-ide-version-code': code,
    'x-ide-version-type': 'stable',
    'x-user-region': 'CN',
    'x-harness': '1',
    'x-bridge-transport': 'aha',
    'x-agent-host-type': '0',
    'x-lgw-req-sdk-type': '3',
    'x-trae-exec-review-capability': 'exec_review_v1',
    'x-custom-trace-id': trace,
    traceparent: `00-${trace}-${span}-01`,
    'x-flow-traceparent': `04-${trace}-${span}-01`,
    'x-request-id': `req_${randomUUID()}`,
    'x-trae-request-id': `req_${randomBytes(12).toString('hex')}`,
    'x-lscbd-aid': '787976',
    'x-ss-dp': '787976',
    'x-lscbd-platform': 'windows',
    'x-ahanet-timeout': '86400',
    referer: url || `${DEFAULT_CN_AGENT_HOST}${TRAE_AGENT_V5_PATH}`,
    'x-request-pin': sealed.pin,
    'x-requested-at': sealed.requestedAt,
    'x-requested-at-ms': String(Date.now()),
  };
  if (deviceId) {
    headers['X-Device-Id'] = deviceId;
    headers['x-device-id'] = deviceId;
  }
  if (machineId) {
    headers['X-Machine-Id'] = machineId;
    headers['x-machine-id'] = machineId;
  }
  return headers;
}

function normalizeToolSchema(schema) {
  const rec = asRecord(schema);
  if (!rec) return { type: 'object', properties: {} };
  const copy = { ...rec };
  if (!copy.type) copy.type = 'object';
  if (copy.type === 'object' && !asRecord(copy.properties)) copy.properties = {};
  return copy;
}

function declaredToolsOf(payload) {
  const out = new Map();
  const choice = payload?.tool_choice;
  if (choice === 'none') return out;
  let only = '';
  if (typeof choice === 'string' && !['auto', 'required', 'any', ''].includes(choice)) {
    only = choice;
  } else {
    const choiceRec = asRecord(choice);
    if (choiceRec) {
      const fn = asRecord(choiceRec.function);
      only = String(fn?.name ?? choiceRec.name ?? '').trim();
    }
  }
  const tools = payload?.tools;
  if (!Array.isArray(tools)) return out;
  for (const raw of tools) {
    const record = asRecord(raw);
    if (!record) continue;
    const fn = asRecord(record.function) ?? record;
    const name = String(fn.name ?? '').trim();
    if (!name || out.has(name) || (only && name !== only)) continue;
    let schema = fn.parameters;
    if (typeof schema === 'string') {
      try {
        schema = JSON.parse(schema);
      } catch {
        schema = { type: 'object', properties: {} };
      }
    }
    out.set(name, {
      name,
      description: String(fn.description ?? ''),
      parameters: JSON.stringify(normalizeToolSchema(schema)),
    });
  }
  return out;
}

const normName = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function resolveDeclared(tools, raw, loose = false) {
  const key = String(raw || '').trim();
  if (!key) return undefined;
  const hit = tools.get(key) ?? [...tools.values()].find((t) => t.name.toLowerCase() === key.toLowerCase());
  if (hit) return hit;
  if (loose) {
    const n = normName(key);
    if (n.length >= 2) {
      const near = [...tools.values()].filter((t) => {
        const xn = normName(t.name);
        return xn.includes(n) || n.includes(xn);
      });
      if (near.length === 1) return near[0];
    }
  }
  return undefined;
}

function textOfContent(content, images, currentTurn) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content === undefined || content === null ? '' : String(content);
  const parts = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const t = String(rec.type ?? '');
    if (t === 'text' || t === 'input_text' || t === 'output_text' || rec.text !== undefined) {
      const value = String(rec.text ?? rec.text_content ?? '');
      if (value !== '') parts.push(value);
    } else if (rec.image_url !== undefined || t === 'image' || t === 'image_url') {
      if (currentTurn) {
        images.count += 1;
        parts.push(`[Image #${images.count}]`);
      } else {
        parts.push('[历史图片]');
      }
    }
  }
  return parts.join('\n');
}

function charCost(code) {
  return (code >= 0x2e80 && code <= 0x9fff)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe30 && code <= 0xfe4f)
    || (code >= 0xff00 && code <= 0xffef)
    ? 0.6
    : 0.2;
}

export function estimateV5Tokens(text) {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) n += charCost(text.charCodeAt(i));
  return Math.ceil(n);
}

function tailWithinBudget(text, budget) {
  let at = text.length;
  for (let left = budget; at > 0; at -= 1) {
    left -= charCost(text.charCodeAt(at - 1));
    if (left < 0) break;
  }
  const c = text.charCodeAt(at);
  return text.slice(c >= 0xdc00 && c <= 0xdfff ? at + 1 : at);
}

function flattenForV5(messages) {
  const system = [];
  const blocks = [];
  const toolNames = new Map();
  const images = { count: 0 };
  let currentTurnStart = messages.length;
  const lastMessage = asRecord(messages[messages.length - 1]);
  if (String(lastMessage?.role ?? '').toLowerCase() === 'user') {
    currentTurnStart = messages.length - 1;
    while (
      currentTurnStart > 0
      && String(asRecord(messages[currentTurnStart - 1])?.role ?? '').toLowerCase() === 'user'
    ) {
      currentTurnStart -= 1;
    }
  }
  for (const raw of messages) {
    const m = asRecord(raw);
    if (!m) continue;
    for (const call of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
      const c = asRecord(call);
      const fn = asRecord(c?.function);
      if (c?.id && fn?.name) toolNames.set(String(c.id), String(fn.name));
    }
  }
  for (const [messageIndex, raw] of messages.entries()) {
    const m = asRecord(raw);
    if (!m) continue;
    const role = String(m.role ?? 'user').toLowerCase();
    const text = textOfContent(m.content, images, messageIndex >= currentTurnStart);
    if (role === 'system' || role === 'developer') {
      if (text.trim() !== '') system.push(text.trim());
      continue;
    }
    if (role === 'user') {
      blocks.push(`User: ${text}`);
    } else if (role === 'assistant') {
      let line = text.trim() === '' ? 'Assistant:' : `Assistant: ${text}`;
      for (const rawCall of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        const c = asRecord(rawCall);
        const fn = asRecord(c?.function) ?? c ?? {};
        const name = String(fn.name ?? '').trim();
        const rawArgs = fn.arguments;
        const args = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {});
        line += `\n[Assistant called tool ${name} (call_id=${String(c?.id ?? '')}) with arguments: ${args}]`;
      }
      blocks.push(line);
    } else if (role === 'tool' || role === 'function') {
      const id = String(m.tool_call_id ?? m.call_id ?? '');
      const name = String(m.name ?? toolNames.get(id) ?? '');
      blocks.push(`Tool result (call_id=${id}${name ? `, name=${name}` : ''}):\n${text}`);
    } else {
      blocks.push(`${role}: ${text}`);
    }
  }
  const prompt = blocks.join('\n\n');
  const last = messages.map(asRecord).filter(Boolean).at(-1);
  const lastRole = String(last?.role ?? 'user').toLowerCase();
  if (lastRole !== 'user' && blocks.length > 0) {
    const transcript = `## Conversation Transcript\n\n${prompt}\n\nContinue directly from the latest tool outputs above. Do NOT re-read files already shown in the transcript unless they changed.`;
    return system.length > 0 ? `${system.join('\n\n')}\n\n${transcript}` : transcript;
  }
  return system.length > 0 ? `${system.join('\n\n')}\n\n${prompt}` : prompt;
}

function fitPromptBudget(messages, prompt, budget) {
  if (estimateV5Tokens(prompt) <= budget || messages.length <= 1) {
    return estimateV5Tokens(prompt) <= budget ? prompt : tailWithinBudget(prompt, budget);
  }
  const sys = [];
  const rest = [];
  for (const m of messages) {
    const role = String(asRecord(m)?.role ?? 'user').toLowerCase();
    if (role === 'system' || role === 'developer') sys.push(m);
    else rest.push(m);
  }
  const render = (list) => (list === messages ? prompt : flattenForV5(list));
  const cost = (m) => estimateV5Tokens(render([m])) + 10;
  const costs = rest.map(cost);
  let left = budget - sys.reduce((n, m) => n + cost(m), 0) - 10;
  let keepFirst = rest.length > 1 && costs[0] <= left / 4;
  if (keepFirst) left -= costs[0];
  let from = rest.length;
  while (from > (keepFirst ? 1 : 0) && costs[from - 1] <= left) left -= costs[--from];
  if (rest.length > 0 && from === rest.length) from -= 1;
  const assemble = () => flattenForV5([
    ...sys,
    ...(from > (keepFirst ? 1 : 0) ? [{ role: 'system', content: '[Earlier messages were omitted.]' }] : []),
    ...(keepFirst ? [rest[0]] : []),
    ...rest.slice(from),
  ]);
  let out = assemble();
  for (let over; (over = estimateV5Tokens(out) - budget) > 0 && (keepFirst || from < rest.length - 1); out = assemble()) {
    if (from === rest.length - 1) keepFirst = false;
    while (over > 0 && from < rest.length - 1) over -= costs[from++];
  }
  if (estimateV5Tokens(out) <= budget) return out;
  const sysText = flattenForV5(sys);
  const sysTokens = estimateV5Tokens(sysText);
  if (sysText !== '' && sysTokens <= budget / 2) {
    return `${sysText}\n\n${tailWithinBudget(out, budget - sysTokens - 20)}`;
  }
  return tailWithinBudget(out, budget);
}

function effortLevel(effort) {
  switch (String(effort ?? '').toLowerCase()) {
    case 'max':
    case 'xhigh':
    case 'extra_high':
      return 'extra_high';
    case 'low':
    case 'light':
    case 'minimal':
    case 'none':
    case 'off':
      return 'light';
    default:
      return 'high';
  }
}

function beijingClock(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const hh = p.hour === '24' ? '00' : p.hour;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    stamp: `${p.year}${p.month}${p.day} ${hh}:${p.minute}:${p.second}, ${p.weekday}`,
  };
}

export function buildAgentV5Body(payload, model, identity, scale = 1) {
  const rawModel = String(model || payload?.model || '').trim().replace(/^trae(?:-cn)?\//i, '');
  const cfg = V5_MODEL_ALIAS[rawModel] ?? rawModel;
  const rawMessages = Array.isArray(payload?.messages) ? payload.messages : [];
  const tools = declaredToolsOf(payload);
  const toolChars = JSON.stringify([...tools.values()]).length;
  const budget = Math.max(
    4_000,
    Math.round(
      Math.max(
        Math.ceil(V5_INPUT_TOKEN_BUDGET / 4),
        V5_INPUT_TOKEN_BUDGET - Math.ceil(toolChars * 0.35) - 200,
      ) * scale,
    ),
  );
  const prompt = fitPromptBudget(rawMessages, flattenForV5(rawMessages), budget);

  const t = JSON.parse(JSON.stringify(TRAE_AGENT_V5_TEMPLATE));
  const umid = randomBytes(12).toString('hex');
  t.turn = {
    user_message_id: umid,
    conversation_id: randomUUID().replaceAll('-', ''),
    agent_run_id: `arun_${randomBytes(10).toString('hex')}`,
  };
  t.run_context.agent.model_name = cfg;
  t.run_context.agent.config_name = cfg;
  t.options.reasoning_effort_level = effortLevel(payload?.reasoning_effort);

  const um = t.input.user_message;
  um.messages = [{ type: 'text', text_content: prompt }];
  um.skill_list_changed = false;
  um.materials.chat_memory_context = { user_profile: null, project_memory: null, recent_topics: [] };
  um.materials.session_initial_items = null;
  t.history_id_list = [];

  const rc = t.run_context.base_render_context.render_context;
  const variables = JSON.parse(String(rc.variables));
  const clock = beijingClock();
  Object.assign(variables, {
    input: prompt,
    raw_input: prompt,
    conversation_name: 'New chat',
    date: clock.date,
    current_time: clock.stamp,
    unique_user_id: String(identity?.deviceId || identity?.machineId || ''),
    external_memory_context: JSON.stringify({
      schemaVersion: 1,
      requestId: umid,
      settingsRevision: 0,
      enabled: false,
      status: 'disabled',
      text: '',
    }),
  });
  rc.variables = JSON.stringify(variables);

  const cap = t.run_context.capabilities;
  if (tools.size > 0) {
    cap.available_tool_list = ['ToolSearch', 'DeferExecuteTool'];
    cap.mcp_tool_names = { client: [...tools.keys()] };
    cap.mcp_tools = [{
      server_name: 'client',
      server_label: null,
      description: null,
      defer_loading_server_name: 'client',
      tools: [...tools.values()].map((fn) => ({
        name: fn.name,
        label: null,
        full_label: fn.name,
        description: fn.description,
        input_schema: fn.parameters,
      })),
    }];
  } else {
    cap.available_tool_list = [];
    cap.mcp_tool_names = {};
    cap.mcp_tools = [];
  }
  return t;
}

function toolSearchResultText(names, tools) {
  const list = Array.isArray(names) ? names : [names];
  const items = [];
  const seen = new Set();
  for (const rawName of list) {
    const fn = resolveDeclared(tools, String(rawName ?? ''), true);
    if (!fn || seen.has(fn.name)) continue;
    seen.add(fn.name);
    let pretty = fn.parameters;
    try {
      pretty = JSON.stringify(JSON.parse(fn.parameters), null, 2);
    } catch {
      // keep raw
    }
    items.push(`## ${fn.name}\n${fn.description}\n\nParameters:\n\`\`\`json\n${pretty}\n\`\`\``);
  }
  if (items.length === 0) {
    for (const fn of [...tools.values()].slice(0, 40)) {
      let pretty = fn.parameters;
      try {
        pretty = JSON.stringify(JSON.parse(fn.parameters), null, 2);
      } catch {
        // keep raw
      }
      items.push(`## ${fn.name}\n${fn.description}\n\nParameters:\n\`\`\`json\n${pretty}\n\`\`\``);
    }
  }
  if (items.length === 0) return 'No tools are available to this client.';
  return `Found ${items.length} tool(s). Use DeferExecuteTool to invoke them.\n\n${items.join('\n\n')}`;
}

function mergeDeep(dst, src) {
  for (const [k, v] of Object.entries(src)) {
    const cur = dst[k];
    if (typeof v === 'string') {
      dst[k] = typeof cur === 'string' && cur !== '' ? (v.startsWith(cur) ? v : cur + v) : v;
    } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      dst[k] = mergeDeep(
        cur !== null && typeof cur === 'object' && !Array.isArray(cur) ? cur : {},
        v,
      );
    } else {
      dst[k] = v;
    }
  }
  return dst;
}

function mergeToolArgs(pieces) {
  const effective = pieces.filter((piece) => piece !== '');
  try {
    const whole = JSON.parse(effective.join(''));
    if (whole !== null && typeof whole === 'object' && !Array.isArray(whole)) return whole;
  } catch {
    // streamed fragments
  }
  let out = {};
  let completePieces = 0;
  for (const p of effective) {
    try {
      const o = JSON.parse(p);
      if (o !== null && typeof o === 'object' && !Array.isArray(o)) out = mergeDeep(out, o);
      completePieces += 1;
    } catch {
      // partial fragment
    }
  }
  return completePieces === effective.length ? out : undefined;
}

function unwrapCalls(parsed, tools) {
  const realCalls = [];
  const searches = [];
  let invalid = 0;
  for (const c of parsed) {
    if (c.name === 'ToolSearch') {
      searches.push(c);
      continue;
    }
    if (c.name === 'DeferExecuteTool') {
      const tn = String(c.args.toolName ?? c.args.tool_name ?? c.args.name ?? '').trim();
      let params = c.args.params ?? c.args.arguments ?? c.args.input ?? c.args.args ?? {};
      if (typeof params === 'string') {
        try {
          params = JSON.parse(params);
        } catch {
          invalid += 1;
          continue;
        }
      }
      if (params === null || typeof params !== 'object' || Array.isArray(params)) {
        invalid += 1;
        continue;
      }
      const declared = resolveDeclared(tools, tn) ?? resolveDeclared(tools, tn.replace(/^client_/, ''));
      if (!declared || TOOL_DISCOVERY.has(declared.name)) continue;
      realCalls.push({
        index: realCalls.length,
        id: c.id || `call_${randomBytes(8).toString('hex')}`,
        type: 'function',
        function: { name: declared.name, arguments: JSON.stringify(params) },
      });
      continue;
    }
    const declared = resolveDeclared(tools, c.name) ?? resolveDeclared(tools, c.name.replace(/^client_/, ''));
    if (!declared || TOOL_DISCOVERY.has(declared.name)) continue;
    realCalls.push({
      index: realCalls.length,
      id: c.id || `call_${randomBytes(8).toString('hex')}`,
      type: 'function',
      function: { name: declared.name, arguments: JSON.stringify(c.args) },
    });
  }
  return { real: realCalls, searches, invalid };
}

/**
 * Returns `true` when v5 rejection is channel-scoped and the caller should fall
 * back to legacy `llm_utils_chat` (issue #170):
 * - HTTP 404 (host without v5)
 * - code 5900000 (model not on solo_agent here)
 * - HTTP 403 + code 4011 + U002/access_rejected
 * Honest HTTP 429 or 401 must NOT trigger a fallback replay.
 */
export function shouldFallbackToLegacy(status, body) {
  let code;
  try {
    code = JSON.parse(body)?.code;
  } catch {
    // non-json
  }
  if (status === 404 || code === 5900000 || code === '5900000') return true;
  if (status === 403 && (code === 4011 || code === '4011') && /U002|access_rejected/i.test(body)) {
    return true;
  }
  return false;
}

function translateV5Response(initial, context) {
  const encoder = new TextEncoder();
  let closed = false;
  let activeReader;
  let requestAbort;

  const stream = new ReadableStream({
    async start(controller) {
      let emittedVisible = false;
      const onCallerAbort = () => {
        closed = true;
        requestAbort?.abort(context.signal?.reason);
        void activeReader?.cancel(context.signal?.reason).catch(() => {});
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      context.signal?.addEventListener('abort', onCallerAbort, { once: true });
      if (context.signal?.aborted === true) onCallerAbort();

      const emit = (event, data) => {
        if (closed) return;
        if (event === 'output') emittedVisible = true;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const emitError = (message, code) => {
        emit('error', { ...(code === undefined || code === null ? {} : { code }), message });
      };

      try {
        let resp = initial;
        let ctxId = '';
        const historyIds = [];
        let historyConversationId = '';
        let historyAgentRunId = '';
        let aggUsage;

        const addUsage = (u) => {
          const source = asRecord(u.usage) ?? u;
          const target = aggUsage ?? {};
          for (const key of [
            'cache_creation_input_tokens',
            'cache_read_input_tokens',
            'cached_tokens',
            'prompt_cache_hit_tokens',
            'prompt_cache_miss_tokens',
          ]) {
            const value = Number(source[key] ?? 0) || 0;
            if (value > 0) target[key] = Math.max(Number(target[key] ?? 0) || 0, value);
          }
          for (const key of ['prompt_tokens_details', 'completion_tokens_details']) {
            const details = asRecord(source[key]);
            if (details) target[key] = { ...(asRecord(target[key]) ?? {}), ...details };
          }
          const prompt = Math.max(
            Number(target.prompt_tokens ?? 0) || 0,
            Number(source.prompt_tokens ?? source.input_tokens ?? 0) || 0,
          );
          const completion = (Number(target.completion_tokens ?? 0) || 0)
            + (Number(source.completion_tokens ?? source.output_tokens ?? 0) || 0);
          const reasoning = (Number(target.reasoning_tokens ?? 0) || 0)
            + (Number(source.reasoning_tokens ?? 0) || 0);
          target.prompt_tokens = prompt;
          target.completion_tokens = completion;
          if (reasoning > 0) target.reasoning_tokens = reasoning;
          target.total_tokens = prompt + completion;
          aggUsage = target;
        };

        for (let round = 0; round < MAX_DISCOVERY_ROUNDS; round += 1) {
          if (closed) return;
          const reader = resp.body?.getReader();
          activeReader = reader;
          if (!reader) {
            emitError('v5 returned an empty stream body');
            closed = true;
            controller.close();
            return;
          }
          const decoder = new TextDecoder();
          let buf = '';
          let eventName = '';
          let dataLines = [];
          const slots = new Map();
          let finishReason = '';
          let streamErr;
          let lastProgress = Date.now();
          let stalled = false;

          const handleFrame = () => {
            if (dataLines.length === 0) {
              eventName = '';
              return;
            }
            const raw = dataLines.join('\n');
            dataLines = [];
            let d = {};
            try {
              const parsed = JSON.parse(raw);
              if (asRecord(parsed)) d = parsed;
            } catch {
              eventName = '';
              return;
            }
            const ev = eventName || String(d.event ?? d.type ?? '');
            eventName = '';
            if (PROGRESS_EVENTS.has(ev)) lastProgress = Date.now();
            // Skip internal sub-agent frames (issue #168).
            if (d.parent_agent_run_id) return;

            if (ev === 'error') {
              streamErr = { code: d.code, message: String(d.message ?? d.msg ?? 'Trae v5 returned an error') };
            } else if (ev === 'context_config') {
              if (!ctxId && d.context_id) ctxId = String(d.context_id);
            } else if (ev === 'history') {
              const history = asRecord(d.history);
              const hid = history?.history_id;
              if (hid !== undefined && !historyIds.includes(String(hid))) historyIds.push(String(hid));
              if (history?.conversation_id !== undefined) historyConversationId = String(history.conversation_id);
              if (history?.agent_run_id !== undefined) historyAgentRunId = String(history.agent_run_id);
            } else if (ev === 'reasoning_delta') {
              const delta = String(d.delta ?? '');
              if (delta !== '') emit('output', { reasoning_content: delta });
            } else if (ev === 'output_text_delta') {
              const delta = String(d.delta ?? '');
              if (delta !== '') emit('output', { response: delta });
            } else if (ev === 'tool_call_delta') {
              const id = String(d.tool_call_id ?? d.id ?? '');
              const name = String(d.tool_name ?? '');
              const key = id || (
                d.index !== undefined
                  ? `index:${String(d.index)}`
                  : name !== ''
                    ? `name:${name}`
                    : `anonymous:${String(slots.size)}`
              );
              const slot = slots.get(key) ?? { id, name: '', pieces: [] };
              slots.set(key, slot);
              if (name !== '') slot.name = name;
              if (typeof d.arguments_delta === 'string') slot.pieces.push(d.arguments_delta);
            } else if (ev === 'token_usage') {
              addUsage(d);
            } else if (ev === 'request_completion') {
              const status = String(d.status ?? 'completed');
              finishReason = String(d.finish_reason ?? d.stop_reason ?? (status === 'completed' ? 'stop' : ''));
            }
          };

          try {
            for (;;) {
              if (closed) break;
              let timer;
              const next = await Promise.race([
                reader.read(),
                new Promise((_, reject) => {
                  timer = setTimeout(
                    () => reject(new Error('v5-idle-timeout')),
                    Math.max(1_000, STALL_MS - (Date.now() - lastProgress)),
                  );
                }),
              ])
                .finally(() => {
                  if (timer !== undefined) clearTimeout(timer);
                })
                .catch((error) => {
                  if (error instanceof Error && error.message === 'v5-idle-timeout') {
                    return { done: true, value: undefined };
                  }
                  throw error;
                });
              if (next.done) {
                stalled = finishReason === '' && streamErr === undefined;
                break;
              }
              buf += decoder.decode(next.value, { stream: true });
              let idx = buf.indexOf('\n');
              while (idx >= 0) {
                const line = buf.slice(0, idx).replace(/\r$/, '');
                buf = buf.slice(idx + 1);
                idx = buf.indexOf('\n');
                if (line === '') handleFrame();
                else if (!line.startsWith(':')) {
                  if (line.startsWith('event:')) eventName = line.slice(6).trim();
                  else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
                }
              }
              if (streamErr !== undefined) break;
            }
            if (!stalled) handleFrame();
          } finally {
            try {
              await reader.cancel();
            } catch {
              // already closed
            }
          }

          if (streamErr !== undefined) {
            const is4026 = String(streamErr.code ?? '') === '4026';
            if (is4026 && !emittedVisible && context.retrySmallerBudget) {
              const retryFn = context.retrySmallerBudget;
              context.retrySmallerBudget = undefined;
              const retried = await retryFn();
              if (retried && retried.response.ok) {
                resp = retried.response;
                context.baseTurn = retried.body;
                ctxId = '';
                historyIds.length = 0;
                historyConversationId = '';
                historyAgentRunId = '';
                aggUsage = undefined;
                round = -1;
                continue;
              }
              if (retried) await retried.response.body?.cancel().catch(() => {});
            }
            emitError(streamErr.message, streamErr.code);
            closed = true;
            controller.close();
            return;
          }

          if (stalled || finishReason === '') {
            emitError(`Trae v5 模型未在限定时间内给出有效回复（${context.modelLabel}）`, 'V5_STALL');
            closed = true;
            controller.close();
            return;
          }

          const parsedCalls = [];
          let incompleteCalls = 0;
          for (const slot of slots.values()) {
            if (slot.name === '') continue;
            const args = mergeToolArgs(slot.pieces);
            if (args === undefined) {
              incompleteCalls += 1;
              continue;
            }
            parsedCalls.push({ id: slot.id, name: slot.name, args });
          }
          const { real, searches, invalid } = unwrapCalls(parsedCalls, context.tools);

          if (incompleteCalls > 0 || invalid > 0) {
            emitError('Trae v5 returned an incomplete tool call; it was not executed', 'V5_INCOMPLETE_TOOL_CALL');
            closed = true;
            controller.close();
            return;
          }
          if (finishReason === 'tool_calls' && parsedCalls.length > 0 && real.length === 0 && searches.length === 0) {
            emitError('Trae v5 called a tool this client did not declare', 'V5_UNDECLARED_TOOL');
            closed = true;
            controller.close();
            return;
          }

          // Pure ToolSearch discovery round -> continue internally; mixed round
          // with real client tools delivers real tools directly (issue #169).
          if (finishReason === 'tool_calls' && searches.length > 0 && real.length === 0) {
            if (!ctxId) {
              emitError('Trae v5 未返回用于续轮的 context_id');
              closed = true;
              controller.close();
              return;
            }
            const results = searches.map((c) => {
              const a = c.args;
              const names = Array.isArray(a.tool_names)
                ? a.tool_names
                : Array.isArray(a.names)
                  ? a.names
                  : a.tool_name !== undefined
                    ? [a.tool_name]
                    : a.query !== undefined
                      ? [a.query]
                      : [];
              return {
                tool_call_id: c.id || `call_${randomBytes(8).toString('hex')}`,
                tool_name: 'ToolSearch',
                status: 'success',
                content: toolSearchResultText(names, context.tools),
                is_truncated: false,
              };
            });
            const base = context.baseTurn;
            const payload = {
              context_id: ctxId,
              history_id_list: [...historyIds],
              input: { tool_results: { results, materials: { goal: { reason: 4 }, session_initial_items: null } } },
              turn_context: base.turn_context,
              options: base.options,
              render_state: base.render_state,
              turn: {
                ...base.turn,
                ...(historyConversationId ? { conversation_id: historyConversationId } : {}),
                ...(historyAgentRunId ? { agent_run_id: historyAgentRunId } : {}),
              },
              biz_context: base.biz_context,
              compaction_capabilities: base.compaction_capabilities,
              output_length_recovery_supported: true,
              trustlayer_context: {},
            };
            const sealed = sealAgentV5Body(JSON.stringify(payload));
            const headers = buildAgentV5Headers(context.credential, context.identity, sealed, context.url);
            if (closed || context.signal?.aborted === true) return;
            requestAbort = new AbortController();
            const headerTimer = setTimeout(() => requestAbort?.abort(new Error('v5-continuation-timeout')), 180_000);
            let nextRes;
            try {
              nextRes = await context.fetchImpl(context.url, {
                method: 'POST',
                headers,
                body: sealed.body,
                signal: requestAbort.signal,
              });
            } catch (error) {
              emitError(
                `Trae v5 工具发现续轮失败：${error instanceof Error ? error.message : String(error)}`,
                'V5_STREAM_ERROR',
              );
              closed = true;
              controller.close();
              return;
            } finally {
              clearTimeout(headerTimer);
            }
            if (!nextRes.ok) {
              const text = (await nextRes.text().catch(() => '')).slice(0, 512);
              emitError(text || `HTTP ${nextRes.status}`, nextRes.status);
              closed = true;
              controller.close();
              return;
            }
            resp = nextRes;
            continue;
          }

          if (real.length > 0 && !HARD_FINISH_REASONS.has(finishReason)) {
            emit('output', { tool_calls: real });
            if (aggUsage !== undefined) emit('token_usage', aggUsage);
            emit('done', { finish_reason: 'tool_calls' });
          } else {
            if (aggUsage !== undefined) emit('token_usage', aggUsage);
            emit('done', { finish_reason: finishReason || 'stop' });
          }
          closed = true;
          controller.close();
          return;
        }
        emitError('Trae v5 工具发现轮次超出上限');
      } catch (error) {
        emitError(
          `Trae v5 流读取错误：${error instanceof Error ? error.message : String(error)}`,
          'V5_STREAM_ERROR',
        );
      } finally {
        context.signal?.removeEventListener('abort', onCallerAbort);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
    cancel(reason) {
      closed = true;
      requestAbort?.abort(reason);
      return activeReader?.cancel(reason).catch(() => {}) ?? Promise.resolve();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/**
 * Attempt Trae CN `/api/agent/v5/generate`.
 *
 * Return contract:
 * - `undefined`: caller should fall back to legacy `/api/agent/v3/llm_utils_chat`
 *   (e.g. disabled via `DSH_TRAE_V5=0`, non-CN host, or channel-scoped rejection
 *   such as 404 / 5900000 / 403+4011 U002).
 * - `Response` (ok or non-ok): authoritative response to hand directly to
 *   `TraeAdapter` error classification or SSE consumption.
 */
export async function runTraeAgentV5Chat({
  agentHost,
  credential,
  identity,
  openaiBody,
  model,
  signal,
  fetchImpl,
}) {
  if (!isTraeAgentV5Enabled()) return undefined;
  if (!isCnTraeHost(agentHost)) return undefined;
  if (!credential?.accessToken || !openaiBody) return undefined;

  const baseHost = String(agentHost || DEFAULT_CN_AGENT_HOST).replace(/\/+$/, '');
  const url = `${baseHost}${TRAE_AGENT_V5_PATH}`;
  const requested = String(model || openaiBody.model || '').trim();
  if (!requested) return undefined;

  const doFetch = fetchImpl || globalThis.fetch;
  const sendWithBudgetScale = async (scale) => {
    const scaledBody = buildAgentV5Body(openaiBody, requested, identity, scale);
    const sealed = sealAgentV5Body(JSON.stringify(scaledBody));
    const response = await doFetch(url, {
      method: 'POST',
      headers: buildAgentV5Headers(credential, identity, sealed, url),
      body: sealed.body,
      signal: signal ?? AbortSignal.timeout(180_000),
    });
    return { response, body: scaledBody };
  };

  let response;
  let baseTurn;
  const initial = await sendWithBudgetScale(1);
  response = initial.response;
  baseTurn = initial.body;

  if (!response.ok) {
    const text = (await response.text().catch(() => '')).slice(0, 1024);
    if (/\b4026\b/.test(text) || /"code"\s*:\s*"?4026"?/.test(text)) {
      const retried = await sendWithBudgetScale(0.5);
      if (retried.response.ok) {
        response = retried.response;
        baseTurn = retried.body;
      } else {
        const retryText = (await retried.response.text().catch(() => '')).slice(0, 1024);
        await retried.response.body?.cancel().catch(() => {});
        return new Response(retryText || text, {
          status: retried.response.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    } else {
      if (shouldFallbackToLegacy(response.status, text)) return undefined;
      return new Response(text, {
        status: response.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  return translateV5Response(response, {
    url,
    credential,
    identity,
    tools: declaredToolsOf(openaiBody),
    baseTurn,
    signal,
    fetchImpl: doFetch,
    modelLabel: requested,
    retrySmallerBudget: async () => {
      try {
        return await sendWithBudgetScale(0.5);
      } catch {
        return undefined;
      }
    },
  });
}
