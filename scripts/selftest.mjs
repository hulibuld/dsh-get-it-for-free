#!/usr/bin/env node
/**
 * 一条命令验证这份插件的四个入口 + 软链 + 版本 + 本机网关。
 *
 *   node scripts/selftest.mjs
 *
 * 为什么要这个脚本：交接文档第 1 节那四条命令靠人肉敲，敲漏一条就出现
 * 「版本号对、代码不对」。这个脚本把四条合成一条，并且补上 3.0.26 新增的
 * 「本机 API 网关」的三项体检（密钥文件、监听端口、鉴权）。
 *
 * 脚本只做只读检查：不写任何配置、不调任何会花额度的接口（最小对话那一步
 * 只在加 --chat 时才跑，且要你自己指定模型）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const entries = ['index.js', 'client.js', 'src/cli-lane.js', 'vendor/channel-pack/pack.js']
const argv = process.argv.slice(2)
const wantChat = argv.includes('--chat')
const chatModelIndex = argv.indexOf('--model')
const chatModel = chatModelIndex >= 0 ? argv[chatModelIndex + 1] : undefined

let failures = 0
const ok = text => console.log(`  \x1b[32m✓\x1b[0m ${text}`)
const bad = text => { failures++; console.log(`  \x1b[31m✗\x1b[0m ${text}`) }
const info = text => console.log(`  \x1b[2m·\x1b[0m ${text}`)

console.log(`\n工作目录 ${here}\n`)

// ── 1. 四个入口的语法 ────────────────────────────────────────────────────────
console.log('1) 四个入口的语法')
for (const entry of entries) {
  const path = join(here, entry)
  if (!existsSync(path)) { bad(`${entry} 不存在`); continue }
  const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' })
  if (result.status === 0) ok(entry)
  else bad(`${entry}\n${(result.stderr ?? '').trim().split('\n').slice(0, 6).join('\n      ')}`)
}

// ── 2. 宿主半身能不能被 import ──────────────────────────────────────────────
console.log('\n2) 宿主半身 import')
{
  const script = `import(${JSON.stringify(resolve(here, 'index.js'))})
  .then(m => { console.log('LOAD OK ' + Object.keys(m).length + ' exports'); })
  .catch(e => { console.error('LOAD FAIL ' + (e && e.message)); process.exit(1); })`
  const result = spawnSync(process.execPath, ['--preserve-symlinks', '-e', script], { encoding: 'utf8' })
  const line = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.status === 0) ok(line.replace(/^LOAD OK/, 'LOAD OK').trim())
  else bad(line.split('\n').slice(0, 8).join('\n      '))
}

// ── 2b. apply() 能不能真的跑起来 ────────────────────────────────────────────
// 语法绿 ≠ 插件能挂。踩过一次：apply 顶层误用了 `scoped`，抛 ReferenceError，
// 结果一条路由都没注册，设置页只显示「无法连接插件后端 / not found」。
// 这里拿一个「什么都能调、什么都返回自己」的 Proxy 当 ctx：apply 不抛就算过。
console.log('\n2b) apply() 试跑')
{
  const script = `
    const P = new Proxy(function () {}, {
      get(t, k) {
        if (k === 'then' || k === Symbol.toPrimitive || k === Symbol.iterator || k === 'toJSON' || k === Symbol.toStringTag) return undefined
        if (k === 'length') return 0
        if (k === 'name') return 'stub'
        if (k === 'toString') return () => '[stub]'
        return P
      },
      apply() { return P },
      construct() { return P },
      has() { return true },
    })
    import(${JSON.stringify(resolve(here, 'index.js'))})
      .then(m => { m.apply(P, {}); console.log('APPLY OK') })
      .catch(e => { console.error('APPLY FAIL ' + (e && e.message)); process.exit(1) })
  `
  const result = spawnSync(process.execPath, ['--preserve-symlinks', '-e', script], { encoding: 'utf8' })
  const line = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.status === 0 && line.includes('APPLY OK')) ok('apply() 没抛（路由注册路径可走）')
  else bad(line.split('\n').slice(0, 8).join('\n      '))
}

// ── 2c. 渠道包与外部依赖（jose / undici）能不能被 import ──────────────────────
console.log('\n2c) 渠道包与依赖（jose / undici）import')
{
  const script = `import(${JSON.stringify(resolve(here, 'vendor/channel-pack/pack.js'))})
  .then(m => { console.log('PACK OK ' + Object.keys(m).length + ' exports'); })
  .catch(e => { console.error('PACK FAIL ' + (e && e.message)); process.exit(1); })`
  const result = spawnSync(process.execPath, ['--preserve-symlinks', '-e', script], { encoding: 'utf8' })
  const line = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.status === 0 && line.includes('PACK OK')) ok(line)
  else bad(`${line.split('\n').slice(0, 6).join('\n      ')}（如缺 jose/undici，请在本目录运行 npm install）`)
}

// ── 2d. 全仓 AST no-undef 静态检查 ──────────────────────────────────────────
console.log('\n2d) 全仓 AST no-undef 静态检查')
{
  const acornCandidates = [
    join(here, 'node_modules/acorn/dist/acorn.mjs'),
    join(homedir(), '.dsh/profiles/desktop/node_modules/acorn/dist/acorn.mjs'),
  ]
  let acornMod = null
  try { acornMod = await import('acorn') } catch { /* fallback below */ }
  if (!acornMod) {
    for (const cand of acornCandidates) {
      if (existsSync(cand)) { acornMod = await import(pathToFileURL(cand).href); break }
    }
  }
  if (!acornMod?.parse) {
    info('未找到 acorn，跳过 AST no-undef 检查')
  } else {
    const GLOBALS = new Set([
      'globalThis','global','process','Buffer','console','setTimeout','clearTimeout','setInterval','clearInterval',
      'setImmediate','clearImmediate','queueMicrotask','URL','URLSearchParams','TextEncoder','TextDecoder',
      'AbortController','AbortSignal','fetch','Headers','Request','Response','FormData','Blob','File',
      'ReadableStream','WritableStream','TransformStream','Event','EventTarget','CustomEvent','EventSource',
      'WebSocket','crypto','performance','structuredClone','atob','btoa','Math','Date','JSON','Object','Array',
      'String','Number','Boolean','Symbol','BigInt','Error','TypeError','RangeError','SyntaxError','ReferenceError',
      'URIError','EvalError','AggregateError','Map','Set','WeakMap','WeakSet','Promise','Proxy','Reflect','RegExp',
      'Intl','ArrayBuffer','SharedArrayBuffer','DataView','Int8Array','Uint8Array','Uint8ClampedArray','Int16Array',
      'Uint16Array','Int32Array','Uint32Array','Float32Array','Float64Array','BigInt64Array','BigUint64Array',
      'isNaN','isFinite','parseInt','parseFloat','encodeURI','decodeURI','encodeURIComponent','decodeURIComponent',
      'undefined','NaN','Infinity','arguments','window','document','navigator','location','history','localStorage',
      'sessionStorage','Notification','MutationObserver','ResizeObserver','IntersectionObserver',
      'requestAnimationFrame','cancelAnimationFrame','getComputedStyle','matchMedia','ClipboardItem','HTMLElement',
      'Element','Node','DOMException','FileReader','Image','Audio','Worker','MessageChannel','BroadcastChannel',
      'WebAssembly','require','module','exports','__dirname','__filename','Function','eval','escape','unescape',
      'FinalizationRegistry','WeakRef','Atomics','Iterator',
    ])
    const walkJs = (dir, out = []) => {
      if (!existsSync(dir)) return out
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) walkJs(p, out)
        else if (e.name.endsWith('.js') || e.name.endsWith('.mjs')) out.push(p)
      }
      return out
    }
    const isScope = n => ['Program','FunctionDeclaration','FunctionExpression','ArrowFunctionExpression','BlockStatement','ForStatement','ForInStatement','ForOfStatement','CatchClause','SwitchStatement','ClassDeclaration','ClassExpression'].includes(n.type)
    const isFn = n => ['Program','FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(n.type)
    const bindPat = (pat, set) => {
      if (!pat) return
      if (pat.type === 'Identifier') set.add(pat.name)
      else if (pat.type === 'AssignmentPattern') bindPat(pat.left, set)
      else if (pat.type === 'RestElement') bindPat(pat.argument, set)
      else if (pat.type === 'ArrayPattern') pat.elements.forEach(e => bindPat(e, set))
      else if (pat.type === 'ObjectPattern') pat.properties.forEach(p => bindPat(p.type === 'RestElement' ? p.argument : p.value, set))
    }
    const collectHoisted = (node, set) => {
      if (!node || typeof node !== 'object') return
      if (node.type === 'VariableDeclaration' && node.kind === 'var') node.declarations.forEach(d => bindPat(d.id, set))
      else if (node.type === 'FunctionDeclaration' && node.id) set.add(node.id.name)
      else if (isFn(node)) return
      for (const k of Object.keys(node)) {
        const v = node[k]
        if (Array.isArray(v)) v.forEach(x => collectHoisted(x, set))
        else if (v && typeof v.type === 'string') collectHoisted(v, set)
      }
    }
    const scanFile = file => {
      const ast = acornMod.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module', locations: true })
      const issues = []
      const hasVar = (scopes, name) => GLOBALS.has(name) || scopes.some(s => s.has(name))
      const checkAssignTarget = (t, scopes, parent) => {
        if (!t) return
        if (t.type === 'MemberExpression') visit(t, scopes, parent, 'left')
        else if (t.type === 'Identifier') { if (!hasVar(scopes, t.name)) issues.push(`${t.name}@L${t.loc.start.line}`) }
        else if (t.type === 'AssignmentPattern') { checkAssignTarget(t.left, scopes, t); visit(t.right, scopes, t, 'right') }
        else if (t.type === 'RestElement') checkAssignTarget(t.argument, scopes, t)
        else if (t.type === 'ArrayPattern') t.elements.forEach(e => checkAssignTarget(e, scopes, t))
        else if (t.type === 'ObjectPattern') t.properties.forEach(p => {
          if (p.type === 'RestElement') checkAssignTarget(p.argument, scopes, p)
          else { if (p.computed) visit(p.key, scopes, p, 'key'); checkAssignTarget(p.value, scopes, p) }
        })
      }
      const walkParamDefaults = (t, scopes) => {
        if (!t) return
        if (t.type === 'AssignmentPattern') { walkParamDefaults(t.left, scopes); visit(t.right, scopes, t, 'right') }
        else if (t.type === 'RestElement') walkParamDefaults(t.argument, scopes)
        else if (t.type === 'ArrayPattern') t.elements.forEach(e => walkParamDefaults(e, scopes))
        else if (t.type === 'ObjectPattern') t.properties.forEach(p => {
          if (p.type === 'RestElement') walkParamDefaults(p.argument, scopes)
          else { if (p.computed) visit(p.key, scopes, p, 'key'); walkParamDefaults(p.value, scopes) }
        })
      }
      const visit = (node, scopes, parent, prop) => {
        if (!node || typeof node !== 'object') return
        if (node.type === 'ImportDeclaration') return
        if (node.type === 'ExportNamedDeclaration' && node.source) return
        if (node.type === 'Identifier') {
          const skip = (parent.type === 'VariableDeclarator' && prop === 'id')
            || ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && prop === 'id')
            || ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && prop === 'key' && !parent.computed)
            || (parent.type === 'MemberExpression' && prop === 'property' && !parent.computed)
            || ((parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') && prop === 'label')
            || parent.type === 'ImportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier'
            || (parent.type === 'ExportSpecifier' && prop === 'exported')
            || (parent.type === 'CatchClause' && prop === 'param')
            || parent.type === 'MetaProperty'
            || (parent.type === 'AssignmentPattern' && prop === 'left')
            || (parent.type === 'RestElement' && prop === 'argument')
            || (prop === 'params' && isFn(parent))
            || (parent.type === 'Property' && parent.shorthand && prop === 'key')
            || parent.type === 'ObjectPattern' || parent.type === 'ArrayPattern'
          if (!skip && !hasVar(scopes, node.name)) issues.push(`${node.name}@L${node.loc.start.line}`)
          return
        }
        let next = scopes
        if (isScope(node)) {
          const s = new Set()
          if (node.type === 'Program') {
            for (const st of node.body) {
              if (st.type === 'ImportDeclaration') st.specifiers.forEach(sp => s.add(sp.local.name))
              else if ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration) {
                const d = st.declaration
                if (d.id) s.add(d.id.name)
                if (d.type === 'VariableDeclaration') d.declarations.forEach(x => bindPat(x.id, s))
              } else if (st.type === 'VariableDeclaration') st.declarations.forEach(x => bindPat(x.id, s))
              else if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && st.id) s.add(st.id.name)
            }
            collectHoisted(node, s)
          } else {
            if ((node.type === 'FunctionExpression' || node.type === 'ClassExpression') && node.id) s.add(node.id.name)
            if (node.params) node.params.forEach(p => bindPat(p, s))
            if (node.type === 'CatchClause' && node.param) bindPat(node.param, s)
            if (isFn(node) && node.body?.type === 'BlockStatement') collectHoisted(node.body, s)
            const stmts = node.type === 'BlockStatement' ? node.body : node.type === 'SwitchStatement' ? node.cases.flatMap(c => c.consequent) : []
            for (const st of stmts) {
              if (st.type === 'VariableDeclaration' && st.kind !== 'var') st.declarations.forEach(d => bindPat(d.id, s))
              else if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && st.id) s.add(st.id.name)
            }
            if (['ForStatement','ForInStatement','ForOfStatement'].includes(node.type)) {
              const init = node.init || node.left
              if (init?.type === 'VariableDeclaration' && init.kind !== 'var') init.declarations.forEach(d => bindPat(d.id, s))
            }
          }
          next = [...scopes, s]
        }
        if (node.type === 'VariableDeclarator') { if (node.init) visit(node.init, next, node, 'init'); return }
        if (node.type === 'AssignmentExpression') {
          if (node.left.type === 'Identifier' || node.left.type === 'MemberExpression') visit(node.left, next, node, 'left')
          else checkAssignTarget(node.left, next, node)
          visit(node.right, next, node, 'right')
          return
        }
        if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
          node.params.forEach(p => walkParamDefaults(p, next))
          visit(node.body, next, node, 'body')
          return
        }
        for (const k of Object.keys(node)) {
          if (k === 'loc' || k === 'start' || k === 'end') continue
          const v = node[k]
          if (Array.isArray(v)) v.forEach(x => { if (x && typeof x.type === 'string') visit(x, next, node, k) })
          else if (v && typeof v.type === 'string') visit(v, next, node, k)
        }
      }
      visit(ast, [], null, null)
      return issues
    }
    const files = [join(here, 'index.js'), ...walkJs(join(here, 'ui')), ...walkJs(join(here, 'src'))]
    const problems = []
    for (const f of files) {
      try {
        const list = scanFile(f)
        if (list.length > 0) problems.push(`${relative(here, f)}: ${list.join(', ')}`)
      } catch (e) {
        problems.push(`${relative(here, f)}: parse error ${e?.message ?? e}`)
      }
    }
    if (problems.length === 0) ok(`0 个未声明标识符（已扫描 ${files.length} 个文件）`)
    else bad(`发现未声明标识符：\n      ${problems.slice(0, 12).join('\n      ')}`)
  }
}

