import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  TRAE_AGENT_V5_CLIENT,
  TRAE_AGENT_V5_PATH,
  buildAgentV5Body,
  buildAgentV5Headers,
  estimateV5Tokens,
  runTraeAgentV5Chat,
  sealAgentV5Body,
  shouldFallbackToLegacy,
  unsealAgentV5Body,
} from '../src/trae-agent-v5.js';

function sseResponse(frames, status = 200) {
  const payload = frames
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('');
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      },
    }),
    { status, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

async function readSseEvents(response) {
  const text = await response.text();
  const events = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    let event = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (event || data) events.push({ event, data: data ? JSON.parse(data) : null });
  }
  return events;
}

const TEST_CRED = { accessToken: 'jwt-test-token', userId: '957044111720298' };
const TEST_IDENTITY = { deviceId: '2257778399777275', machineId: 'machine-abc-123' };

describe('trae-agent-v5 crypto, headers, body, and fallback rules', () => {
  it('seals and unseals AES-256-GCM body with salt-XOR key and AAD', () => {
    const plaintext = JSON.stringify({ hello: 'deepseek-v4.1-flash-1214', zh: '测试中文' });
    const sealed = sealAgentV5Body(plaintext);
    assert.equal(sealed.pin.length, 16);
    assert.match(sealed.requestedAt, /^\d+$/);
    const recovered = unsealAgentV5Body(sealed.body, sealed.pin, sealed.requestedAt);
    assert.equal(recovered, plaintext);
  });

  it('builds official Trae CN 3.4.44 headers with device and sealing metadata', () => {
    const sealed = sealAgentV5Body('{}');
    const headers = buildAgentV5Headers(TEST_CRED, TEST_IDENTITY, sealed);
    assert.equal(headers.Authorization, `Cloud-IDE-JWT ${TEST_CRED.accessToken}`);
    assert.equal(headers['User-Agent'], 'TraeClient/TTNet');
    assert.equal(headers['app-version'], TRAE_AGENT_V5_CLIENT.version);
    assert.equal(headers['x-app-version-code'], TRAE_AGENT_V5_CLIENT.code);
    assert.equal(headers['x-request-pin'], sealed.pin);
    assert.equal(headers['x-requested-at'], sealed.requestedAt);
    assert.equal(headers['X-Device-Id'], TEST_IDENTITY.deviceId);
    assert.equal(headers['X-Machine-Id'], TEST_IDENTITY.machineId);
  });

  it('builds v5 body with model alias, tools, and prompt budget clipping', () => {
    const body = buildAgentV5Body(
      {
        model: 'Doubao_1_6',
        reasoning_effort: 'extra_high',
        messages: [
          { role: 'system', content: 'You are concise.' },
          { role: 'user', content: 'Hello world' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'read_file',
              description: 'Read a file',
              parameters: { type: 'object', properties: { path: { type: 'string' } } },
            },
          },
        ],
      },
      'Doubao_1_6',
      TEST_IDENTITY,
    );
    assert.equal(body.run_context.agent.model_name, 'Doubao-Seed-Code');
    assert.equal(body.options.reasoning_effort_level, 'extra_high');
    assert.deepEqual(body.run_context.capabilities.available_tool_list, ['ToolSearch', 'DeferExecuteTool']);
    assert.deepEqual(body.run_context.capabilities.mcp_tool_names, { client: ['read_file'] });

    const huge = '测试内容'.repeat(100_000);
    const clipped = buildAgentV5Body(
      { model: 'deepseek-v4.1-flash-1214', messages: [{ role: 'user', content: huge }] },
      'deepseek-v4.1-flash-1214',
      TEST_IDENTITY,
      0.5,
    );
    const promptText = clipped.input.user_message.messages[0].text_content;
    assert.ok(estimateV5Tokens(promptText) <= 95_000);
  });

  it('applies issue #170 fallback rules accurately', () => {
    assert.equal(shouldFallbackToLegacy(404, 'Not Found'), true);
    assert.equal(shouldFallbackToLegacy(400, JSON.stringify({ code: 5900000, message: 'unsupported' })), true);
    assert.equal(
      shouldFallbackToLegacy(403, JSON.stringify({ code: 4011, message: 'access_rejected [U002]' })),
      true,
    );
    assert.equal(shouldFallbackToLegacy(429, JSON.stringify({ code: 4011, message: 'rate limit' })), false);
    assert.equal(shouldFallbackToLegacy(401, JSON.stringify({ code: 1001, message: 'unauthorized' })), false);
  });
});