// ── 2e. client.js 真渲染 + useEffect 挂载冒烟测试 ───────────────────────────
console.log('\n2e) client.js 真渲染与 useEffect 挂载冒烟测试')
{
  const smokeScript = `
    import fs from 'node:fs';
    import vm from 'node:vm';
    const src = fs.readFileSync(${JSON.stringify(resolve(here, 'client.js'))}, 'utf8');
    const errors = [];
    const unhandled = [];
    process.on('unhandledRejection', e => unhandled.push(String(e?.stack ?? e)));
    const noop = () => {};
    const makeEl = () => ({ style: {}, children: [], setAttribute: noop, appendChild: noop, addEventListener: noop, remove: noop, textContent: '', firstElementChild: null });
    const timers = [];
    const stubSetTimeout = (fn, ms) => { const id = { fn, ms }; timers.push(id); return id; };
    const stubSetInterval = () => ({});
    const stubClear = noop;
    const listeners = new Map();
    const win = {
      __ModuleLoader__: { load: spec => { loaded = spec; } },
      addEventListener: (k, fn) => { listeners.set(k, fn); },
      removeEventListener: noop,
      dispatchEvent: noop,
      localStorage: { getItem: () => '', setItem: noop },
      location: { reload: noop, href: 'http://localhost/' },
      open: () => null,
      confirm: () => false,
    };
    const doc = {
      documentElement: { lang: 'zh' },
      head: makeEl(),
      body: makeEl(),
      querySelector: () => null,
      getElementById: () => null,
      createElement: makeEl,
      createTextNode: () => ({}),
    };
    let loaded = null;
    let mockRiskAccepted = true;
    const fetchStub = async (url) => {
      const u = String(url);
      let body = {};
      if (u.includes('/handshake')) body = { token: 'test-token' };
      else if (u.includes('/summary')) body = { channels: { state: 'ready' }, settings: { hiddenChannels: [], riskAccepted: mockRiskAccepted } };
      else if (u.includes('/channels')) body = { statuses: { codearts: { accounts: { total: 1, enabled: 1 }, models: { total: 2, disabled: 0 } } } };
      else if (u.includes('/doubao/status')) body = { accounts: [{ id: 'd1', enabled: true, modelList: [{ id: '0', name: 'Fast', disabled: false }] }] };
      else if (u.includes('/qwenwork/status')) body = { signedIn: true, catalogFallback: false, lastFetchedAt: Date.now(), accounts: [{ id: 'q1', nickname: 'QW', enabled: true }], modelList: [{ id: 'qwen-max', name: 'Qwen Max', disabled: false }] };
      else if (u.includes('/deveco/status')) body = { signedIn: true, accounts: [{ id: 'v1', nickname: 'DE', enabled: true }], models: [{ id: 'm1', name: 'M1', disabled: false }] };
      else if (u.includes('/meooweb/status')) body = { signedIn: true, accounts: [{ id: 'm1', nickname: 'MW', enabled: true }], modelList: [{ id: 'auto', name: 'Auto', disabled: false }] };
      else if (u.includes('/meooweb/apikey')) body = { has: false, prefix: '', length: 0, path: '' };
      else if (u.includes('/meooweb/daily-login')) body = { supported: true, auto: false, autoWritable: true, amount: 2000, today: '2026-12-20', last: null };
      else if (u.includes('/meooweb/credits')) body = { accounts: [] };
      else if (u.includes('/meta')) body = { version: '3.8.3', reloadedAt: 0 };
      else if (u.includes('/mimo/status')) body = { signedIn: false, reason: 'not logged in' };
      else if (u.includes('/cli-lane/status') || u.includes('/antigravity/status')) body = { enabled: false, installed: false };
      else if (u.includes('/rpc')) body = { ok: true, reply: { ok: true, value: { autoCheckin: { enabled: false }, accounts: [], models: [{ id: 'm1', name: 'M1', disabled: false }], enabled: false, running: false, statuses: {} } } };
      return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
    };
    const Fragment = Symbol('Fragment');
    let hooks = [];
    let hookIdx = 0;
    const pendingEffects = [];
    const cleanups = [];
    const React = {
      Fragment,
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
      useState: init => {
        const target = hooks;
        const i = hookIdx++;
        if (!(i in target)) target[i] = typeof init === 'function' ? init() : init;
        return [target[i], v => { target[i] = typeof v === 'function' ? v(target[i]) : v; }];
      },
      useRef: init => { const target = hooks; const i = hookIdx++; if (!(i in target)) target[i] = { current: init }; return target[i]; },
      useMemo: fn => { const target = hooks; const i = hookIdx++; if (!(i in target)) target[i] = fn(); return target[i]; },
      useCallback: fn => fn,
      useEffect: (fn) => { pendingEffects.push(fn); },
    };
    const sandbox = {
      window: win, document: doc, fetch: fetchStub, AbortController, AbortSignal, URL, URLSearchParams,
      CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
      setTimeout: stubSetTimeout, clearTimeout: stubClear, setInterval: stubSetInterval, clearInterval: stubClear,
      Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, Error, Map, Set, RegExp, console,
      encodeURIComponent, decodeURIComponent,
      navigator: { clipboard: { writeText: async () => {} } },
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(src, sandbox, { filename: 'client.js' });
    if (!loaded || typeof loaded.factory !== 'function') throw new Error('client.js did not register via __ModuleLoader__.load');
    const mod = loaded.factory(id => { if (id === 'react') return React; throw new Error('unexpected require: ' + id); });
    const sections = [];
    const ctx = {
      locale: {
        bind: () => Object.assign(k => k, { locale: 'zh' }),
        register: () => noop,
        getLocale: () => ({ active: 'zh' }),
      },
      effect: fn => { const c = fn(); if (typeof c === 'function') cleanups.push(c); },
      inject: (_deps, cb) => { if (typeof cb === 'function') cb({ effect: noop, modelDirectories: null }); },
      slots: {
        inject: (_slot, cb) => cb(),
        register: (meta, render) => { sections.push({ meta, render }); return noop; },
      },
      connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
      get: () => null,
    };
    mod.apply(ctx);
    const settingsEntry = sections.find(s => s.meta?.id === 'get-it-for-free');
    if (!settingsEntry) throw new Error('SettingsPage slot not registered');
    const instHooksMap = new Map();
    const renderNode = (node, path = 'root', depth = 0) => {
      if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return;
      if (Array.isArray(node)) { node.forEach((c, i) => renderNode(c, path + '[' + i + ']', depth + 1)); return; }
      if (depth > 40) return;
      if (typeof node.type === 'function') {
        const key = path + ':' + (node.type.name || 'anon') + ':' + (node.props?.key ?? '');
        if (!instHooksMap.has(key)) instHooksMap.set(key, []);
        hooks = instHooksMap.get(key);
        hookIdx = 0;
        let out;
        try { out = node.type(node.props ?? {}); }
        catch (e) { errors.push(key + ' render: ' + (e?.stack ?? e)); return; }
        renderNode(out, key, depth + 1);
        return;
      }
      if (Array.isArray(node.children)) node.children.forEach((c, i) => renderNode(c, path + '/' + String(node.type) + '[' + i + ']', depth + 1));
    };
    const tFn = Object.assign(k => k, { locale: 'zh' });
    const runEffects = () => {
      const batch = pendingEffects.splice(0);
      for (const eff of batch) {
        try {
          const ret = eff();
          if (typeof ret === 'function') cleanups.push(ret);
          else if (ret && typeof ret.catch === 'function') ret.catch(e => errors.push('effect async: ' + (e?.stack ?? e)));
        } catch (e) {
          errors.push('effect sync: ' + (e?.stack ?? e));
        }
      }
    };
    const sp = settingsEntry.render({ t: tFn, ctx });
    renderNode(sp, 'settings');
    runEffects();
    await new Promise(r => setTimeout(r, 40));
    renderNode(sp, 'settings');
    runEffects();
    await new Promise(r => setTimeout(r, 40));
    // Re-render to exercise ChannelsPage + GatewayCard + CliLaneCard + MiMoCard + ChannelCards
    renderNode(sp, 'settings');
    runEffects();
    await new Promise(r => setTimeout(r, 40));
    renderNode(sp, 'settings');
    // Force RiskNotice render pass too
    const cpEntry = [...instHooksMap.entries()].find(([k]) => k.includes(':ChannelsPage:'));
    if (!cpEntry) throw new Error('ChannelsPage was not rendered');
    let riskRendered = false;
    const savedRiskIdx = cpEntry[1].findIndex((v, i) => v === true && i > 5 && i < cpEntry[1].length);
    if (savedRiskIdx >= 0) {
      // Also render DailyLoginRow explicitly
    }
    // Check QwenWork models tab (triggers formatQwenFetchedAt)
    for (const [k, hs] of instHooksMap.entries()) {
      if (k.includes(':ChannelCard:') && hs[0] === 'accounts') {
        hs[0] = 'models';
        if (k.includes(':qwenwork')) {
          hs[3] = [{ id: 'qwen-max', name: 'Qwen Max', disabled: false }];
          hs[4] = { catalogFallback: false, lastFetchedAt: Date.now() };
        }
      }
    }
    renderNode(sp, 'settings');
    const dailyEl = React.createElement(mod.__test.DailyLoginRow, {
      t: tFn,
      state: { supported: true, auto: true, autoWritable: true, amount: 2000, today: '2026-12-20', last: { day: '2026-12-20', result: 'granted' } },
      busy: false, running: false, onRun: noop, onAuto: noop,
    });
    renderNode(dailyEl, 'daily-login');
    // Exercise RiskNotice cleanly using a fresh SettingsPage pass with riskAccepted=false
    mockRiskAccepted = false;
    const spRisk = settingsEntry.render({ t: tFn, ctx });
    renderNode(spRisk, 'risk-pass');
    runEffects();
    await new Promise(r => setTimeout(r, 40));
    renderNode(spRisk, 'risk-pass');
    runEffects();
    await new Promise(r => setTimeout(r, 40));
    renderNode(spRisk, 'risk-pass');
    riskRendered = [...instHooksMap.keys()].some(rk => rk.includes(':RiskNotice:'));
    for (const c of cleanups) { try { c(); } catch (e) { errors.push('cleanup: ' + (e?.stack ?? e)); } }
    const cardSet = new Set([...instHooksMap.keys()].filter(k => k.includes(':ChannelCard:')).map(k => k.split(':').pop()));
    const hasCore = k => [...instHooksMap.keys()].some(n => n.includes(':' + k + ':'));
    for (const comp of ['SettingsPage', 'Shell', 'ChannelsPage', 'GatewayCard', 'CliLaneCard', 'MiMoCard', 'DailyLoginRow']) {
      if (!hasCore(comp)) errors.push('missing rendered component: ' + comp);
    }
    if (!riskRendered) errors.push('missing rendered component: RiskNotice');
    if (errors.length > 0 || unhandled.length > 0) {
      console.error('RENDER FAIL');
      for (const e of [...errors, ...unhandled].slice(0, 8)) console.error('  ' + e.split('\\n')[0]);
      process.exit(1);
    }
    console.log('RENDER OK (' + instHooksMap.size + ' instances, ' + cardSet.size + ' unique ChannelCards, riskNotice=' + riskRendered + ')');
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', smokeScript], { encoding: 'utf8' })
  const line = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.status === 0 && line.includes('RENDER OK')) ok(line)
  else bad(line.split('\n').slice(0, 10).join('\n      '))
}

// ── 3. 软链有没有断 ─────────────────────────────────────────────────────────
console.log('\n3) 软链')
{
  const link = join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-get-it-for-free')
  if (!existsSync(link)) bad(`${link} 不存在（插件没挂进 profile）`)
  else {
    let real = ''
    try { real = realpathSync(link) } catch (error) { real = `realpath 失败：${error?.message ?? error}` }
    if (resolve(real) === resolve(here)) ok(`指向 ${real}`)
    else bad(`指向 ${real}，但不是本目录（${here}）—— 很可能被面板「更新」换成了实体目录，源码改动不会生效`)
  }
}

// ── 4. 版本号 ───────────────────────────────────────────────────────────────
console.log('\n4) 版本号')
{
  const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
  ok(`package.json = ${pkg.version}`)
  info('设置页显示的版本应与这里一致；不一致说明宿主里跑的还是旧代码（重启 App）')
}

// ── 5. 本机网关 ─────────────────────────────────────────────────────────────
console.log('\n5) 本机 API 网关（OpenAI 兼容）')
{
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const keyPath = join(home, 'openai-gateway', 'api-key')
  let key = ''
  if (existsSync(keyPath)) {
    key = readFileSync(keyPath, 'utf8').trim()
    const mode = statSync(keyPath).mode & 0o777
    ok(`密钥文件存在（${keyPath}，权限 ${mode.toString(8)}）`)
    if (mode & 0o077) info('权限比 0600 宽，建议 chmod 600')
    if (!/^[A-Za-z0-9_-]{43}$/.test(key)) bad('密钥形态不是本插件生成的 43 位 base64url，网关会拒绝启动并报错（见 auth.ts）')
  } else {
    info(`密钥文件不存在：${keyPath}`)
    info('它只在你第一次启用网关时生成 —— 面板「本机 API 网关」卡片里按一下「启用网关」即可')
  }

  const statePath = join(home, 'channel-pack', 'state.json')
  if (existsSync(statePath)) {
    try {
      const state = JSON.parse(readFileSync(statePath, 'utf8'))
      info(`channel-pack state: gatewayEnabled=${state.gatewayEnabled}`)
    } catch (error) { info(`state.json 读不出来：${error?.message ?? error}`) }
  }

  const port = Number(process.env.DSH_OPENAI_GATEWAY_PORT ?? 8326)
  const base = `http://127.0.0.1:${port}`
  const probe = async (label, path, headers) => {
    try {
      const response = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(4000) })
      return { label, status: response.status }
    } catch (error) {
      return { label, status: 0, error: error?.name === 'TimeoutError' ? '4 秒没有响应' : String(error?.message ?? error) }
    }
  }
  const models = await probe('models', '/v1/models', key === '' ? {} : { authorization: `Bearer ${key}` })
  if (models.status === 200) ok(`${base}/v1/models → 200`)
  else if (models.status === 0) info(`${base} 没有监听（${models.error}）—— 网关关着，属正常，去面板打开`)
  else if (models.status === 401) bad(`${base}/v1/models → 401：网关活着但密钥对不上（密钥文件被换过？重新生成一次）`)
  else bad(`${base}/v1/models → HTTP ${models.status}`)

  if (models.status === 200) {
    const wrong = await probe('models-bad-key', '/v1/models', { authorization: 'Bearer definitely-not-the-key' })
    if (wrong.status === 401) ok('错密钥 → 401（鉴权生效）')
    else bad(`错密钥 → ${wrong.status}：任何人都能用这个端口，检查 authorized()`)
  }

  if (wantChat && models.status === 200 && chatModel !== undefined) {
    console.log(`\n6) 最小对话（模型 ${chatModel}，会消耗一点额度）`)
    try {
      const response = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: chatModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16, stream: false }),
        signal: AbortSignal.timeout(120000),
      })
      const text = await response.text()
      if (response.status === 200) ok(`200：${text.slice(0, 200)}`)
      else bad(`HTTP ${response.status}：${text.slice(0, 300)}`)
    } catch (error) {
      bad(`${error?.name === 'TimeoutError' ? '120 秒没有响应' : String(error?.message ?? error)}`)
    }
  } else if (models.status === 200) {
    info('想验一次真对话：node scripts/selftest.mjs --chat --model <provider>/<model>')
  }
}

console.log(failures === 0 ? '\n\x1b[32m全部通过\x1b[0m\n' : `\n\x1b[31m${failures} 项未通过\x1b[0m\n`)
process.exit(failures === 0 ? 0 : 1)