describe('trae-agent-v5 stream translation and continuations', () => {
  it('translates deltas, aggregates usage, and skips sub-agent frames (#168)', async () => {
    let seenUrl = '';
    const res = await runTraeAgentV5Chat({
      agentHost: 'https://trae-api-cn.mchost.guru',
      credential: TEST_CRED,
      identity: TEST_IDENTITY,
      openaiBody: {
        model: 'deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'hi' }],
      },
      model: 'deepseek-v4.1-flash-1214',
      fetchImpl: async (url) => {
        seenUrl = String(url);
        return sseResponse([
          ['reasoning_delta', { delta: 'thinking...' }],
          ['output_text_delta', { parent_agent_run_id: 'sub_1', delta: 'LEAKED_SUBAGENT' }],
          ['output_text_delta', { delta: 'Hello!' }],
          ['token_usage', { prompt_tokens: 120, completion_tokens: 30 }],
          ['request_completion', { status: 'completed' }],
        ]);
      },
    });
    assert.equal(seenUrl, `https://trae-api-cn.mchost.guru${TRAE_AGENT_V5_PATH}`);
    assert.ok(res && res.ok);
    const events = await readSseEvents(res);
    assert.deepEqual(events, [
      { event: 'output', data: { reasoning_content: 'thinking...' } },
      { event: 'output', data: { response: 'Hello!' } },
      { event: 'token_usage', data: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } },
      { event: 'done', data: { finish_reason: 'stop' } },
    ]);
  });

  it('runs ToolSearch continuation and unwraps DeferExecuteTool', async () => {
    const requests = [];
    const res = await runTraeAgentV5Chat({
      agentHost: 'https://trae-api-cn.mchost.guru',
      credential: TEST_CRED,
      identity: TEST_IDENTITY,
      openaiBody: {
        model: 'deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'read README' }],
        tools: [
          {
            type: 'function',
            function: {
              name: 'read_file',
              description: 'Read file',
              parameters: { type: 'object', properties: { path: { type: 'string' } } },
            },
          },
        ],
      },
      model: 'deepseek-v4.1-flash-1214',
      fetchImpl: async (_url, init) => {
        const plain = JSON.parse(
          unsealAgentV5Body(init.body, init.headers['x-request-pin'], init.headers['x-requested-at']),
        );
        requests.push(plain);
        if (requests.length === 1) {
          return sseResponse([
            ['context_config', { context_id: 'ctx_999' }],
            ['history', { history: { history_id: 'h_1', conversation_id: 'conv_1', agent_run_id: 'run_1' } }],
            ['tool_call_delta', { tool_call_id: 'tc_s1', tool_name: 'ToolSearch', arguments_delta: '{"tool_names":["read_file"]}' }],
            ['request_completion', { finish_reason: 'tool_calls' }],
          ]);
        }
        return sseResponse([
          [
            'tool_call_delta',
            {
              tool_call_id: 'tc_d1',
              tool_name: 'DeferExecuteTool',
              arguments_delta: '{"toolName":"read_file","params":{"path":"README.md"}}',
            },
          ],
          ['request_completion', { finish_reason: 'tool_calls' }],
        ]);
      },
    });
    const events = await readSseEvents(res);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].context_id, 'ctx_999');
    assert.deepEqual(requests[1].history_id_list, ['h_1']);
    const toolEvent = events.find((e) => e.event === 'output' && e.data.tool_calls);
    assert.ok(toolEvent);
    assert.equal(toolEvent.data.tool_calls[0].function.name, 'read_file');
    assert.equal(toolEvent.data.tool_calls[0].function.arguments, '{"path":"README.md"}');
  });

  it('delivers real tool directly in a mixed ToolSearch + real tool round (#169)', async () => {
    let calls = 0;
    const res = await runTraeAgentV5Chat({
      agentHost: 'https://trae-api-cn.mchost.guru',
      credential: TEST_CRED,
      identity: TEST_IDENTITY,
      openaiBody: {
        model: 'deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'run ls' }],
        tools: [{ type: 'function', function: { name: 'bash', description: 'Shell', parameters: { type: 'object' } } }],
      },
      model: 'deepseek-v4.1-flash-1214',
      fetchImpl: async () => {
        calls += 1;
        return sseResponse([
          ['tool_call_delta', { tool_call_id: 'tc_s', tool_name: 'ToolSearch', arguments_delta: '{"query":"bash"}' }],
          ['tool_call_delta', { tool_call_id: 'tc_b', tool_name: 'bash', arguments_delta: '{"cmd":"ls"}' }],
          ['request_completion', { finish_reason: 'tool_calls' }],
        ]);
      },
    });
    const events = await readSseEvents(res);
    assert.equal(calls, 1);
    const toolEvent = events.find((e) => e.event === 'output' && e.data.tool_calls);
    assert.equal(toolEvent.data.tool_calls.length, 1);
    assert.equal(toolEvent.data.tool_calls[0].function.name, 'bash');
  });

  it('retries once at 0.5x budget on HTTP 4026 compaction refusal', async () => {
    let calls = 0;
    const res = await runTraeAgentV5Chat({
      agentHost: 'https://trae-api-cn.mchost.guru',
      credential: TEST_CRED,
      identity: TEST_IDENTITY,
      openaiBody: {
        model: 'deepseek-v4.1-flash-1214',
        messages: [{ role: 'user', content: 'long prompt' }],
      },
      model: 'deepseek-v4.1-flash-1214',
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ code: 4026, message: 'no consumed history prefix' }), { status: 400 });
        }
        return sseResponse([
          ['output_text_delta', { delta: 'recovered' }],
          ['request_completion', { status: 'completed' }],
        ]);
      },
    });
    const events = await readSseEvents(res);
    assert.equal(calls, 2);
    assert.equal(events[0].data.response, 'recovered');
  });
});

describe('TraeAdapter integration (v5-first, fallback, cooldown message)', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packPath = realpathSync(path.join(root, 'vendor/channel-pack/pack.js'));
  const packUrl = pathToFileURL(packPath).href;

  let TraeAdapter;

  it('loads TraeAdapter and uses agent-v5 first with automatic legacy fallback', async () => {
    const llmStub = `
      export class LlmError extends Error {
        constructor(message, code, options) {
          super(message);
          this.code = code;
          this.failure = { message, code, ...(options?.status ? { status: options.status } : {}) };
          this.status = options?.status;
        }
      }
      export class LlmAdapter {}
      export const attributionHeaders = () => ({});
      export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED';
      export const QUOTA_EXCEEDED_CODE = 'QUOTA_EXCEEDED';
      export const EMPTY_RESPONSE_CODE = 'EMPTY_RESPONSE';
      export const isContextWindowExceededError = () => false;
      export const isQuotaExceededError = () => false;
      export const createUserMessage = (m) => m;
      export const ReasoningEffortId = (v) => v;
      export const ToolCallId = (v) => v;
    `;
    const schemaStub = `
      function mk() {
        const fn = function () { return mk(); };
        return new Proxy(fn, {
          get(_t, k) { if (k === 'then' || k === Symbol.toPrimitive) return undefined; if (k === 'toString') return () => ''; return mk(); },
          apply() { return mk(); },
          construct() { return mk(); },
        });
      }
      export default mk();
    `;
    const stubs = {
      '@deepseek-ai/dsh-llm': llmStub,
      '@deepseek-ai/dsh-credentials': 'export const credentialRef = (x) => x;',
      '@deepseek-ai/cordis': 'export class Service { constructor(ctx, name) { this.ctx = ctx; this.name = name; } }',
      '@deepseek-ai/schemastery': schemaStub,
    };
    const dataUrls = new Map(
      Object.entries(stubs).map(([k, v]) => [k, `data:text/javascript;base64,${Buffer.from(v).toString('base64')}`]),
    );
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const mapped = dataUrls.get(specifier);
        if (mapped) return { url: mapped, shortCircuit: true };
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === packUrl) {
          return {
            format: 'module',
            source: `${readFileSync(packPath, 'utf8')}\nexport { TraeAdapter, TRAE };\n`,
            shortCircuit: true,
          };
        }
        return nextLoad(url, context);
      },
    });
    const mod = await import(packUrl);
    TraeAdapter = mod.TraeAdapter;
    assert.equal(mod.TRAE.ideVersionCode, '20261124');
    assert.equal(mod.TRAE.ideVersion, '3.4.38');

    const cred = {
      access_token: 'jwt-live',
      uid: '957044111720298',
      device_id: '2257778399777275',
      machine_id: 'mach-1',
      expires_at: String(Date.now() + 3600_000),
    };

    // 1. Default v5 path succeeds
    const urls1 = [];
    const adapter1 = new TraeAdapter({
      fetchImpl: async (url) => {
        urls1.push(String(url));
        return sseResponse([
          ['output_text_delta', { delta: 'from-v5' }],
          ['request_completion', { status: 'completed' }],
        ]);
      },
      resolveCredential: async () => cred,
      refresh: async () => undefined,
    });
    adapter1.remoteModelsLoaded = true;
    const chunks1 = [];
    for await (const c of adapter1.stream({
      model: 'deepseek-v4.1-flash-1214',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    })) {
      chunks1.push(c);
    }
    assert.ok(urls1[0].endsWith('/api/agent/v5/generate'));
    assert.ok(chunks1.some((c) => c.type === 'text-delta' && c.text === 'from-v5'));

    // 2. U002 fallback from v5 to legacy llm_utils_chat
    const urls2 = [];
    const adapter2 = new TraeAdapter({
      fetchImpl: async (url) => {
        urls2.push(String(url));
        if (String(url).endsWith('/api/agent/v5/generate')) {
          return new Response(JSON.stringify({ code: 4011, message: 'access_rejected [U002]' }), { status: 403 });
        }
        return sseResponse([
          ['output', { response: 'from-v3-fallback' }],
          ['done', { finish_reason: 'stop' }],
        ]);
      },
      resolveCredential: async () => cred,
      refresh: async () => undefined,
    });
    adapter2.remoteModelsLoaded = true;
    const chunks2 = [];
    for await (const c of adapter2.stream({
      model: 'deepseek-v4.1-flash-1214',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    })) {
      chunks2.push(c);
    }
    assert.deepEqual(
      urls2.map((u) => new URL(u).pathname),
      ['/api/agent/v5/generate', '/api/agent/v3/llm_utils_chat'],
    );
    assert.ok(chunks2.some((c) => c.type === 'text-delta' && c.text === 'from-v3-fallback'));

    // 3. Cooldown error message no longer falsely claims "免费额度已用完"
    const adapter3 = new TraeAdapter({
      fetchImpl: async () => new Response('', { status: 500 }),
      resolveCredential: async () => undefined,
      refresh: async () => undefined,
      accountPool: {
        rateLimitedUntilFor: () => Date.now() + 90_000,
      },
    });
    adapter3.remoteModelsLoaded = true;
    await assert.rejects(
      async () => {
        for await (const _c of adapter3.stream({
          model: 'deepseek-v4.1-flash-1214',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
        })) {
          // drain
        }
      },
      (err) => {
        assert.equal(err.code, 'RATE_LIMIT');
        assert.ok(!err.message.includes('免费额度已用完'), `unexpected message: ${err.message}`);
        assert.ok(err.message.includes('上游限流或额度冷却中'), `unexpected message: ${err.message}`);
        return true;
      },
    );
  });
});
