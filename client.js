window.__ModuleLoader__.load({
  id: 'dsh-get-it-for-free',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports

var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// ui/index.js
var index_exports = {};
__export(index_exports, {
  __test: () => __test,
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);

// ui/react.js
var import_react = __toESM(require("react"), 1);
var {
  createElement: h,
  Fragment,
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback
} = import_react.default;

// ui/state.js
var NS = "settings.getItForFree";
var inject = ["slots", "locale", "modelDirectories"];
var API = (() => {
  try {
    return new URL("api/get-it-for-free", document.baseURI).pathname;
  } catch {
    return "/api/get-it-for-free";
  }
})();
var apiToken;
var tokenAt = 0;
var TOKEN_RETRY_MS = 5e3;
function resetApiToken() {
  apiToken = void 0;
}
__name(resetApiToken, "resetApiToken");
async function ensureToken() {
  if (apiToken !== void 0 && (apiToken !== "" || Date.now() - tokenAt < TOKEN_RETRY_MS)) return apiToken;
  tokenAt = Date.now();
  try {
    const response = await fetch(`${API}/handshake`, { redirect: "error", cache: "no-store" });
    if (!response.ok) return apiToken = "";
    const payload = await response.json();
    apiToken = typeof payload?.token === "string" ? payload.token : "";
  } catch {
    apiToken = "";
  }
  return apiToken;
}
__name(ensureToken, "ensureToken");
function kilo(value) {
  const n = Math.round(Number(value) || 0);
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`;
  return String(n);
}
__name(kilo, "kilo");
function ago(ts, locale) {
  if (!ts) return "—";
  const seconds = Math.max(1, Math.round((Date.now() - ts) / 1e3));
  const zh = String(locale ?? "").toLowerCase().startsWith("zh");
  if (seconds < 60) return zh ? `${seconds} 秒前` : `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  return zh ? `${Math.round(hours / 24)} 天前` : `${Math.round(hours / 24)}d ago`;
}
__name(ago, "ago");

// ui/channels/registry.js
var CHANNEL_PROVIDERS = [
  { id: "codearts", name: "CodeArts", org: "华为云", accent: "#C7000B", login: "browser" },
  { id: "buddy", name: "WorkBuddy 国内版", org: "腾讯 · copilot.tencent.com", accent: "#0A7AFF", login: "browser" },
  { id: "workbuddy", name: "WorkBuddy 国际版", org: "腾讯 · workbuddy.ai", accent: "#0B63CE", login: "browser" },
  { id: "lobsterai", name: "LobsterAI", org: "有道", accent: "#FF6A00", login: "browser" },
  { id: "qodercn", name: "Qoder 中国版", org: "阿里系", accent: "#7A6CF0", login: "browser" },
  { id: "qoder", name: "Qoder 国际版", org: "阿里系 · qoder.com", accent: "#5B4BDB", login: "browser" },
  { id: "trae", name: "TRAE", org: "字节", accent: "#00BFA6", login: "browser" },
  { id: "raccoon", name: "Raccoon", org: "商汤", accent: "#00A6A6", login: "browser" },
  { id: "minimax", name: "MiniMax Code", org: "MiniMax", accent: "#E4007F", login: "browser" },
  { id: "zcode", name: "ZCode", org: "智谱", accent: "#3B6EF6", login: "browser" },
  { id: "loomy", name: "Loomy", org: "讯飞 · 微信扫码", accent: "#1182E4", login: "browser" },
  { id: "cline", name: "Cline", org: "Cline · app.cline.bot", accent: "#0EA5A5", login: "browser" },
  { id: "gemini", name: "Gemini", org: "Google · Antigravity", accent: "#4285F4", login: "browser" }
];
var FIXED_CARDS = [
  { id: "mimo", name: "MiMo", org: "小米 · 桌面端额度", accent: "#FF6900" },
  { id: "cli-lane", name: "CodeBuddy CLI", org: "腾讯 · 官方客户端通道", accent: "#0A7AFF" },
  { id: "antigravity", name: "Antigravity CLI", org: "Google · 官方客户端通道", accent: "#4285F4" },
  { id: "doubao", name: "豆包", org: "字节 · 网页版额度", accent: "#2C6BFF" },
  { id: "qwenwork", name: "千问办公", org: "阿里 · QwenWork", accent: "#615CED" },
  { id: "meoo-web", name: "秒悟", org: "秒悟 · meoo.com", accent: "#12B886" },
  { id: "deveco", name: "DevEco Code", org: "华为 · CodeGenie 额度", accent: "#C7000B" },
  { id: "capy", name: "Capy", org: "Capy · 网页端广告免费模型", accent: "#6C5CE7" },
  { id: "deepseek-web", name: "DeepSeek 网页版", org: "DeepSeek · 网页登录通道", accent: "#4D6BFE" }
];
var CHANNEL_CREDITS = {
  // 豆包不参与签到：上游把门设在请求签名/客户端上下文上（30 组参数实测恒回
  doubao: { status: true },
  codearts: { claim: true, status: true },
  buddy: { claim: true, status: true },
  workbuddy: { claim: true, status: true },
  lobsterai: { claim: true, status: true },
  qodercn: { claim: true, status: true },
  qoder: { claim: true, status: true },
  trae: { claim: true, status: true },
  cline: { unit: "dollars" },
  loomy: { claim: true, status: true },
  raccoon: { claim: true, status: true },
  minimax: { claim: true, status: true },
  zcode: { claim: true, status: true, unit: "tokens" },
  gemini: {},
  qwenwork: { status: true },
  "meoo-web": { status: true }
  // deveco 不列在这里：上游没有余额/额度查询接口，列进来只会让卡片显示「未返回余额数据」
};
var DOUBAO_CHANNEL = {
  id: "doubao",
  name: "豆包",
  org: "字节 · 网页版额度",
  accent: "#2C6BFF",
  login: "cookie",
  // 上游网页接口不下发思考块（实测 block_type 只有 10000），这条限制只能写在卡上。
  noteKey: "chan.doubao.note"
};
var QWENWORK_CHANNEL = {
  id: "qwenwork",
  name: "千问办公",
  org: "阿里 · QwenWork",
  accent: "#615CED",
  login: "device"
};
var DEVECO_CHANNEL = {
  id: "deveco",
  name: "DevEco Code",
  org: "华为 · CodeGenie 额度",
  accent: "#C7000B",
  login: "browser",
  noteKey: "chan.deveco.note"
};
var MEOOWEB_CHANNEL = {
  id: "meoo-web",
  name: "秒悟",
  org: "秒悟 · meoo.com",
  accent: "#12B886",
  login: "window"
};
var CAPY_CHANNEL = {
  id: "capy",
  name: "Capy",
  org: "Capy · 网页端广告免费模型",
  accent: "#6C5CE7",
  login: "window",
  noteKey: "chan.capy.note"
};
var DEEPSEEK_WEB_CHANNEL = {
  id: "deepseek-web",
  name: "DeepSeek 网页版",
  org: "DeepSeek · 网页登录通道",
  accent: "#4D6BFE",
  login: "window",
  noteKey: "chan.deepseekweb.note"
};
var AUTO_MODEL_REFRESH_MS = 30 * 60 * 1e3;
var AUTO_MODEL_REFRESH = /* @__PURE__ */ new Map();
function sameChannelTransport(left, right) {
  return left === right || left !== null && right !== null && typeof left === "object" && typeof right === "object" && left.connection === right.connection && left.call === right.call;
}
__name(sameChannelTransport, "sameChannelTransport");
function channelTransport(rpc) {
  return typeof rpc?.transport === "function" ? rpc.transport() : rpc;
}
__name(channelTransport, "channelTransport");

// ui/rpc.js
var lastRaw = "";
var lastTransportKind = "?";
async function api(path, options) {
  const { timeout = 8e3, ...fetchOptions } = options ?? {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    let response;
    for (let attempt = 0; ; attempt += 1) {
      const token = await ensureToken();
      const headers = { ...fetchOptions.headers ?? {} };
      if (token !== "") headers["x-dsh-token"] = token;
      response = await fetch(`${API}${path}`, { ...fetchOptions, headers, redirect: "error", signal: ctrl.signal });
      if (response.status !== 401 || attempt > 0) break;
      resetApiToken();
    }
    const text = await response.text();
    let payload;
    try {
      payload = text === "" ? {} : JSON.parse(text);
    } catch {
      payload = { error: text.slice(0, 200) };
    }
    if (!response.ok) {
      const failure = new Error(payload?.error ?? `HTTP ${response.status}`);
      failure.status = response.status;
      throw failure;
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}
__name(api, "api");
var post = /* @__PURE__ */ __name((path, body, timeout) => api(path, {
  method: "POST",
  headers: { "content-type": "application/json" },
  ...body === void 0 ? {} : { body: JSON.stringify(body) },
  ...timeout === void 0 ? {} : { timeout }
}), "post");
var isMissingRoute = /* @__PURE__ */ __name((error) => error?.status === 404 || error?.status === 405 || /^HTTP 40[45]$/.test(String(error?.message ?? error ?? "")) || String(error?.message ?? "").trim().toLowerCase() === "not found", "isMissingRoute");
function useAsync(loader, deps) {
  const [state, setState] = useState({ status: "loading", data: void 0, error: "" });
  const run = useCallback(() => {
    let alive = true;
    setState((current) => ({ ...current, status: "loading" }));
    loader().then((data) => {
      if (alive) setState({ status: "ready", data, error: "" });
    }).catch((error) => {
      if (alive) setState({ status: "error", data: void 0, error: String(error?.message ?? error) });
    });
    return () => {
      alive = false;
    };
  }, deps);
  useEffect(() => run(), [run]);
  return { ...state, reload: run };
}
__name(useAsync, "useAsync");
function useChannelRpc(ctx) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const readTransport = useCallback(() => {
    const current = ctxRef.current;
    let connection;
    try {
      connection = current?.connection;
    } catch {
    }
    if (connection === void 0 || connection === null) {
      try {
        connection = current?.get?.("connection");
      } catch {
      }
    }
    try {
      const call = connection?.rpc?.call;
      return typeof call === "function" ? { connection, call } : null;
    } catch {
      return null;
    }
  }, []);
  const [transport, setTransport] = useState(readTransport);
  useEffect(() => {
    let alive = true;
    const check = /* @__PURE__ */ __name(() => {
      if (!alive) return;
      const next = readTransport();
      setTransport((previous) => sameChannelTransport(previous, next) ? previous : next);
    }, "check");
    check();
    const timer = setInterval(check, 500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [readTransport]);
  const describeEnvelope = /* @__PURE__ */ __name((value) => {
    try {
      const keys = value === null || typeof value !== "object" ? String(value) : Object.keys(value).join(",");
      const reason = value?.error?.message ?? value?.message ?? value?.error;
      const detail = typeof reason === "string" && reason !== "" ? `：${reason}` : "";
      return `rpc-failed（{${keys}}${value?.type === void 0 ? "" : ` type=${String(value.type)}`}）${detail}`;
    } catch {
      return "rpc-failed";
    }
  }, "describeEnvelope");
  const isRpcFailure = /* @__PURE__ */ __name((value) => value !== null && typeof value === "object" && value.ok === false && (value.error !== void 0 || value.code !== void 0), "isRpcFailure");
  const unwrapEnvelope = /* @__PURE__ */ __name((value) => {
    let current = value;
    for (let depth = 0; depth < 4; depth++) {
      if (current === null || typeof current !== "object") return current;
      if (isRpcFailure(current)) throw new Error(describeEnvelope(current));
      if (current.ok === true && "value" in current) {
        current = current.value;
        continue;
      }
      if (current.type === "server-response" && "value" in current) {
        current = current.value;
        continue;
      }
      return current;
    }
    return current;
  }, "unwrapEnvelope");
  const envelopeRpc = useCallback(async (method, payload, timeoutMs = 6e4) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch("/api/channel-pack", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          rpcId: `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          method: "channel-pack",
          payload: { method, payload }
        }),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`http-${response.status}`);
      const rawText = await response.text();
      lastRaw = `status=${response.status} ${rawText.slice(0, 200)}`;
      let body;
      try {
        body = rawText === "" ? {} : JSON.parse(rawText);
      } catch {
        body = {};
      }
      if (body?.type === "server-response" && isRpcFailure(body)) throw new Error(describeEnvelope(body));
      const inner = body?.value ?? body;
      if (isRpcFailure(inner)) throw new Error(describeEnvelope(inner));
      if (inner?.ok === true && "value" in inner) return unwrapEnvelope(inner.value);
      return inner;
    } finally {
      clearTimeout(timer);
    }
  }, []);
  const rpc = useCallback(async (method, payload, timeoutMs = 6e4) => {
    try {
      const bridged = await post("/rpc", { method, payload }, timeoutMs);
      if (bridged?.ok === false) throw new Error(bridged.error ?? "bridge-failed");
      const inner = unwrapEnvelope(bridged?.reply);
      if (isRpcFailure(inner)) throw new Error(describeEnvelope(inner));
      if (inner?.ok === true && "value" in inner) {
        lastTransportKind = "bridge";
        return inner.value;
      }
      lastTransportKind = "bridge";
      return inner;
    } catch {
    }
    const latest = readTransport();
    if (latest === null) return await envelopeRpc(method, payload, timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const result = await latest.call.call(latest.connection.rpc, "/api", "channel-pack", { method, payload }, controller.signal);
      if (isRpcFailure(result)) throw new Error(describeEnvelope(result));
      if (result?.ok === true && "value" in result) {
        lastTransportKind = "rpc";
        return unwrapEnvelope(result.value);
      }
      lastTransportKind = "rpc";
      return result;
    } catch (error) {
      const reason = String(error?.message ?? error);
      if (reason === "no-connection" || /no connection|not provided|not registered|undefined is not a function/i.test(reason)) {
        lastTransportKind = "http";
        return await envelopeRpc(method, payload, timeoutMs);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }, [readTransport, transport]);
  rpc.transport = readTransport;
  return { available: true, rpc };
}
__name(useChannelRpc, "useChannelRpc");

// ui/i18n.js
var DICT = {
  zh: {
    "meta.title": "Get It For Free",
    "meta.description": "把你自己的免费/签到型大模型账号接进 DeepSeek Harness：登录一次，模型以普通 provider 出现在选择器里，并附 Token 看板与 OpenAI 兼容转发端口。",
    nav: "Get It For Free",
    title: "Get It For Free",
    loading: "正在加载…",
    loadFailed: "无法连接插件后端",
    retry: "重试",
    "reload.done": "插件已热重载（第 {n} 次）。",
    "reload.refresh": "刷新页面",
    "chan.title": "渠道接入",
    "chan.sub": "把各家的免费额度接进来：登录一次，模型就出现在对话框的模型选择器里。凭据只写入本机凭据库，页面永远拿不到明文。",
    "chan.pack.failed": "渠道包未挂载：{reason}（免费车道与 EAC 不受影响）",
    "chan.pack.hint": "渠道包由本插件内置（vendor/channel-pack），随插件一起升级。",
    "chan.meooweb.apikey.title": "官方接口",
    "chan.meooweb.apikey.on": "已配置 {prefix}…",
    "chan.meooweb.apikey.off": "未配置",
    "chan.meooweb.apikey.hint": "Kimi 与 GLM 走网页通道，其余模型走开放平台 Agent API：手输一把 meoo_ak_ 开头的控制面 API Key，或者用下面已登录的浏览器登录态现建一把。没配 Key 时所有模型都回落网页通道。",
    "chan.meooweb.apikey.placeholder": "粘贴 meoo_ak_ 开头的 API Key",
    "chan.meooweb.apikey.save": "保存",
    "chan.meooweb.apikey.auto": "用登录态自动生成",
    "chan.meooweb.apikey.autoHint": "拿卡片里已登录的网页 cookie 建一把新的 API Key 并保存（不显示明文）",
    "chan.meooweb.apikey.clear": "清除",
    "chan.meooweb.apikey.saved": "已保存，可用模型 {count} 个",
    "chan.meooweb.apikey.failed": "没成：{reason}",
    "chan.meooweb.apikey.empty": "API Key 是空的",
    "chan.meooweb.apikey.autoDone": "已生成并保存 {prefix}…",
    "chan.meooweb.apikey.cleared": "已清除，全部模型回落网页通道",
    "chan.meooweb.apikey.where": "落盘位置：{path}",
    "chan.meooweb.route.web": "网页",
    "chan.meooweb.route.api": "官方",
    "chan.meooweb.daily.title": "每日登录积分 {amount}",
    "chan.meooweb.daily.idle": "今天还没领",
    "chan.meooweb.daily.granted": "已领 {amount} 积分",
    "chan.meooweb.daily.already": "今天已经领过",
    "chan.meooweb.daily.failed": "没领成：{reason}",
    "chan.meooweb.daily.failedUnknown": "没领成（秒悟没说原因），可以再点一次",
    "chan.meooweb.daily.run": "领取今天",
    "chan.meooweb.daily.auto": "每天自动领",
    "chan.state.on": "已接入",
    "chan.state.off": "未接入",
    "chan.state.closed": "已关闭",
    "chan.meta.accounts": "账号",
    "chan.meta.models": "模型",
    "chan.act.add": "添加账号",
    "chan.trae.desktop.import": "从桌面端导入",
    "chan.trae.desktop.done": "已从桌面端同步：新增 {added}，更新 {updated}",
    "chan.trae.desktop.none": "没有可导入的桌面端账号（或已全部在池里且未更新）",
    "chan.wb.desktop.import": "从桌面端导入",
    "chan.wb.desktop.done": "已从桌面端同步：新增 {added}，更新 {updated}",
    "chan.wb.desktop.none": "没有可导入的 WorkBuddy AI 桌面端账号（或已全部在池里且未更新）",
    "chan.hide": "把这张卡收起来",
    "chan.add.title": "添加渠道",
    "chan.add.sub": "收起的点一下放回页面，没接账号的点一下直接去登录",
    "chan.add.none": "所有渠道都在页面上，也都接好了",
    "chan.add.unlinked": "未接入",
    "chan.hide.failed": "没保存成功",
    "chan.act.refresh": "续期",
    "chan.act.test": "测试",
    "chan.act.delete": "移除",
    "chan.act.claim": "一键领取",
    "chan.act.use": "用这个",
    "chan.act.inuse": "当前",
    "chan.fold.accounts": "账号",
    "chan.fold.models": "模型",
    "chan.doubao.note": "豆包只有「工作」Tab 下的「云电脑」能选模型（DeepSeek V4.1 Flash 等 9 个）；普通「对话」Tab 既不能选模型也没有思考。云电脑的思考在服务端发生但上游网页接口不下发思考块，所以这里看不到深度思考过程——是渠道限制，不是插件把内容丢了。",
    "chan.deveco.note": "DevEco Code 是华为 CodeGenie 提供的模型通道（GLM-5.3、GLM-5.1、DeepSeek V4.1 Flash 等）。点「登录」会打开华为授权页，回跳后自动接上；账号需为中国区。这条通道没有余额或额度查询接口，所以不显示剩余额度。文本模型收到带图请求时，这一轮会临时改走视觉旁路模型。",
    "chan.capy.note": "Capy 网页端广告零价模型通道（仅限 US/CA/GB/AU/NZ/IE 出口）。自动识别你本机代理 / TUN / 插件全局出口，无需在插件内重复配置节点。",
    "chan.capy.outlet.ready": "六国出口就绪",
    "chan.capy.outlet.needed": "需切六国代理",
    "chan.capy.outlet.retest": "重新检测",
    "chan.capy.outlet.collapse": "收起",
    "chan.capy.outlet.ok": "出口核验通过",
    "chan.capy.outlet.unqualified": "当前出口不在支持地区（US/CA/GB/AU/NZ/IE）",
    "chan.capy.cookie.toggle": "备用 Cookie",
    "chan.capy.cookie.placeholder": "备用：手动粘贴 __client Cookie",
    "chan.capy.cookie.submit": "验证 Cookie",
    "chan.deepseekweb.note": "DeepSeek 网页登录通道（快速 / 深度思考，独立浏览器自动捕获登录态；同时可在「搜索渠道」页作为免费登录态联网搜索源）。",
    "chan.deepseekweb.manual.hint": "浏览器自动捕获不可用时可手动粘贴凭证",
    "chan.deepseekweb.manual.toggle": "手动凭证",
    "chan.deepseekweb.manual.tokenPlaceholder": "粘贴 localStorage.userToken（可选）",
    "chan.deepseekweb.manual.cookiePlaceholder": "粘贴 Cookie（可选，与 Token 二选一或同填）",
    "chan.deepseekweb.manual.submit": "保存凭证",
    "chan.deepseekweb.manual.ok": "DeepSeek 网页凭证已保存",
    "nav.label": "渠道分区导航",
    "nav.models": "模型渠道",
    "nav.search": "搜索渠道",
    "search.title": "免费搜索渠道",
    "search.sub": "仅保留真正免费（免 Key 或仅需登录账号）的搜索引擎，不接入任何需要 API Key 的引擎。",
    "search.state.on": "内置搜索已启用",
    "search.state.off": "内置搜索未启用",
    "search.host.ok": "宿主 ctx.web 已就绪",
    "search.host.missing": "宿主未暴露 ctx.web（待升级）",
    "search.master.toggle": "启用内置免费搜索（不覆盖其他已选搜索源）",
    "search.auth.none": "免登录 · 零 API Key",
    "search.auth.account": "仅需登录账号 · 零 API Key",
    "search.engine.on": "已启用",
    "search.engine.off": "已停用",
    "search.engine.cooling": "冷却中",
    "search.engine.enable": "参与回退队列",
    "search.engine.test": "测试搜索",
    "search.moveUp": "上移",
    "search.moveDown": "下移",
    "search.test.empty": "未返回结果",
    "search.searxng.placeholder": "填入自建或公共免 Key SearXNG 实例地址",
    "search.searxng.save": "保存实例",
    "search.searxng.invalidUrl": "SearXNG 地址必须以 http:// 或 https:// 开头",
    "chan.noAccount": "还没有账号——点「添加账号」开始登录。",
    "chan.enabled": "已启用",
    "chan.act.enable": "启用",
    "chan.act.disable": "停用",
    "chan.expires.never": "长效",
    "chan.auth.expiry": "授权 {date} 到期（剩 {days} 天）",
    "chan.auth.expiring": "授权 {date} 到期，仅剩 {days} 天",
    "chan.auth.expired": "授权已到期（{date}），需重新登录",
    "chan.auth.hint": "这是 refresh_token 的绝对到期日：到点必须重新登录。卡片上另一个时间是临时 AK/SK，会自动续期。",
    "chan.disabled": "已停用",
    "chan.login.title": "登录 {name}",
    "chan.login.step1": "在浏览器中完成登录（若没有自动打开，点下面的按钮）。",
    "chan.login.step2": "登录成功后本页会自动完成，无需复制任何东西。",
    "chan.login.open": "打开登录页",
    "chan.login.cancel": "取消",
    "chan.login.waiting": "已打开登录页，等待授权…（最长等待 10 分钟）",
    "chan.login.expired": "等待超时，请重新发起登录。",
    "chan.login.done": "已接入：{login}",
    "chan.login.failed": "登录未完成：{reason}",
    "chan.login.windowDone": "已接入 {name}。",
    "chan.paste.done": "已接入秒悟。",
    "chan.acct.dead": "需要重新登录",
    "chan.auth.needsRelogin": "授权已失效，需重新登录",
    "chan.acct.relogin": "重登此账号",
    "chan.login.window": "正在等你在登录窗里完成登录…",
    "chan.test.ok": "连接正常（{ms} ms）",
    "chan.test.failed": "测试失败：{reason}",
    "chan.claim.result": "已领取 {count} 个账号，共 {credit} 积分。",
    "chan.claim.already": "今日已领 {count} 个账号。",
    "chan.claim.alreadyCredit": "今日已领 {count} 个账号，共 {credit} 积分。",
    "chan.claim.none": "今天没有可领取的积分。",
    "chan.claim.ineligible": "{count} 个账号无领取资格：{reason}",
    "chan.credit.ineligible": "无领取资格（官方政策收紧）",
    "chan.credit.today": "今日已领 {credit}",
    "chan.credit.todayPlain": "今日已领",
    "chan.model.free": "免费额度",
    "chan.model.dead": "已下架",
    "chan.model.forbidden": "无权调用",
    "chan.model.quotaBlocked": "额度不足",
    "chan.model.quotaBlockedHint": "上游把这个模型标成当前不可用（千问办公实测是免费额度耗尽，所有模型一起回 402）。额度恢复后标记自动消失，不用手动处理。",
    "chan.model.hidden": "已隐藏",
    "chan.model.restore": "恢复显示",
    "chan.model.off": "关闭",
    "chan.model.on": "开启",
    "chan.model.enableAll": "全部开启",
    "chan.model.disableAll": "全部关闭",
    "chan.model.enabledCount": "已开启 {enabled}/{total}",
    "chan.model.allScope": "仅操作当前渠道的全部模型",
    "chan.model.degrade": "降智测试",
    "chan.degrade.title": "降智测试 · {name}",
    "chan.degrade.running": "正在让它用 ASCII 画「测试」两个字…（极简模式，不调用任何工具）",
    "chan.degrade.meta": "首字 {first} ms · 总耗时 {total} ms · 账号 {account}",
    "chan.degrade.failed": "没测出来：{reason}",
    "chan.degrade.empty": "模型回了空内容（一个字都没吐）",
    "chan.degrade.retry": "再测一次",
    "chan.degrade.close": "关闭",
    "chan.error": "操作失败：{reason}",
    "chan.confirm.delete": "移除账号 {name}？该账号的凭据会一并删除。",
    "chan.rpc.unavailable": "宿主未提供 connection 服务，渠道操作暂不可用。",
    "gw.running": "运行中",
    "gw.stopped": "未运行",
    "gw.envBlocked": "已被环境变量停用",
    "gw.switch": "启用网关",
    "gw.key": "API Key",
    "gw.show": "显示",
    "gw.hide": "隐藏",
    "gw.keyNote": "明文凭据：只用于客户端配置，请勿外发。",
    "gw.keyNoneHint": "密钥文件还没生成，点「重新生成」立刻造一把（不需要先启动网关）。",
    "gw.copyConfig": "复制 base_url + Key",
    "gw.models": "可转发模型",
    "gw.channelTitle": "本机 API 网关",
    "gw.channelSub": "把各渠道模型合成一个 OpenAI 兼容端点，给本机其它工具当 API key 用。",
    "gw.base": "Base URL",
    "gw.copy": "复制",
    "gw.copied": "已复制",
    "gw.regenerate": "重新生成密钥",
    "gw.regenerated": "已生成新密钥，旧密钥立刻失效",
    "gw.test": "自检",
    "gw.testing": "自检中…",
    "gw.testModels": "模型 {count} 个",
    "gw.testAuthOk": "鉴权正常（错 key 返 401）",
    "gw.testAuthBad": "鉴权没生效（错 key 竟然 200）",
    "gw.testDead": "网关没响应：{reason}",
    "gw.testChat": "最小对话",
    "chan.credits.left": "剩余积分",
    "chan.credits.tokens": "剩余 Token",
    "chan.credits.dollars": "剩余余额（USD）",
    "chan.credits.quota": "剩余配额",
    "chan.credits.loaded": "已查询 {count} 个账号",
    "chan.credits.refresh": "刷新余额",
    "chan.models.refresh": "刷新模型",
    "chan.models.refreshed": "模型目录已刷新",
    "chan.credits.loading": "余额查询中…",
    "chan.credits.failed": "余额查询失败：{reason}",
    "chan.credits.partial": "{count} 个账号未能查询余额，请展开账号查看原因并重试。",
    "chan.credits.unavailable": "未返回余额数据",
    "chan.claim.failed": "领取失败：{reason}",
    "chan.auto.title": "每日自动签到",
    "chan.auto.running": "签到进行中…",
    "chan.auto.ran": "今日已自动签到",
    "chan.auto.off": "今日尚未签到",
    "chan.auto.last": "上次结果：{result}"
  },
  en: {
    "meta.title": "Get It For Free",
    "meta.description": "Your own free and check-in model accounts inside DeepSeek Harness: log in once, and their models show up as ordinary providers, with a token dashboard and an OpenAI-compatible local forward port.",
    nav: "Get It For Free",
    title: "Get It For Free",
    loading: "Loading…",
    loadFailed: "Cannot reach the plugin backend",
    retry: "Retry",
    "reload.done": "Plugin hot-reloaded (#{n}).",
    "reload.refresh": "Reload page",
    "chan.title": "Free channel access",
    "chan.sub": "Bring each vendor's free quota in: sign in once and its models appear in the composer's model picker. Credentials are written to the local credential store only — this page never sees them.",
    "chan.pack.failed": "Channel pack not mounted: {reason} (the free and EAC lanes are unaffected)",
    "chan.pack.hint": "The pack ships inside this plugin (vendor/channel-pack) and upgrades with it.",
    "chan.meooweb.apikey.title": "Official API",
    "chan.meooweb.apikey.on": "Configured {prefix}…",
    "chan.meooweb.apikey.off": "Not configured",
    "chan.meooweb.apikey.hint": "Kimi and GLM keep using the web session; every other model goes through the official Agent API. Paste a control-plane API key starting with meoo_ak_, or mint one from the web session the card is already signed in with. Without a key every model falls back to the web channel.",
    "chan.meooweb.apikey.placeholder": "Paste an API key starting with meoo_ak_",
    "chan.meooweb.apikey.save": "Save",
    "chan.meooweb.apikey.auto": "Mint from web session",
    "chan.meooweb.apikey.autoHint": "Create a fresh API key with the signed-in web cookie and save it (the plaintext is never shown)",
    "chan.meooweb.apikey.clear": "Clear",
    "chan.meooweb.apikey.saved": "Saved: {count} models available",
    "chan.meooweb.apikey.failed": "Failed: {reason}",
    "chan.meooweb.apikey.empty": "The API key is empty",
    "chan.meooweb.apikey.autoDone": "Minted and saved {prefix}…",
    "chan.meooweb.apikey.cleared": "Cleared: every model falls back to the web channel",
    "chan.meooweb.apikey.where": "Stored at: {path}",
    "chan.meooweb.route.web": "Web",
    "chan.meooweb.route.api": "Official",
    "chan.meooweb.daily.title": "Daily login credit {amount}",
    "chan.meooweb.daily.idle": "Not claimed today",
    "chan.meooweb.daily.granted": "Claimed {amount} credits",
    "chan.meooweb.daily.already": "Already claimed today",
    "chan.meooweb.daily.failed": "Not claimed: {reason}",
    "chan.meooweb.daily.failedUnknown": "Not claimed (meoo gave no reason) — try again",
    "chan.meooweb.daily.run": "Claim today",
    "chan.meooweb.daily.auto": "Auto-claim daily",
    "chan.state.on": "Connected",
    "chan.state.off": "Not connected",
    "chan.state.closed": "Turned off",
    "chan.meta.accounts": "Accounts",
    "chan.meta.models": "Models",
    "chan.act.add": "Add account",
    "chan.trae.desktop.import": "Import from desktop",
    "chan.trae.desktop.done": "Synced from desktop: {added} added, {updated} updated",
    "chan.trae.desktop.none": "No desktop account to import (or all already in pool and not newer)",
    "chan.wb.desktop.import": "Import from desktop",
    "chan.wb.desktop.done": "Synced from desktop: {added} added, {updated} updated",
    "chan.wb.desktop.none": "No WorkBuddy AI desktop account to import (or all already in pool and not newer)",
    "chan.hide": "Put this card away",
    "chan.add.title": "Add channel",
    "chan.add.sub": "Tap a put-away card to bring it back, or a channel with no account to sign in",
    "chan.add.none": "Every channel is on the page and connected",
    "chan.add.unlinked": "not connected",
    "chan.hide.failed": "Could not save",
    "chan.act.refresh": "Refresh",
    "chan.act.test": "Test",
    "chan.act.delete": "Remove",
    "chan.act.claim": "Claim daily",
    "chan.act.use": "Use this",
    "chan.act.inuse": "In use",
    "chan.fold.accounts": "Accounts",
    "chan.fold.models": "Models",
    "chan.doubao.note": "In Doubao only the “云电脑” item under the 工作 tab lets you pick a model (DeepSeek V4.1 Flash and 8 more); the plain 对话 tab has neither model choice nor thinking. Even on 云电脑 the thinking happens server-side and the web endpoint never streams the thinking blocks, so deep-thinking text is not visible here — that is a channel limit, not content dropped by this plugin.",
    "chan.deveco.note": "DevEco Code is Huawei CodeGenie model access (GLM-5.3, GLM-5.1, DeepSeek V4.1 Flash and more). Press “Log in” to open Huawei authorization; the account must be registered in China. This channel has no balance or quota endpoint, so no remaining-credit figure is shown. Text-only models reroute a turn with images to a vision fallback model.",
    "chan.capy.note": "Capy ad-supported zero-price web models (US/CA/GB/AU/NZ/IE egress only). Auto-detects your local proxy, TUN/VPN, or plugin global egress with zero setup.",
    "chan.capy.outlet.ready": "Egress Ready",
    "chan.capy.outlet.needed": "Switch to 6-Country Proxy",
    "chan.capy.outlet.retest": "Detect Again",
    "chan.capy.outlet.collapse": "Hide",
    "chan.capy.outlet.ok": "Egress verified",
    "chan.capy.outlet.unqualified": "Egress country not in US/CA/GB/AU/NZ/IE",
    "chan.capy.cookie.toggle": "Cookie Fallback",
    "chan.capy.cookie.placeholder": "Fallback: paste __client cookie",
    "chan.capy.cookie.submit": "Verify Cookie",
    "chan.deepseekweb.note": "DeepSeek Web login channel (Fast / Deep Thinking via independent browser CDP capture; also usable as a free account-only search source).",
    "chan.deepseekweb.manual.hint": "Fallback if browser capture is unavailable",
    "chan.deepseekweb.manual.toggle": "Manual Token",
    "chan.deepseekweb.manual.tokenPlaceholder": "Paste localStorage.userToken (optional)",
    "chan.deepseekweb.manual.cookiePlaceholder": "Paste Cookie (optional)",
    "chan.deepseekweb.manual.submit": "Save Credentials",
    "chan.deepseekweb.manual.ok": "DeepSeek Web credentials saved",
    "nav.label": "Channel section navigation",
    "nav.models": "Model Channels",
    "nav.search": "Search Channels",
    "search.title": "Free Search Channels",
    "search.sub": "Strictly zero-API-key engines only (keyless web engines or account-login web search).",
    "search.state.on": "Built-in Search On",
    "search.state.off": "Built-in Search Off",
    "search.host.ok": "Host ctx.web Ready",
    "search.host.missing": "Host ctx.web Unavailable",
    "search.master.toggle": "Enable built-in free search (non-preemptive)",
    "search.auth.none": "No Login · Zero API Key",
    "search.auth.account": "Account Login Only · Zero API Key",
    "search.engine.on": "Enabled",
    "search.engine.off": "Disabled",
    "search.engine.cooling": "Cooling Down",
    "search.engine.enable": "Enable in Fallback",
    "search.engine.test": "Test Search",
    "search.moveUp": "Up",
    "search.moveDown": "Down",
    "search.test.empty": "No results returned",
    "search.searxng.placeholder": "Self-hosted or public keyless SearXNG base URL",
    "search.searxng.save": "Save URL",
    "search.searxng.invalidUrl": "SearXNG URL must start with http:// or https://",
    "chan.noAccount": "No account yet — press “Add account” to sign in.",
    "chan.enabled": "Enabled",
    "chan.act.enable": "Enable",
    "chan.act.disable": "Disable",
    "chan.expires.never": "Long-lived",
    "chan.auth.expiry": "Auth expires {date} ({days}d left)",
    "chan.auth.expiring": "Auth expires {date} — only {days}d left",
    "chan.auth.expired": "Auth expired ({date}) — sign in again",
    "chan.auth.hint": "This is the absolute refresh_token expiry: re-login is required then. The other time on the card is the temporary AK/SK, which renews automatically.",
    "chan.disabled": "Disabled",
    "chan.login.title": "Sign in to {name}",
    "chan.login.step1": "Finish the sign-in in your browser (if it did not open, use the button below).",
    "chan.login.step2": "This page completes by itself once the browser flow does — nothing to copy.",
    "chan.login.open": "Open sign-in page",
    "chan.login.cancel": "Cancel",
    "chan.login.waiting": "Sign-in page opened; waiting for authorization… (up to 10 minutes)",
    "chan.login.expired": "Timed out — please start the sign-in again.",
    "chan.login.done": "Connected: {login}",
    "chan.login.failed": "Sign-in did not complete: {reason}",
    "chan.login.windowDone": "Connected: {name}.",
    "chan.paste.done": "Connected: 秒悟.",
    "chan.acct.dead": "Sign in again",
    "chan.auth.needsRelogin": "Authorization expired — sign in again",
    "chan.acct.relogin": "Reconnect this account",
    "chan.login.window": "Waiting for you to finish signing in the login window…",
    "chan.test.ok": "Connection healthy ({ms} ms)",
    "chan.test.failed": "Test failed: {reason}",
    "chan.claim.result": "Claimed for {count} account(s), {credit} credits in total.",
    "chan.claim.already": "{count} account(s) already claimed today.",
    "chan.claim.alreadyCredit": "{count} account(s) already claimed today, {credit} credits in total.",
    "chan.claim.none": "Nothing to claim today.",
    "chan.claim.ineligible": "{count} account(s) not eligible: {reason}",
    "chan.credit.ineligible": "Not eligible (policy change)",
    "chan.credit.today": "{credit} claimed today",
    "chan.credit.todayPlain": "Claimed today",
    "chan.model.free": "Free quota",
    "chan.model.dead": "Retired",
    "chan.model.forbidden": "No access",
    "chan.model.quotaBlocked": "Out of quota",
    "chan.model.quotaBlockedHint": "Upstream marks this model as currently unavailable (on QwenWork this was free-tier quota exhaustion — every model returns 402). The badge clears itself once quota returns; nothing to fix by hand.",
    "chan.model.hidden": "Hidden",
    "chan.model.restore": "Restore visibility",
    "chan.model.off": "Hide",
    "chan.model.on": "Show",
    "chan.model.enableAll": "Show all",
    "chan.model.disableAll": "Hide all",
    "chan.model.enabledCount": "Shown {enabled}/{total}",
    "chan.model.allScope": "Apply to all models in this channel only",
    "chan.model.degrade": "Dumbness check",
    "chan.degrade.title": "Dumbness check · {name}",
    "chan.degrade.running": "Asking it to draw the characters 测试 in ASCII… (minimal mode, no tools)",
    "chan.degrade.meta": "first token {first} ms · total {total} ms · account {account}",
    "chan.degrade.failed": "No result: {reason}",
    "chan.degrade.empty": "The model returned nothing at all",
    "chan.degrade.retry": "Run again",
    "chan.degrade.close": "Close",
    "chan.error": "Action failed: {reason}",
    "chan.confirm.delete": "Remove account {name}? Its credential is deleted with it.",
    "chan.rpc.unavailable": "This host exposes no connection service, so channel actions are unavailable.",
    "gw.running": "Running",
    "gw.stopped": "Not running",
    "gw.envBlocked": "Disabled by environment",
    "gw.switch": "Enable gateway",
    "gw.key": "API Key",
    "gw.show": "Show",
    "gw.hide": "Hide",
    "gw.keyNote": "A plaintext credential for client configuration — handle with care.",
    "gw.keyNoneHint": 'The key file is not created yet — press "Regenerate" to mint one now (the gateway does not need to be running).',
    "gw.copyConfig": "Copy base_url + key",
    "gw.models": "Servable models",
    "gw.channelTitle": "Local API gateway",
    "gw.channelSub": "One OpenAI-compatible endpoint over every channel model, usable as an API key by other local tools.",
    "gw.base": "Base URL",
    "gw.copy": "Copy",
    "gw.copied": "Copied",
    "gw.regenerate": "Regenerate key",
    "gw.regenerated": "New key minted; the old one stops working immediately",
    "gw.test": "Self-test",
    "gw.testing": "Testing…",
    "gw.testModels": "{count} models",
    "gw.testAuthOk": "Auth enforced (wrong key returns 401)",
    "gw.testAuthBad": "Auth not enforced (a wrong key returned 200)",
    "gw.testDead": "Gateway did not answer: {reason}",
    "gw.testChat": "Minimal chat",
    "chan.credits.left": "Credits left",
    "chan.credits.tokens": "Tokens left",
    "chan.credits.dollars": "Balance left (USD)",
    "chan.credits.quota": "Quota left",
    "chan.credits.loaded": "{count} accounts queried",
    "chan.credits.refresh": "Refresh balance",
    "chan.models.refresh": "Refresh models",
    "chan.models.refreshed": "Model catalog refreshed",
    "chan.credits.loading": "Querying balance…",
    "chan.credits.failed": "Balance query failed: {reason}",
    "chan.credits.partial": "Could not query {count} accounts. Expand accounts to see the reasons and retry.",
    "chan.credits.unavailable": "No balance data returned",
    "chan.claim.failed": "Claim failed: {reason}",
    "chan.auto.title": "Daily auto check-in",
    "chan.auto.running": "Check-in running…",
    "chan.auto.ran": "Checked in today",
    "chan.auto.off": "Not checked in today",
    "chan.auto.last": "Last result: {result}"
  }
};

// ui/styles.js
var CSS = `
.ofm_root{--ease-instrument:cubic-bezier(.16,1,.3,1);--ease-settle:cubic-bezier(.34,1.4,.4,1);--gap:14px;display:flex;flex-direction:column;gap:calc(var(--gap)*1.4);max-width:1080px;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary);-webkit-font-smoothing:antialiased}
.ofm_root>*{position:relative;z-index:1}
.ofm_root *{box-sizing:border-box}
.ofm_root ::-webkit-scrollbar{width:10px;height:10px}
.ofm_root ::-webkit-scrollbar-track{background:transparent}
.ofm_root ::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 32%,transparent);border-radius:99px;border:2.5px solid transparent;background-clip:padding-box}
.ofm_root ::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 52%,transparent);background-clip:padding-box;border:2.5px solid transparent}
.ofm_root{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 32%,transparent) transparent}
.ofm_root ::selection{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 24%,transparent)}
.ofm_root :focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 78%,transparent);outline-offset:2px;box-shadow:0 0 0 4px color-mix(in srgb,var(--dsw-alias-state-business-primary) 13%,transparent)}
.ofm_hero{position:relative;display:flex;flex-direction:column;gap:14px;padding:22px 24px;border-radius:20px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 78%,transparent);background:linear-gradient(165deg,color-mix(in srgb,var(--dsw-alias-bg-layer-3) 88%,transparent),color-mix(in srgb,var(--dsw-alias-bg-layer-1) 82%,transparent));overflow:hidden}
.ofm_hero::before{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(120% 150% at 12% -20%,color-mix(in srgb,var(--dsw-alias-state-business-primary) 13%,transparent),transparent 58%),radial-gradient(90% 120% at 88% 130%,color-mix(in srgb,var(--dsw-alias-state-success-primary) 7%,transparent),transparent 60%)}
.ofm_hero>*{position:relative}
.ofm_pagehead{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap}
.ofm_pagetitle{display:flex;flex-direction:column;gap:6px;min-width:0}
.ofm_pagetitle h2{margin:0;font-size:23px;font-weight:760;letter-spacing:-.6px;line-height:1.2;background:linear-gradient(120deg,var(--dsw-alias-label-primary) 20%,color-mix(in srgb,var(--dsw-alias-label-primary) 55%,var(--dsw-alias-state-business-primary)));-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
.ofm_pagesub{margin:0;font-size:12.5px;color:var(--dsw-alias-label-secondary);max-width:70ch}
.ofm_pagehead .ofm_pills{margin-left:auto}
.ofm_pills{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}
.ofm_pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 78%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 4%);font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;transition:border-color .16s ease,color .16s ease}
.ofm_pill.strong{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.ofm_dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:none}
.ofm_dot.ok{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 18%,transparent)}
.ofm_dot.warn{background:var(--dsw-alias-state-warning-primary,#f0a441);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 18%,transparent)}
.ofm_dot.err{background:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-error-primary) 18%,transparent)}
.ofm_badge{margin-left:auto;font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent);white-space:nowrap}
.ofm_badge.available{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
.ofm_badge.region-blocked{color:var(--dsw-alias-state-warning-primary,#f0a441);border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 10%,transparent)}
.ofm_badge.throttled,.ofm_badge.unavailable{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.ofm_badge.unknown{color:var(--dsw-alias-label-tertiary)}
.ofm_id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ofm_note{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.ofm_channote{max-width:76ch;padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 70%,transparent)}
.ofm_row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.ofm_btn{font:inherit;font-size:12px;font-weight:580;padding:6px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 84%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 5%),0 1px 2px rgb(0 0 0 / 6%);color:var(--dsw-alias-label-primary);cursor:pointer;transition:transform .18s var(--ease-instrument),border-color .2s var(--ease-instrument),background .2s var(--ease-instrument),box-shadow .22s var(--ease-instrument),opacity .16s ease}
.ofm_btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 62%,var(--dsw-alias-border-l2));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,var(--dsw-alias-bg-layer-3));transform:translateY(-1px);box-shadow:inset 0 1px 0 rgb(255 255 255 / 7%),0 3px 8px rgb(0 0 0 / 9%)}
.ofm_btn:active:not(:disabled){transform:scale(.985);transition-duration:.1s;box-shadow:inset 0 1px 0 rgb(255 255 255 / 4%)}
.ofm_btn:disabled{opacity:.45;cursor:default;box-shadow:none;transform:none}
.ofm_btn.primary{background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 88%,#fff),var(--dsw-alias-state-business-primary));border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 82%,#000);color:var(--dsw-alias-label-on-accent,#fff);box-shadow:inset 0 1px 0 rgb(255 255 255 / 18%),0 2px 8px color-mix(in srgb,var(--dsw-alias-state-business-primary) 32%,transparent)}
.ofm_btn.primary:hover:not(:disabled){background:linear-gradient(180deg,var(--dsw-alias-state-business-primary),color-mix(in srgb,var(--dsw-alias-state-business-primary) 88%,#000));border-color:var(--dsw-alias-state-business-primary);box-shadow:inset 0 1px 0 rgb(255 255 255 / 20%),0 4px 14px color-mix(in srgb,var(--dsw-alias-state-business-primary) 42%,transparent)}
.ofm_btn.ghost{background:transparent;box-shadow:none;border-color:transparent;color:var(--dsw-alias-label-secondary)}
.ofm_btn.ghost:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 80%,transparent);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary)}
.ofm_minibtn{font:inherit;font-size:11px;font-weight:540;padding:3px 9px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 85%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 70%,transparent);color:var(--dsw-alias-label-secondary);cursor:pointer;transition:transform .12s ease,border-color .16s ease,color .16s ease,background .16s ease,opacity .16s ease}
.ofm_minibtn:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 60%,transparent);color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,transparent);transform:translateY(-1px)}
.ofm_minibtn:active:not(:disabled){transform:scale(.96)}
.ofm_minibtn:disabled{opacity:.45;cursor:default;transform:none}
.ofm_minibtn.danger:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 60%,transparent);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent)}
.ofm_input{font:inherit;font-size:12px;padding:6px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:inset 0 1px 2px rgb(0 0 0 / 5%);color:var(--dsw-alias-label-primary);min-width:0;width:100%;transition:border-color .16s ease,box-shadow .16s ease}
.ofm_input::placeholder{color:var(--dsw-alias-label-tertiary)}
.ofm_input:hover{border-color:color-mix(in srgb,var(--dsw-alias-border-l2) 60%,var(--dsw-alias-label-tertiary))}
.ofm_input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 20%,transparent)}
.ofm_switch{display:inline-flex;align-items:center;gap:9px;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;appearance:none;background:transparent;border:0;padding:0;font:inherit;color:inherit}
.ofm_switch i{width:36px;height:20px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);box-shadow:inset 0 1px 3px rgb(0 0 0 / 8%);position:relative;transition:background .2s ease,border-color .2s ease,box-shadow .2s ease;flex:none}
.ofm_switch:hover i{filter:brightness(1.05)}
.ofm_switch[aria-checked="true"]:hover i{filter:brightness(1.08)}
.ofm_switch i::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary);box-shadow:0 1px 3px rgb(0 0 0 / 22%);transition:transform .26s cubic-bezier(.34,1.3,.64,1),background .2s ease,width .16s ease}
.ofm_switch:active i::after{width:17px}
.ofm_switch[aria-checked="true"] i{background:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 85%,#000);box-shadow:inset 0 1px 3px rgb(0 0 0 / 12%)}
.ofm_switch[aria-checked="true"] i::after{transform:translateX(16px);background:#fff}
.ofm_switch[aria-checked="true"]:active i::after{transform:translateX(13px)}
.ofm_switch:focus-visible i{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,transparent)}
.ofm_mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;padding:7px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);overflow-x:auto;white-space:pre;color:var(--dsw-alias-label-secondary)}
.ofm_callout{display:flex;gap:9px;padding:10px 12px;border-radius:11px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 9%,transparent);font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.ofm_error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}
.ofm_scrim{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;background:var(--dsw-alias-bg-mask-1, rgb(0 0 0 / 32%));backdrop-filter:var(--dsw-mask-blur, blur(8px)) saturate(140%);-webkit-backdrop-filter:var(--dsw-mask-blur, blur(8px)) saturate(140%);animation:ofm-fadein .24s ease}
@keyframes ofm-fadein{from{opacity:0}to{opacity:1}}
@keyframes ofm-popin{from{opacity:0;transform:translateY(16px) scale(.965)}to{opacity:1;transform:none}}
.ofm_toasts{position:fixed;right:18px;bottom:18px;z-index:1200;display:flex;flex-direction:column;gap:10px;max-width:min(380px,calc(100vw - 36px));font-family:inherit}
.ofm_toast{position:relative;display:flex;flex-direction:column;gap:6px;padding:12px 14px 12px 16px;border-radius:13px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 94%,transparent);backdrop-filter:blur(14px) saturate(150%);-webkit-backdrop-filter:blur(14px) saturate(150%);box-shadow:inset 0 1px 0 rgb(255 255 255 / 7%),0 14px 40px rgb(0 0 0 / 26%);font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-primary);animation:ofm-toast-rise .32s cubic-bezier(.16,1,.3,1);overflow:hidden}
.ofm_toast{transform-origin:bottom right;will-change:transform}
.ofm_toast::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--dsw-alias-state-business-primary)}
.ofm_toast.warn::before{background:var(--dsw-alias-state-warning-primary,#f0a441)}
.ofm_toast.urgent::before{background:var(--dsw-alias-state-error-primary)}
.ofm_toast.warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 42%,var(--dsw-alias-border-l2))}
.ofm_toast.urgent{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,var(--dsw-alias-border-l2))}
.ofm_toast .ofm_toasttitle{font-weight:660;font-size:12.5px;display:flex;align-items:center;gap:7px}
.ofm_toast .ofm_toastbody{color:var(--dsw-alias-label-secondary);max-height:180px;overflow:auto;overflow-wrap:anywhere}
.ofm_toast .ofm_toastbody p{margin:0 0 5px}
.ofm_toast .ofm_toastbody p:last-child{margin-bottom:0}
.ofm_toast .ofm_toastbody img{max-width:100%}
.ofm_toastactions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.ofm_toastclose{margin-left:auto;background:transparent;border:0;color:var(--dsw-alias-label-tertiary);cursor:pointer;font:inherit;font-size:13px;padding:0 2px;transition:color .14s ease}
.ofm_toastclose:hover{color:var(--dsw-alias-label-primary)}
@keyframes ofm-toast-rise{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}
.ofm_modal{width:min(520px,92vw);max-height:min(80vh,600px);border-radius:18px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 95%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 8%),0 28px 80px rgb(0 0 0 / 42%);display:flex;flex-direction:column;overflow:hidden;animation:ofm-popin .34s cubic-bezier(.16,1,.3,1)}
.ofm_modalhead{padding:17px 20px 11px;display:flex;align-items:center;gap:10px;font-size:15px;font-weight:720;letter-spacing:-.2px}
.ofm_modalbody{padding:4px 20px 16px;overflow:auto;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary)}
.ofm_modalbody p{margin:0 0 6px}
.ofm_modalfoot{display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 72%,transparent)}
@media (max-width:720px){
.ofm_pills{margin-left:0;width:100%}
}
.ofm_shell{position:relative;display:flex;flex-direction:column;gap:18px;max-width:1120px;isolation:isolate}
.ofm_aurora{position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden}
.ofm_aurora i{position:absolute;display:block;border-radius:50%;filter:blur(70px);opacity:.42;animation:ofmdrift 44s ease-in-out infinite alternate}
.ofm_aurora i:nth-child(1){width:46vw;height:46vw;left:-12vw;top:-14vw;background:radial-gradient(circle,color-mix(in srgb,var(--dsw-alias-state-business-primary) 62%,transparent),transparent 68%)}
.ofm_aurora i:nth-child(2){width:38vw;height:38vw;right:-10vw;top:4vh;background:radial-gradient(circle,rgba(62,207,160,.42),transparent 70%);animation-duration:56s;animation-delay:-12s}
.ofm_aurora i:nth-child(3){width:42vw;height:42vw;left:22vw;bottom:-18vw;background:radial-gradient(circle,rgba(227,106,166,.34),transparent 70%);animation-duration:64s;animation-delay:-26s}
@keyframes ofmdrift{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(3vw,2vh,0) scale(1.09)}100%{transform:translate3d(-3vw,-2vh,0) scale(.96)}}
.ofm_page{display:flex;flex-direction:column;gap:20px;animation:ofmpagein .4s cubic-bezier(.16,1,.3,1)}
@keyframes ofmpagein{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
.ofm_glass{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 68%,transparent);backdrop-filter:blur(16px) saturate(150%);-webkit-backdrop-filter:blur(16px) saturate(150%);border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 78%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 6%),0 12px 34px rgb(0 0 0 / 9%)}
.ofm_root .ofm_hero,.ofm_root .ofm_modal{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 70%,transparent);backdrop-filter:blur(18px) saturate(155%);-webkit-backdrop-filter:blur(18px) saturate(155%);box-shadow:inset 0 1px 0 rgb(255 255 255 / 7%),0 14px 40px rgb(0 0 0 / 10%)}
.ofm_chanwrap{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:14px}
.ofm_chan{position:relative;display:flex;flex-direction:column;gap:12px;padding:16px 17px 15px;border-radius:16px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 78%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 5%),0 1px 2px rgb(0 0 0 / 5%);overflow:hidden;transition:transform .22s cubic-bezier(.32,.72,0,1),box-shadow .24s ease,border-color .2s ease}
.ofm_chan::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,var(--chan-accent,var(--dsw-alias-state-business-primary)),transparent 78%);opacity:.95}
.ofm_chan:hover{transform:translateY(-3px);box-shadow:inset 0 1px 0 rgb(255 255 255 / 8%),0 18px 40px rgb(0 0 0 / 15%);border-color:color-mix(in srgb,var(--chan-accent,var(--dsw-alias-state-business-primary)) 55%,transparent)}
.ofm_chan.off{opacity:1;border-style:dashed;border-color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 42%,transparent)}
.ofm_chanhead{display:flex;align-items:center;gap:11px}
.ofm_chanid{display:flex;flex-direction:column;gap:2px;min-width:0}
.ofm_chanid b{font-size:14px;font-weight:700;letter-spacing:-.2px}
.ofm_chanid span{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ofm_chanstate{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary);padding:3px 10px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 90%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 70%,transparent);white-space:nowrap}
.ofm_chanmeta{display:flex;gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.ofm_chanmeta b{color:var(--dsw-alias-label-secondary);font-weight:650;font-variant-numeric:tabular-nums}
.ofm_chanacts{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ofm_apikey{margin-top:2px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.ofm_apikeybox{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:11px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent)}
.ofm_apikeyhead{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ofm_apikeyhead b{color:var(--dsw-alias-label-primary);font-weight:700}
.ofm_apikeyhint{margin:0}
.ofm_apikeyrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.ofm_apikeyrow .ofm_input{flex:1 1 190px;min-width:150px}
.ofm_daily{margin-top:2px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.ofm_dailybox{display:flex;flex-direction:column;gap:8px;padding:11px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent)}
.ofm_dailyhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ofm_dailyhead b{color:var(--dsw-alias-label-primary);font-weight:700}
.ofm_dailystate{font-variant-numeric:tabular-nums}
.ofm_dailyrow{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.ofm_chanclose{flex:none;width:24px;height:24px;display:grid;place-items:center;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:15px;line-height:1;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.ofm_chanclose:hover{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.ofm_addzone{display:flex;flex-direction:column;gap:9px;align-items:center;padding:4px 0 2px}
.ofm_addbtn{border-style:dashed!important}
.ofm_addlist{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;padding:10px;border-radius:13px;border:1px dashed color-mix(in srgb,var(--dsw-alias-border-l2) 90%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent)}
.ofm_addchip{display:inline-flex;flex-direction:column;gap:1px;align-items:flex-start;padding:6px 11px;border-radius:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 90%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 80%,transparent);cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);transition:border-color .15s ease,transform .15s ease}
.ofm_addchip:hover{border-color:var(--chan-accent,var(--dsw-alias-state-business-primary));transform:translateY(-1px)}
.ofm_addchip b{font-size:12.5px;color:var(--dsw-alias-label-primary)}
.ofm_addchip span{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.ofm_addchip.unlinked{border-style:dashed}
.ofm_addchip.unlinked b::before{content:'';display:inline-block;width:5px;height:5px;margin-right:5px;border-radius:50%;background:var(--chan-accent,var(--dsw-alias-state-business-primary));vertical-align:middle}
.ofm_acctlist{display:flex;flex-direction:column;gap:6px}
.ofm_acct{display:flex;align-items:center;flex-wrap:wrap;gap:9px;padding:7px 10px;border-radius:11px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 82%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 62%,transparent);font-size:12px;transition:border-color .16s ease,background .16s ease}
.ofm_acct:hover{border-color:var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 88%,transparent)}
.ofm_acct.pending{border-style:dashed}
.ofm_acct.current{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12B886) 46%,transparent)}
.ofm_acctname{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}
.ofm_acctmeta{font-size:10.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.ofm_balanceerror{flex-basis:100%;overflow-wrap:anywhere;color:var(--dsw-alias-state-error-primary);font-size:11px}
.ofm_acctacts{margin-left:auto;display:flex;gap:5px;flex-wrap:wrap}
.ofm_modellist{display:flex;flex-direction:column;gap:4px;max-height:238px;overflow:auto;padding-right:2px}
.ofm_modelrow{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent);font-size:11.5px;transition:background .15s ease}
.ofm_modelrow:hover{background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 85%,transparent)}
.ofm_modelrow.off{opacity:.5}
.ofm_modelrow .ofm_id{flex:1;min-width:0}
.ofm_tagpill{font-size:10px;font-weight:560;padding:1px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 90%,transparent);color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.ofm_tagpill.free{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent)}
.ofm_tagpill.dead{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.ofm_tagpill.authwarn{color:var(--dsw-alias-state-warning-primary,#f0a441);border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 12%,transparent)}
.ofm_tagpill.authdanger{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 60%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);font-weight:700}
.ofm_chanfold{border-top:1px dashed color-mix(in srgb,var(--dsw-alias-border-l1) 85%,transparent);padding-top:10px;display:flex;flex-direction:column;gap:8px}
.ofm_foldtoggle{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:transparent;border:0;cursor:pointer;font-family:inherit;padding:0;transition:color .15s ease}
.ofm_foldtoggle svg{transition:transform .3s cubic-bezier(.32,.72,0,1)}
.ofm_foldtoggle:hover svg{transform:translateY(1px)}
.ofm_foldtoggle:hover{color:var(--dsw-alias-label-primary)}
.ofm_foldtoggle svg{width:10px;height:10px;fill:currentColor;transition:transform .22s ease}
.ofm_foldtoggle[data-open="true"] svg{transform:rotate(90deg)}
.ofm_skel{position:relative;overflow:hidden;border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 60%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 60%,transparent);min-height:96px;animation:ofmpulse 1.8s ease-in-out infinite}
.ofm_skel::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 30%,color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent) 50%,transparent 70%);transform:translateX(-100%);animation:ofm-skel-shine 1.8s ease-in-out infinite}
@keyframes ofm-skel-shine{0%{transform:translateX(-100%)}60%,100%{transform:translateX(100%)}}
.ofm_skel::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent,rgb(255 255 255 / 8%) 42%,transparent 74%);animation:ofmshine 1.5s ease-in-out infinite}
@keyframes ofmshine{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
@keyframes ofmpulse{0%,100%{opacity:1}50%{opacity:.55}}
.ofm_loginbody{display:flex;flex-direction:column;gap:14px}
.ofm_loginstep{display:flex;gap:11px;align-items:flex-start;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.ofm_loginstep b{flex:none;width:21px;height:21px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:650;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);color:var(--dsw-alias-state-business-primary)}
.ofm_scanline{animation:ofmscan 2.2s ease-in-out infinite}
@keyframes ofmscan{0%,100%{opacity:.35}50%{opacity:.85}}
.ofm_credittotal b{color:var(--dsw-alias-state-success-primary);font-variant-numeric:tabular-nums}
.ofm_creditbadge{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:600;padding:2px 9px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 9%,transparent);color:var(--dsw-alias-state-warning-primary,#f0a441);white-space:nowrap}
.ofm_creditbadge.current{color:var(--dsw-alias-state-success-primary,#12B886);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12B886) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12B886) 9%,transparent)}
.ofm_creditbadge.strong{max-width:100%;white-space:normal;overflow-wrap:anywhere;color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent)}
.ofm_chan[data-state="on"]::before{background:linear-gradient(90deg,var(--chan-accent,var(--dsw-alias-state-business-primary)),color-mix(in srgb,var(--chan-accent,var(--dsw-alias-state-business-primary)) 30%,transparent));opacity:1}
.ofm_chan[data-state="on"]{border-color:color-mix(in srgb,var(--chan-accent,var(--dsw-alias-state-business-primary)) 34%,var(--dsw-alias-border-l2))}
.ofm_chan[data-state="idle"]::before{background:linear-gradient(90deg,var(--dsw-alias-state-warning-primary,#f0a441),transparent);opacity:.6}
.ofm_chan[data-state="off"]::before{background:linear-gradient(90deg,var(--dsw-alias-label-tertiary),transparent);opacity:.5}
.ofm_btn[aria-busy="true"]{position:relative;color:transparent !important;pointer-events:none}
.ofm_btn[aria-busy="true"]::after{content:"";position:absolute;left:50%;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;border:2px solid color-mix(in srgb,currentColor 30%,var(--dsw-alias-label-secondary));border-top-color:var(--dsw-alias-label-primary);animation:ofm-btn-spin .7s linear infinite}
@keyframes ofm-btn-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){
.ofm_root *,.ofm_root *::before,.ofm_root *::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}
.ofm_glass{transition:border-color .22s var(--ease-instrument),box-shadow .26s var(--ease-instrument),transform .22s var(--ease-instrument),background .22s var(--ease-instrument)}
.ofm_glass:hover{border-color:color-mix(in srgb,var(--dsw-alias-border-l2) 92%,var(--dsw-alias-state-business-primary));box-shadow:0 1px 2px rgb(0 0 0 / 5%),0 10px 28px -14px color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)}
.ofm_minibtn{transition:transform .14s var(--ease-instrument),border-color .18s var(--ease-instrument),color .18s var(--ease-instrument),background .18s var(--ease-instrument)}
.ofm_minibtn:active:not(:disabled){transform:scale(.98);transition-duration:.09s}
.ofm_root input,.ofm_root select,.ofm_root textarea{transition:border-color .18s var(--ease-instrument),box-shadow .2s var(--ease-instrument),background .18s var(--ease-instrument)}
@media (prefers-reduced-motion:reduce){
.ofm_glass,.ofm_minibtn{transition:none!important}
}
.ofm_root .ofm_btn{position: relative !important;
  overflow: hidden !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 7%) !important;
  transition: transform .16s var(--ease-settle), border-color .2s var(--ease-instrument), background .2s var(--ease-instrument), box-shadow .2s var(--ease-instrument), opacity .16s var(--ease-instrument) !important;}
.ofm_root .ofm_btn::after{content: "" !important;
  position: absolute !important;
  top: 0 !important; bottom: 0 !important;
  left: -60% !important; width: 42% !important;
  background: linear-gradient(100deg, transparent, rgb(255 255 255 / 14%), transparent) !important;
  transform: skewX(-18deg) !important;
  transition: left .5s var(--ease-instrument) !important;
  pointer-events: none !important;}
.ofm_root .ofm_btn:hover:not(:disabled){transform: translateY(-1px) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 10%) !important;}
.ofm_root .ofm_btn:hover:not(:disabled)::after{left: 118% !important;}
.ofm_root .ofm_btn:active:not(:disabled){transform: scale(.985) !important;
  transition-duration: .09s !important;
  box-shadow: inset 0 2px 5px rgb(0 0 0 / 14%), inset 0 1px 0 rgb(255 255 255 / 3%) !important;}
.ofm_root .ofm_btn.primary{box-shadow: inset 0 1px 0 rgb(255 255 255 / 22%), inset 0 -10px 18px -12px rgb(0 0 0 / 24%) !important;}
.ofm_root .ofm_btn.primary:hover:not(:disabled){box-shadow: inset 0 1px 0 rgb(255 255 255 / 26%), inset 0 -10px 18px -12px rgb(0 0 0 / 18%) !important;}
@media not (prefers-color-scheme: dark){
.ofm_root .ofm_btn{box-shadow: inset 0 1px 0 rgb(255 255 255 / 50%) !important;}
.ofm_root .ofm_btn:hover:not(:disabled){box-shadow: inset 0 1px 0 rgb(255 255 255 / 62%) !important;}
}
@media (prefers-reduced-motion: reduce){
.ofm_root .ofm_btn,.ofm_root .ofm_switch i,.ofm_root .ofm_switch i::after,.ofm_root .ofm_input{transition: border-color .12s ease, background .12s ease, box-shadow .12s ease, opacity .12s ease, color .12s ease !important;}
.ofm_root .ofm_btn:hover:not(:disabled),.ofm_root .ofm_btn:active:not(:disabled){transform: none !important;}
.ofm_root .ofm_switch:active i::after{width: 14px !important;}
.ofm_root .ofm_btn::after{content: none !important;}
.ofm_root .ofm_dot.ok{animation: none !important;
    opacity: 1 !important;}
}
.ofm_root .ofm_input{box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%), inset 0 2px 6px -2px rgb(0 0 0 / 10%) !important;
  transition: border-color .18s var(--ease-instrument), box-shadow .2s var(--ease-instrument), background .18s var(--ease-instrument) !important;}
.ofm_root .ofm_input:hover{border-color: color-mix(in srgb, var(--dsw-alias-border-l2) 55%, var(--dsw-alias-state-business-primary)) !important;}
.ofm_root .ofm_input:focus{border-color: var(--dsw-alias-state-business-primary) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%), inset 0 2px 6px -2px rgb(0 0 0 / 8%), 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent) !important;}
.ofm_root .ofm_switch i{box-shadow: inset 0 1px 3px rgb(0 0 0 / 10%), inset 0 -1px 0 rgb(255 255 255 / 4%) !important;
  transition: background .22s var(--ease-instrument), border-color .22s var(--ease-instrument), box-shadow .22s var(--ease-instrument) !important;}
.ofm_root .ofm_switch i::after{background: var(--dsw-alias-label-primary) !important;
  box-shadow: 0 1px 3px rgb(0 0 0 / 28%), inset 0 1px 0 rgb(255 255 255 / 20%) !important;
  transition: transform .28s var(--ease-settle), background .2s var(--ease-instrument), width .14s var(--ease-instrument) !important;}
.ofm_root .ofm_switch[aria-checked="true"] i{box-shadow: inset 0 1px 3px rgb(0 0 0 / 14%), inset 0 -1px 0 rgb(255 255 255 / 8%) !important;}
.ofm_root .ofm_switch[aria-checked="true"] i::after{background: var(--dsw-alias-label-on-accent, #fff) !important;}
.ofm_root .ofm_switch:active i::after{width: 17px !important;}
.ofm_root .ofm_pill{box-shadow: inset 0 1px 0 rgb(255 255 255 / 5%) !important;
  transition: border-color .2s var(--ease-instrument), color .2s var(--ease-instrument), background .2s var(--ease-instrument), transform .18s var(--ease-settle) !important;}
.ofm_root .ofm_badge{box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%) !important;
  transition: border-color .2s var(--ease-instrument), color .2s var(--ease-instrument), background .2s var(--ease-instrument) !important;}
@keyframes pl5-dot-breathe{0%,100%{ opacity:1; }
  50%{ opacity:.45; }}
.ofm_root .ofm_dot.ok{animation: pl5-dot-breathe 2.4s cubic-bezier(.4,0,.6,1) infinite !important;}
.ofm_root ::-webkit-scrollbar-thumb{background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 30%, transparent) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 8%), inset 0 -1px 0 rgb(0 0 0 / 10%) !important;
  transition: background .2s var(--ease-instrument) !important;}
.ofm_root ::-webkit-scrollbar-thumb:hover{background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 48%, transparent) !important;}
.ofm_root ::selection{background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent) !important;}
.ofm_root input,.ofm_root textarea{caret-color: var(--dsw-alias-state-business-primary) !important;}
.ofm_root :focus-visible{outline: 2px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, transparent) !important;
  outline-offset: 2px !important;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent) !important;
  transition: box-shadow .18s var(--ease-instrument), outline-color .18s var(--ease-instrument) !important;}
@media not (prefers-color-scheme: dark){
.ofm_root .ofm_btn{box-shadow: inset 0 1px 0 rgb(255 255 255 / 36%) !important;}
.ofm_root .ofm_btn:hover:not(:disabled){box-shadow: inset 0 1px 0 rgb(255 255 255 / 44%) !important;}
.ofm_root .ofm_pill,.ofm_root .ofm_badge{box-shadow: inset 0 1px 0 rgb(255 255 255 / 30%) !important;}
.ofm_root .ofm_input{box-shadow: inset 0 1px 0 rgb(255 255 255 / 34%), inset 0 2px 6px -2px rgb(0 0 0 / 6%) !important;}
}
.ofm_root .ofm_chan::before{height: 2px !important;
  box-shadow: 0 1px 0 rgb(255 255 255 / 6%) !important;}
.ofm_root .ofm_chan[data-state="on"]{border-color: color-mix(in srgb, var(--chan-accent, var(--dsw-alias-state-business-primary)) 30%, var(--dsw-alias-border-l2)) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 7%) !important;}
@media (prefers-reduced-motion:reduce){
.ofm_page{animation:none}
.ofm_chan{transition:none}
}
.ofm_root{font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue",
    Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
  letter-spacing: 0 !important;
  -webkit-font-smoothing: antialiased;}
.ofm_root .ofm_mono,.ofm_root .ofm_id{font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace !important;
  font-variant-numeric: tabular-nums !important;}
.ofm_root::before{display:none !important}
.ofm_root .ofm_aurora{display:none !important}
.ofm_root *,.ofm_root *::before,.ofm_root *::after{animation: none !important;
  transition: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  text-shadow: none !important;}
.ofm_root .ofm_btn::after{display:none !important}
.ofm_root .ofm_hero,.ofm_root .ofm_modal,.ofm_root .ofm_glass,.ofm_root .ofm_callout{background: var(--dsw-alias-bg-layer-2, transparent) !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  border-radius: 6px !important;
  box-shadow: none !important;}
.ofm_root .ofm_hero{background: var(--dsw-alias-bg-layer-1, transparent) !important}
.ofm_root .ofm_btn,.ofm_root .ofm_minibtn,.ofm_root .ofm_foldtoggle{background: transparent !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  border-radius: 4px !important;
  box-shadow: none !important;
  color: var(--dsw-alias-label-primary) !important;
  transform: none !important;}
.ofm_root .ofm_minibtn,.ofm_root .ofm_foldtoggle{border: 0 !important; padding-left: 0 !important; padding-right: 0 !important}
.ofm_root .ofm_btn:hover:not(:disabled),.ofm_root .ofm_minibtn:hover:not(:disabled){background: var(--dsw-alias-bg-layer-1, transparent) !important;
  border-color: var(--dsw-alias-label-tertiary, currentColor) !important;
  box-shadow: none !important;
  transform: none !important;}
.ofm_root .ofm_btn:disabled{opacity: .45 !important}
.ofm_root .ofm_input,.ofm_root .ofm_input:focus{background: var(--dsw-alias-bg-layer-1, transparent) !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  border-radius: 4px !important;
  box-shadow: none !important;
  outline: none !important;}
.ofm_root .ofm_input:focus{border-color: var(--dsw-alias-label-secondary, currentColor) !important}
.ofm_root .ofm_pill,.ofm_root .ofm_tagpill,.ofm_root .ofm_badge{border-radius: 4px !important;
  box-shadow: none !important;
  background: transparent !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  font-size: 11px !important;
  letter-spacing: 0 !important;}
.ofm_root .ofm_skel{border-radius: 3px !important; box-shadow: none !important}
.ofm_root ::-webkit-scrollbar{width: 8px !important; height: 8px !important}
.ofm_root ::-webkit-scrollbar-thumb{background: var(--dsw-alias-border-l2, currentColor) !important;
  border: 0 !important;
  border-radius: 2px !important;}
.ofm_root .ofm_pagetitle{font-size: 15px !important; font-weight: 600 !important; letter-spacing: 0 !important}
.ofm_root h1,.ofm_root h2,.ofm_root h3,.ofm_root h4{letter-spacing: 0 !important; text-transform: none !important}
.ofm_root,.ofm_root *{animation:none!important;transition:none!important;transform:none!important;box-shadow:none!important;text-shadow:none!important;backdrop-filter:none!important;filter:none!important;background-image:none!important}
.ofm_root{gap:10px!important;font-size:12.5px!important;max-width:960px!important}
.ofm_root::before,.ofm_aurora{display:none!important}
.ofm_hero,.ofm_chan,.ofm_modal,.ofm_callout,.ofm_glass{border-radius:4px!important;border:1px solid var(--dsw-alias-border-l1)!important;background:var(--dsw-alias-bg-layer-1)!important}
.ofm_chan{border-color:var(--dsw-alias-border-l1)!important}
.ofm_chan[data-state]{border-color:var(--dsw-alias-border-l1)!important;background:var(--dsw-alias-bg-layer-1)!important}
.ofm_chan[data-state]::before,.ofm_chan::before{display:none!important;background:none!important}
.ofm_chan[data-state]:hover{border-color:var(--dsw-alias-border-l2)!important}
.ofm_chan .ofm_chanmeta,.ofm_chan .ofm_note{color:var(--dsw-alias-label-tertiary)!important}
.ofm_chan .ofm_chanstate{color:var(--dsw-alias-label-secondary)!important;font-size:11.5px!important;font-weight:600!important}
.ofm_chan:hover{border-color:var(--dsw-alias-border-l2)!important}
.ofm_pill,.ofm_badge{border-radius:3px!important;border:1px solid var(--dsw-alias-border-l1)!important;background:transparent!important;color:var(--dsw-alias-label-secondary)!important;box-shadow:none!important;font-weight:500!important;letter-spacing:0!important;text-transform:none!important}
.ofm_dot{box-shadow:none!important}
.ofm_root button{border-radius:3px!important;border:1px solid var(--dsw-alias-border-l1)!important;background:transparent!important;box-shadow:none!important;font-weight:500!important;color:var(--dsw-alias-label-secondary)!important}
.ofm_root button:hover{background:var(--dsw-alias-bg-layer-2)!important;color:var(--dsw-alias-label-primary)!important}
.ofm_pagetitle h2{background:none!important;-webkit-text-fill-color:currentColor!important;color:var(--dsw-alias-label-primary)!important;font-size:15px!important;font-weight:600!important;letter-spacing:0!important}
.ofm_pagetitle p,.ofm_note{color:var(--dsw-alias-label-tertiary)!important;font-size:12px!important}
.ofm_root h3{font-size:12.5px!important;font-weight:600!important;letter-spacing:0!important;color:var(--dsw-alias-label-primary)!important}
.ofm_root .ofm_chan[data-state],.ofm_root .ofm_chan[data-state="on"],.ofm_root .ofm_chan[data-state="idle"],.ofm_root .ofm_chan[data-state="off"]{border-color:var(--dsw-alias-border-l1)!important;box-shadow:none!important;background:var(--dsw-alias-bg-layer-1)!important}
.ofm_root .ofm_chan[data-state]:hover{border-color:var(--dsw-alias-border-l2)!important;box-shadow:none!important}
.ofm_root .ofm_chan[data-state]::before,.ofm_root .ofm_chan[data-state]::after{display:none!important;background:none!important}
.ofm_root .ofm_btn.primary,.ofm_root button.primary{background:transparent!important;background-image:none!important;border:1px solid var(--dsw-alias-border-l1)!important;color:var(--dsw-alias-label-primary)!important;box-shadow:none!important}
.ofm_root .ofm_btn.primary:hover,.ofm_root button.primary:hover{background:var(--dsw-alias-bg-layer-2)!important;color:var(--dsw-alias-label-primary)!important}
.ofm_root .ofm_dot.ok,.ofm_root .ofm_dot.warn,.ofm_root .ofm_dot.err{background:var(--dsw-alias-label-tertiary)!important;box-shadow:none!important}
.ofm_root .ofm_dot.ok{background:#2ea043!important;box-shadow:0 0 0 3px rgb(46 160 67 / 18%)!important;opacity:1!important}
.ofm_root .ofm_pill .ofm_dot.ok{background:#2ea043!important}
.ofm_root .ofm_pill.ok{border-color:rgb(46 160 67 / 45%)!important;color:#2ea043!important}
.ofm_root{--gap:7px;gap:10px;line-height:1.45}
.ofm_root .ofm_hero{padding:14px 16px;gap:8px;border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.ofm_root .ofm_pagetitle h2{font-size:19px;letter-spacing:-.3px;background:none;-webkit-text-fill-color:currentColor;color:var(--dsw-alias-label-primary)}
.ofm_root .ofm_chanwrap{gap:10px;grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
.ofm_root .ofm_chan{padding:12px 13px;gap:8px;border-radius:12px;box-shadow:none;background:var(--dsw-alias-bg-layer-2)}
.ofm_root .ofm_chan:hover{transform:none;box-shadow:none}
.ofm_root .ofm_pill{padding:2px 8px;font-size:11px;box-shadow:none}
.ofm_root .ofm_dot.ok{box-shadow:none}
.ofm_root .ofm_btn{padding:5px 11px;font-size:11.5px;box-shadow:none;background:var(--dsw-alias-bg-layer-3)}
.ofm_root .ofm_btn:hover:not(:disabled){transform:none;box-shadow:none}
.ofm_root .ofm_row{gap:6px}
.ofm_risk{width:min(560px,94vw);max-height:88vh;border-radius:16px;border:1px solid #8a2020;background:#12100f;color:#e8e2dc;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 30px 90px rgb(0 0 0 / 62%)}
.ofm_risk_title{margin:0 0 4px;font-size:clamp(26px,4.2vw,40px);font-weight:900;letter-spacing:.16em;line-height:1.2;text-align:center;color:#f5f5f5;white-space:nowrap}
.ofm_risk_body{padding:16px 24px;overflow:auto;font-size:12.5px;line-height:1.85;color:#cfc4bc}
.ofm_risk_body p{margin:0 0 9px}
.ofm_risk_body b{color:#ff6b5e}
.ofm_risk_body ol{margin:0 0 10px;padding-left:18px}
.ofm_risk_body li{margin-bottom:6px}
.ofm_risk_foot{position:relative;padding:20px 24px 30px;display:flex;flex-direction:column;align-items:center;gap:22px;border-top:1px solid #3a1c1c}
.ofm_risk_delete{display:block;width:min(420px,100%);margin:0 auto;padding:20px 24px;border-radius:6px;border:2px solid #ff1f1f;background:#8b0000;color:#fff;font-size:19px;font-weight:900;line-height:1.35;letter-spacing:.12em;text-align:center;cursor:pointer;white-space:nowrap;text-shadow:0 1px 2px rgb(0 0 0 / 55%);box-shadow:0 0 0 1px rgb(255 31 31 / 45%),0 0 30px rgb(160 0 0 / 60%),0 12px 34px rgb(0 0 0 / 45%);animation:ofm-risk-pulse 1.8s ease-in-out infinite}
.ofm_risk_delete:hover{background:#a30000;border-color:#ff4d4d}
.ofm_risk_delete[disabled]{cursor:progress;opacity:.75;animation:none}
@keyframes ofm-risk-pulse{0%,100%{box-shadow:0 0 0 1px rgb(255 31 31 / 40%),0 0 22px rgb(160 0 0 / 45%),0 10px 28px rgb(0 0 0 / 40%)}50%{box-shadow:0 0 0 2px rgb(255 31 31 / 62%),0 0 42px rgb(160 0 0 / 72%),0 14px 38px rgb(0 0 0 / 50%)}}
.ofm_risk_ignore{align-self:flex-end;margin-top:-8px;padding:3px 6px;border:0;background:transparent;color:#3a3230;font-size:10.5px;line-height:1.4;cursor:pointer;opacity:.5;transition:opacity .2s ease,color .2s ease}
.ofm_risk_ignore:hover{opacity:.85;color:#6b5a55}
.ofm_root .ofm_chan.off{opacity:1!important;border-style:dashed!important;border-color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 52%,transparent)!important}
.ofm_root .ofm_chan[data-state="off"] .ofm_chanstate{color:var(--dsw-alias-label-primary)!important;
  background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 20%,transparent)!important;
  border-color:transparent!important;
  font-weight:700!important;
  font-size:11.5px!important;}
.ofm_root .ofm_chan[data-state="off"] .ofm_chanstate .ofm_dot{background:var(--dsw-alias-label-secondary)!important;box-shadow:none!important}
`;
function injectStyles() {
  const style = document.createElement("style");
  style.setAttribute("data-plugin", "dsh-get-it-for-free");
  style.textContent = CSS;
  document.head.appendChild(style);
  return () => style.remove();
}
__name(injectStyles, "injectStyles");

// ui/dom.js
var ALLOWED_TAGS = /* @__PURE__ */ new Set(["a", "abbr", "b", "blockquote", "br", "caption", "code", "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul"]);
var DROP_CONTENT_TAGS = /* @__PURE__ */ new Set(["script", "style", "iframe", "object", "embed", "noscript", "template", "textarea", "title", "svg", "math", "form", "input", "button", "select", "option", "video", "audio", "canvas", "link", "meta", "base"]);
var VOID_TAGS = /* @__PURE__ */ new Set(["br", "hr", "img"]);
var MAX_HTML_NODES = 4e3;
var ALLOWED_STYLE_PROPS = /* @__PURE__ */ new Set(["color", "background-color", "text-align", "font-weight", "font-style", "text-decoration"]);
var STYLE_CAMEL = { "background-color": "backgroundColor", "text-align": "textAlign", "font-weight": "fontWeight", "font-style": "fontStyle", "text-decoration": "textDecoration", color: "color" };
function safeUrl(raw, isImage) {
  const value = String(raw ?? "").trim();
  if (value === "" || value.length > 2e3) return void 0;
  const lower = value.toLowerCase();
  if (/^https?:\/\//.test(lower)) return value;
  if (lower.startsWith("mailto:") && /^[^@\s]+@[^@\s]+$/.test(value.slice(7))) return value;
  if (lower.startsWith("#")) return value;
  if (isImage && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(value)) return value;
  return void 0;
}
__name(safeUrl, "safeUrl");
function sanitizeStyle(raw) {
  const out = {};
  for (const decl of String(raw ?? "").split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    if (!ALLOWED_STYLE_PROPS.has(prop) || value === "" || value.length > 120) continue;
    if (/url\(|expression|javascript:|@|<|>/.test(value.toLowerCase())) continue;
    out[STYLE_CAMEL[prop]] = value;
  }
  return out;
}
__name(sanitizeStyle, "sanitizeStyle");
function sanitizeAttrs(tag, attrText) {
  const props = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrText ?? "")) !== null) {
    const key = match[1].toLowerCase();
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    if (key === "style") {
      const style = sanitizeStyle(value);
      if (Object.keys(style).length > 0) props.style = style;
      continue;
    }
    if (tag === "a" && key === "href") {
      const url = safeUrl(value);
      if (url !== void 0) {
        props.href = url;
        props.target = "_blank";
        props.rel = "noopener noreferrer";
      }
      continue;
    }
    if (tag === "img" && key === "src") {
      const url = safeUrl(value, true);
      if (url !== void 0) props.src = url;
      continue;
    }
    if ((tag === "img" || tag === "a") && key === "title") {
      props.title = value.slice(0, 300);
      continue;
    }
    if (tag === "img" && key === "alt") {
      props.alt = value.slice(0, 300);
      continue;
    }
    if ((key === "width" || key === "height") && /^\d{1,4}$/.test(value)) {
      props[key] = Number(value);
      continue;
    }
  }
  return props;
}
__name(sanitizeAttrs, "sanitizeAttrs");
function parseSafeHtml(html) {
  if (typeof html !== "string" || html.trim() === "") return [];
  const root = { type: "root", children: [] };
  const stack = [root];
  const top = /* @__PURE__ */ __name(() => stack[stack.length - 1], "top");
  let nodes = 0;
  let skipUntil = null;
  const tokenRe = /<!--[\s\S]*?-->|<\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>|<\s*([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  let match;
  while ((match = tokenRe.exec(html)) !== null) {
    if (nodes >= MAX_HTML_NODES) break;
    if (match[0].startsWith("<!--")) continue;
    if (match[4] !== void 0) {
      if (skipUntil === null) {
        const text = match[4];
        if (text.trim() !== "" || top().children.length > 0 && typeof top().children[top().children.length - 1] !== "string") {
          top().children.push(text);
        }
      }
      continue;
    }
    const name2 = (match[1] ?? match[2] ?? "").toLowerCase();
    if (name2 === "") continue;
    if (match[1] !== void 0) {
      if (skipUntil !== null) {
        if (name2 === skipUntil) skipUntil = null;
        continue;
      }
      if (!ALLOWED_TAGS.has(name2)) continue;
      let depth = stack.length - 1;
      while (depth > 0 && stack[depth].tag !== name2) depth -= 1;
      if (depth === 0) continue;
      while (stack.length - 1 > depth) {
        const dropped = stack.pop();
        top().children.push(...dropped.children);
      }
      const frame = stack.pop();
      top().children.push({ type: "el", tag: frame.tag, props: frame.props, children: frame.children });
      nodes += 1;
      continue;
    }
    if (skipUntil !== null) continue;
    if (DROP_CONTENT_TAGS.has(name2)) {
      skipUntil = name2;
      continue;
    }
    if (!ALLOWED_TAGS.has(name2)) continue;
    const props = sanitizeAttrs(name2, match[3]);
    if (name2 === "img" && props.src === void 0) continue;
    if (VOID_TAGS.has(name2)) {
      top().children.push({ type: "el", tag: name2, props, children: [] });
      nodes += 1;
      continue;
    }
    stack.push({ tag: name2, props, children: [] });
  }
  while (stack.length > 1) {
    const frame = stack.pop();
    top().children.push(...frame.children);
  }
  return root.children;
}
__name(parseSafeHtml, "parseSafeHtml");
function htmlToDom(nodes) {
  return nodes.map((node) => {
    if (typeof node === "string") return document.createTextNode(node);
    const el = document.createElement(node.tag);
    for (const [key, value] of Object.entries(node.props ?? {})) {
      if (key === "style") {
        Object.assign(el.style, value);
        continue;
      }
      el.setAttribute(key, String(value));
    }
    for (const child of htmlToDom(node.children ?? [])) el.appendChild(child);
    return el;
  });
}
__name(htmlToDom, "htmlToDom");
function toastHost() {
  let host = document.querySelector(".ofm_toasts");
  if (host === null) {
    host = document.createElement("div");
    host.className = "ofm_toasts";
    document.body.appendChild(host);
  }
  return host;
}
__name(toastHost, "toastHost");
function showToast({ title, body, html, tone, actions = [], holdMs = 1e4 }) {
  try {
    const host = toastHost();
    const card = document.createElement("div");
    card.className = "ofm_toast" + (tone === void 0 ? "" : ` ${tone}`);
    const head = document.createElement("div");
    head.className = "ofm_toasttitle";
    head.appendChild(document.createTextNode(title ?? ""));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ofm_toastclose";
    close.setAttribute("aria-label", "close");
    close.title = "✕";
    close.textContent = "✕";
    close.addEventListener("click", () => card.remove());
    head.appendChild(close);
    card.appendChild(head);
    if (body !== void 0 && body !== "") {
      const area = document.createElement("div");
      area.className = "ofm_toastbody";
      area.textContent = String(body);
      card.appendChild(area);
    } else if (html !== void 0) {
      const area = document.createElement("div");
      area.className = "ofm_toastbody";
      for (const node of htmlToDom(parseSafeHtml(html))) area.appendChild(node);
      card.appendChild(area);
    }
    if (actions.length > 0) {
      const row = document.createElement("div");
      row.className = "ofm_toastactions";
      for (const action of actions) {
        const btn2 = document.createElement("button");
        btn2.type = "button";
        btn2.className = "ofm_btn";
        btn2.textContent = action.label;
        btn2.addEventListener("click", () => {
          card.remove();
          action.onClick?.();
        });
        row.appendChild(btn2);
      }
      card.appendChild(row);
    }
    host.appendChild(card);
    while (host.children.length > 4) host.firstElementChild?.remove();
    if (holdMs > 0) {
      const timer = setTimeout(() => card.remove(), holdMs);
      timer.unref?.();
    }
    return card;
  } catch {
  }
  return void 0;
}
__name(showToast, "showToast");
var Switch = /* @__PURE__ */ __name((props) => h("button", {
  type: "button",
  className: "ofm_switch",
  role: "switch",
  "aria-checked": props.checked ? "true" : "false",
  disabled: props.disabled === true,
  onClick: props.onChange
}, h("i"), props.label === void 0 ? null : h("span", null, props.label)), "Switch");
var Pill = /* @__PURE__ */ __name((props) => h(
  "span",
  { className: `ofm_pill${props.strong ? " strong" : ""}` },
  props.tone === void 0 ? null : h("span", { className: `ofm_dot ${props.tone}` }),
  props.children
), "Pill");
var Button = /* @__PURE__ */ __name((props) => h("button", {
  type: "button",
  className: "ofm_btn" + (props.kind === void 0 ? "" : " " + props.kind),
  disabled: props.disabled,
  onClick: props.onClick,
  title: props.title
}, props.children), "Button");

// ui/channels/http-rpc-helpers.js
var parsePayload = /* @__PURE__ */ __name((payload) => {
  const body = payload !== null && typeof payload === "object" ? payload : {};
  return {
    body,
    accountId: typeof body.accountId === "string" ? body.accountId : "",
    modelId: typeof body.modelId === "string" ? body.modelId : "",
    disabled: body.disabled !== false
  };
}, "parsePayload");
var statusTimeout = /* @__PURE__ */ __name((timeoutMs, longMs = 6e4) => timeoutMs && timeoutMs > 3e4 ? longMs : 3e4, "statusTimeout");
var validateLoginUrl = /* @__PURE__ */ __name((raw) => {
  const value = typeof raw === "string" ? raw : "";
  if (value === "") return "";
  try {
    const target = new URL(value);
    return ["http:", "https:"].includes(target.protocol) && value.length <= 2048 ? value : "";
  } catch {
    return "";
  }
}, "validateLoginUrl");
var callOrMissing = /* @__PURE__ */ __name(async (fn, fallback) => {
  try {
    return await fn();
  } catch (error) {
    if (isMissingRoute(error)) return typeof fallback === "function" ? await fallback() : fallback;
    throw error;
  }
}, "callOrMissing");
var wrapRpc = /* @__PURE__ */ __name((transport, handler) => {
  handler.transport = () => transport;
  return handler;
}, "wrapRpc");
var countStatus = /* @__PURE__ */ __name((accounts, models, extra = {}) => ({
  ...extra,
  accounts: { total: accounts.length, enabled: accounts.filter((row) => row?.enabled !== false).length },
  models: { total: models.length, disabled: models.filter((row) => row?.disabled === true).length }
}), "countStatus");
var emptyStatus = /* @__PURE__ */ __name((extra = {}) => ({
  ...extra,
  accounts: { total: 0, enabled: 0 },
  models: { total: 0, disabled: 0 }
}), "emptyStatus");
var singleAccountRow = /* @__PURE__ */ __name((id, nickname) => ({
  id,
  nickname,
  enabled: true,
  active: true,
  expiresAt: 0,
  refreshable: true
}), "singleAccountRow");
var emptyCreditRow = /* @__PURE__ */ __name((accountId) => ({
  accountId,
  status: { todayCheckedIn: false, todayCredit: 0, lastCheckinAt: 0, lastStatus: "" }
}), "emptyCreditRow");
var mapAccounts = /* @__PURE__ */ __name((rows, fallbackId, fallbackName) => {
  if (rows.length > 0) return { accounts: rows };
  return { accounts: [singleAccountRow(fallbackId, fallbackName)] };
}, "mapAccounts");
var normalizeModels = /* @__PURE__ */ __name((data) => {
  if (Array.isArray(data?.modelList)) {
    return data.modelList.filter((row) => row !== null && typeof row === "object" && typeof row.id === "string" && row.id !== "").map((row) => ({
      id: row.id,
      name: typeof row.name === "string" && row.name !== "" ? row.name : row.id,
      disabled: row.disabled === true,
      dead: row.dead === true
    }));
  }
  const names = Array.isArray(data?.modelNames) ? data.modelNames : [];
  return names.filter((name2) => typeof name2 === "string" && name2 !== "").map((name2) => ({ id: name2, name: name2, disabled: false, dead: false }));
}, "normalizeModels");
var createStandardChannelRpc = /* @__PURE__ */ __name((prefix, { name: name2 = `${prefix.replace(/^\//, "")}-rest`, defaultAccountId, defaultAccountName, extraHandlers = {} } = {}) => {
  const transport = { name: name2 };
  const base = prefix.replace(/\/+$/, "");
  const providerId = base.slice(1);
  return wrapRpc(transport, async (method, payload, timeoutMs) => {
    if (typeof extraHandlers[method] === "function") {
      return extraHandlers[method](payload, timeoutMs);
    }
    const { body, modelId, disabled } = parsePayload(payload);
    const readStatus = statusTimeout(timeoutMs);
    const load = /* @__PURE__ */ __name((timeout = readStatus) => api(`${base}/status`, { timeout }), "load");
    switch (method) {
      case "status":
        return load();
      case "account.list":
      case "accounts.list": {
        const data = await load();
        if (data?.signedIn !== true) return { accounts: [], activeAccountId: "" };
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        const mapped = mapAccounts(rows, defaultAccountId ?? `${providerId}-default`, defaultAccountName ?? data?.accountName ?? providerId);
        return {
          accounts: mapped.accounts.map((row) => ({ ...row, online: true })),
          activeAccountId: mapped.accounts[0]?.id ?? ""
        };
      }
      case "model.list":
      case "models.list": {
        const data = await load();
        if (data?.signedIn !== true) return { models: [], catalogFallback: false, lastFetchedAt: 0 };
        return {
          models: normalizeModels(data).map((row) => ({ ...row, isFree: true })),
          catalogFallback: false,
          lastFetchedAt: 0
        };
      }
      case "model.refresh":
      case "models.refresh":
      case "refresh": {
        const value = await callOrMissing(() => post(`${base}/refresh`, {}, 6e4), null);
        return { refreshed: [providerId], value };
      }
      case "model.setDisabled":
      case "models.toggle":
        return post(`${base}/models/toggle`, { ids: [modelId], disabled }, 3e4);
      case "model.setAllDisabled":
      case "models.toggleAll": {
        let ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string" && id !== "") : [];
        if (ids.length === 0) {
          const data = await load();
          ids = normalizeModels(data).map((row) => row.id);
        }
        return post(`${base}/models/toggle`, { ids, disabled }, 6e4);
      }
      case "model.clearDead":
      case "account.update":
      case "account.use":
        return { ok: true };
      case "credits.status":
      case "credits.balances":
        return { accounts: [] };
      case "degrade.test":
        return { ok: true, unsupported: "degrade.test" };
      case "apikey.status":
        return { has: false, prefix: "", length: 0, path: "", unsupported: "apikey.status" };
      case "dailyLogin.state":
        return { supported: false, auto: false, last: null };
      case "account.test":
      case "account.refresh": {
        try {
          const value = await callOrMissing(() => post(`${base}/refresh`, {}, 6e4), { ok: true });
          return { ok: value?.ok !== false, ms: 0, message: String(value?.error ?? "") };
        } catch (error) {
          return { ok: false, ms: 0, message: String(error?.message ?? error).slice(0, 120) };
        }
      }
      case "account.delete":
      case "logout":
        return post(`${base}/logout`, {}, 25e3);
      case "login.window": {
        const reply = await post(`${base}/login`, body, timeoutMs && timeoutMs > 6e4 ? timeoutMs : 36e4);
        return reply ?? { ok: false, error: "登录窗没有响应" };
      }
      case "account.create":
      case "login": {
        const reply = await post(`${base}/login`, body, 6e4);
        return { accountId: `${providerId}-login`, loginUrl: validateLoginUrl(reply?.url), ...reply };
      }
      case "login.poll": {
        const data = await load(2e4);
        if (data?.loginPending === true) return { done: false };
        if (data?.signedIn === true) {
          const rows = Array.isArray(data?.accounts) ? data.accounts : [];
          return { done: true, success: true, login: String(rows[0]?.nickname ?? defaultAccountName ?? providerId) };
        }
        return { done: true, success: false, error: String(data?.error ?? "") || "登录未完成" };
      }
      case "login.cancel":
        try {
          return await post(`${base}/login/cancel`, {}, 15e3);
        } catch {
          return { pending: false, cancelled: false };
        }
      default:
        return { ok: true, unsupported: String(method) };
    }
  });
}, "createStandardChannelRpc");

// ui/channels/qwenwork-rpc.js
var QWENWORK_TRANSPORT = { name: "qwenwork-rest" };
var qwenworkModelsOf = normalizeModels;
function formatQwenFetchedAt(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "--:--";
  const d = new Date(n);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
__name(formatQwenFetchedAt, "formatQwenFetchedAt");
function createQwenWorkRpc() {
  let loginBaseline = 0;
  return wrapRpc(QWENWORK_TRANSPORT, async (method, payload, timeoutMs) => {
    const { body, modelId, accountId, disabled } = parsePayload(payload);
    const readStatus = statusTimeout(timeoutMs);
    const load = /* @__PURE__ */ __name((timeout = readStatus) => api("/qwenwork/status", { timeout }), "load");
    switch (method) {
      case "account.list": {
        const data = await load();
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        if (rows.length > 0) return { accounts: rows, activeAccountId: data?.activeAccountId ?? "" };
        if (data?.signedIn !== true) return { accounts: [] };
        const nickname = String(data?.account?.name ?? data?.account?.email ?? "").trim() || "千问办公";
        return { accounts: [singleAccountRow("qwenwork", nickname)] };
      }
      case "model.list": {
        const data = await load();
        return { models: qwenworkModelsOf(data), catalogFallback: data?.catalogFallback === true, lastFetchedAt: Number(data?.lastFetchedAt ?? 0) };
      }
      case "model.refresh": {
        const value = await callOrMissing(() => post("/qwenwork/reload", {}, 18e4), null);
        if (value === null) return { refreshed: [] };
        const reason = value !== null && typeof value === "object" && "refreshError" in value ? typeof value.refreshError === "string" ? value.refreshError : "" : typeof value?.error === "string" ? value.error : "";
        if (reason !== "") throw new Error(reason);
        return { refreshed: ["qwenwork"], value };
      }
      case "model.setDisabled":
        return post("/qwenwork/models/toggle", { ids: [modelId], disabled }, 3e4);
      case "model.setAllDisabled":
        return post("/qwenwork/models/toggle", { all: true, disabled }, 6e4);
      case "model.clearDead":
        return { ok: true };
      case "credits.status": {
        const data = await load();
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        return { accounts: rows.map((row) => emptyCreditRow(row.id)) };
      }
      case "credits.balances": {
        const data = await load();
        const rows = Array.isArray(data?.accounts) ? data.accounts.filter((row) => row.enabled !== false) : [];
        if (rows.length === 0) return { accounts: [] };
        const accounts = await Promise.all(rows.map(async (row) => {
          const nickname = row.nickname ?? "千问办公";
          try {
            const value = await api(`/qwenwork/quota?accountId=${encodeURIComponent(row.id)}`, { timeout: 9e4 });
            if (value?.signedIn !== true) return { accountId: row.id, nickname, balance: null, error: String(value?.error ?? "") };
            const quota = value?.quota ?? null;
            const total = Number.isFinite(quota?.remaining) ? quota.remaining : Number.isFinite(quota?.left) ? quota.left : 0;
            return { accountId: row.id, nickname, balance: { total, unit: typeof quota?.unit === "string" && quota.unit !== "" ? quota.unit : "" } };
          } catch (error) {
            return { accountId: row.id, nickname, balance: null, error: String(error?.message ?? error) };
          }
        }));
        return { accounts };
      }
      case "account.test": {
        const result = await post("/qwenwork/test", accountId === "" ? {} : { accountId }, 18e4);
        const ok = result?.ok === true;
        return {
          ok,
          ms: Number(result?.ms ?? result?.totalMs ?? 0),
          latencyMs: Number(result?.firstMs ?? 0),
          message: ok ? String(result?.message ?? result?.text ?? "").slice(0, 80) : String(result?.message ?? result?.error ?? "失败")
        };
      }
      case "account.refresh": {
        try {
          const result = await post("/qwenwork/renew", accountId === "" ? {} : { accountId }, 9e4);
          return { ok: result?.ok === true };
        } catch {
          return { ok: false };
        }
      }
      case "account.update":
        return accountId === "" ? { ok: false } : post("/qwenwork/accounts/update", { accountId, patch: body.patch ?? {} }, 3e4);
      case "account.delete":
        return accountId !== "" ? post("/qwenwork/accounts/remove", { accountId }, 25e3) : post("/qwenwork/logout", {}, 25e3);
      case "account.use":
        return accountId === "" ? { ok: false } : post("/qwenwork/accounts/use", { accountId }, 6e4);
      case "account.create": {
        const before = await load(15e3).catch(() => null);
        loginBaseline = Array.isArray(before?.accounts) ? before.accounts.length : 0;
        const reply = await callOrMissing(() => post("/qwenwork/accounts/create", {}, 3e4), () => post("/qwenwork/login", {}, 3e4));
        return { accountId: "qwenwork-login", loginUrl: validateLoginUrl(reply?.url) };
      }
      case "login.poll": {
        const data = await load(15e3);
        const error = typeof data?.error === "string" ? data.error : "";
        if (error !== "") return { done: true, success: false, error };
        if (data?.signedIn !== true) return { done: false };
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        if (rows.length > loginBaseline) {
          const fresh = rows[rows.length - 1];
          return { done: true, success: true, login: String(fresh?.nickname ?? fresh?.email ?? "").trim() || "千问办公" };
        }
        if (loginBaseline > 0) return { done: false };
        return { done: true, success: true, login: String(data?.account?.email ?? data?.account?.name ?? "").trim() || "千问办公" };
      }
      case "degrade.test":
        return post("/qwenwork/degrade", { modelId }, 24e4);
      default:
        return { ok: true, unsupported: String(method) };
    }
  });
}
__name(createQwenWorkRpc, "createQwenWorkRpc");

// ui/channels/meoo-web-rpc.js
var MEOOWEB_TRANSPORT = { name: "meoo-web-rest" };
var MEOO_COOKIE_ROUTE_RE = /(^|[/\-])(kimi|moonshot|glm|bigmodel|minimax)([/\-]|$)/i;
var meooRouteOf = /* @__PURE__ */ __name((id) => {
  const value = String(id ?? "").trim();
  if (value === "" || value === "auto") return "cookie";
  return MEOO_COOKIE_ROUTE_RE.test(value) ? "cookie" : "agent";
}, "meooRouteOf");
function DailyLoginRow(props) {
  const { t, state, busy, running, onRun, onAuto } = props;
  if (state?.supported !== true) return null;
  const amount = Number.isFinite(Number(state.amount)) && Number(state.amount) > 0 ? Number(state.amount) : 2e3;
  const last = state.last !== null && typeof state.last === "object" ? state.last : null;
  const today = typeof state.today === "string" ? state.today : "";
  const result = last === null ? "" : String(last.result ?? "");
  const isToday = result === "failed" || last === null || String(last.day ?? "") === "" || String(last.day) === today;
  const reason = String(last?.error ?? "").trim();
  const line = result === "failed" ? reason === "" ? t("chan.meooweb.daily.failedUnknown") : t("chan.meooweb.daily.failed").replace("{reason}", reason) : result === "granted" ? t("chan.meooweb.daily.granted").replace("{amount}", String(amount)) : result === "alreadyGranted" && isToday ? t("chan.meooweb.daily.already") : t("chan.meooweb.daily.idle");
  const tone = result === "failed" ? "err" : result === "granted" ? "ok" : "";
  return h(
    "div",
    { className: "ofm_daily" },
    h(
      "div",
      { className: "ofm_dailybox" },
      h(
        "div",
        { className: "ofm_dailyhead" },
        h("b", null, t("chan.meooweb.daily.title").replace("{amount}", String(amount))),
        h("span", { className: `ofm_dot ${tone}` }),
        h("span", { className: "ofm_dailystate", role: "status" }, line)
      ),
      h(
        "div",
        { className: "ofm_dailyrow" },
        h("button", {
          type: "button",
          className: "ofm_btn",
          disabled: busy === true,
          "aria-busy": running === true ? "true" : void 0,
          onClick: /* @__PURE__ */ __name(() => {
            if (typeof onRun === "function") onRun();
          }, "onClick")
        }, running === true ? "…" : t("chan.meooweb.daily.run")),
        state.autoWritable === true ? h(Switch, {
          checked: state.auto === true,
          label: t("chan.meooweb.daily.auto"),
          disabled: busy === true,
          onChange: /* @__PURE__ */ __name(() => {
            if (typeof onAuto === "function") onAuto(state.auto !== true);
          }, "onChange")
        }) : null
      )
    )
  );
}
__name(DailyLoginRow, "DailyLoginRow");
function createMeooWebRpc() {
  return wrapRpc(MEOOWEB_TRANSPORT, async (method, payload, timeoutMs) => {
    const { body, accountId, modelId, disabled } = parsePayload(payload);
    const readStatus = statusTimeout(timeoutMs, 9e4);
    const load = /* @__PURE__ */ __name((timeout = readStatus) => api("/meooweb/status", { timeout }), "load");
    switch (method) {
      case "account.list": {
        const data = await load();
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        if (rows.length > 0) return { accounts: rows, activeAccountId: data?.activeAccountId ?? "" };
        if (data?.signedIn !== true) return { accounts: [], error: data?.error ?? "" };
        return { accounts: [singleAccountRow("meoo-web", String(data?.account?.name ?? "").trim() || "秒悟")], activeAccountId: "meoo-web" };
      }
      case "model.list": {
        const data = await load();
        return {
          models: qwenworkModelsOf(data).map((row) => ({
            ...row,
            route: row.route === "cookie" || row.route === "agent" ? row.route : meooRouteOf(row.id)
          }))
        };
      }
      case "model.refresh": {
        const value = await callOrMissing(() => post("/meooweb/models/refresh", {}, 9e4), null);
        if (value === null) return { refreshed: [] };
        if (Array.isArray(value?.models) && value.models.length === 0) throw new Error("秒悟没有返回任何模型，请重新登录后再试");
        return { refreshed: ["meoo-web"], value };
      }
      case "model.setDisabled":
        return post("/meooweb/model/disabled", { id: modelId, disabled }, 3e4);
      case "model.setAllDisabled":
        return post("/meooweb/model/all", { disabled }, 3e4);
      case "model.clearDead":
        return { ok: true };
      case "credits.status": {
        const data = await load();
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        if (rows.length > 0) return { accounts: rows.map((row) => emptyCreditRow(row.id)) };
        return { accounts: data?.signedIn === true ? [emptyCreditRow("meoo-web")] : [] };
      }
      case "credits.balances": {
        const data = await callOrMissing(() => api("/meooweb/credits", { timeout: readStatus }), null);
        if (data === null) return { accounts: [] };
        return {
          accounts: (Array.isArray(data?.accounts) ? data.accounts : []).map((row) => ({
            accountId: row.accountId,
            nickname: row.nickname,
            balance: row.balance ?? null,
            plan: row.plan ?? null,
            used: row.used,
            total: row.total,
            expiresAt: row.expiresAt,
            error: String(row.error ?? "")
          }))
        };
      }
      case "account.test": {
        const result = await post("/meooweb/test", {}, 12e4);
        return { ok: result?.ok === true, ms: Number(result?.ms ?? 0), latencyMs: 0, message: String(result?.message ?? result?.error ?? "失败").slice(0, 120) };
      }
      case "account.refresh":
        try {
          await post("/meooweb/models/refresh", {}, 9e4);
          return { ok: true };
        } catch {
          return { ok: false };
        }
      case "account.use":
        return accountId === "" ? { ok: false } : callOrMissing(() => post("/meooweb/accounts/use", { accountId }, 9e4), { ok: false, unsupported: "account.use" });
      case "account.update": {
        const patch = body.patch !== null && typeof body.patch === "object" ? body.patch : {};
        return accountId === "" ? { ok: true } : callOrMissing(() => post("/meooweb/accounts/update", { accountId, patch }, 45e3), { ok: true });
      }
      case "account.delete":
        return accountId === "" ? post("/meooweb/logout", {}, 25e3) : callOrMissing(() => post("/meooweb/accounts/remove", { accountId }, 45e3), () => post("/meooweb/logout", {}, 25e3));
      case "account.create": {
        const text = typeof body.text === "string" ? body.text : "";
        if (text.trim() === "") return { ok: false, needsText: true };
        const reply = await callOrMissing(() => post("/meooweb/accounts/create", { text }, 12e4), () => post("/meooweb/login", { text }, 12e4));
        return { ok: reply?.ok === true, accountId: typeof reply?.account?.id === "string" ? reply.account.id : "", error: typeof reply?.error === "string" ? reply.error : "" };
      }
      case "login.poll": {
        const data = await load(15e3);
        return data?.signedIn === true ? { done: true, success: true, login: "秒悟" } : { done: false };
      }
      case "login.window": {
        const clear = body.clear !== false;
        const reply = await callOrMissing(() => post("/meooweb/login-window", { accountId, clear }, 36e4), { ok: false, error: "这个宿主版本还没有登录窗，请更新插件后重启 DSH", unavailable: true });
        return reply ?? { ok: false, error: "登录窗没有回话" };
      }
      case "login.available":
        return callOrMissing(async () => {
          const data = await api("/meooweb/login-available", { timeout: 15e3 });
          return { available: data?.available === true, staging: typeof data?.staging === "string" ? data.staging : "" };
        }, { available: false, staging: "" });
      case "apikey.status":
        return callOrMissing(() => api("/meooweb/apikey", { timeout: 2e4 }), { has: false, prefix: "", length: 0, path: "", unsupported: "apikey.status" });
      case "apikey.set": {
        const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        return apiKey === "" ? { ok: false, needsText: true } : post("/meooweb/apikey", { apiKey }, 9e4);
      }
      case "apikey.clear":
        return callOrMissing(() => post("/meooweb/apikey/clear", {}, 3e4), { ok: false, unsupported: "apikey.clear" });
      case "apikey.auto":
        return callOrMissing(() => post("/meooweb/apikey/auto", {}, 12e4), { ok: false, error: "这个宿主版本还没有这条路由，请更新插件后重启 DSH" });
      case "dailyLogin.state":
        return callOrMissing(() => api("/meooweb/daily-login", { timeout: 2e4 }), { supported: false, auto: false, last: null });
      case "dailyLogin.run":
        return callOrMissing(() => post("/meooweb/daily-login", {}, 12e4), { ok: false, unsupported: true });
      case "dailyLogin.auto":
        return callOrMissing(() => post("/meooweb/daily-login/auto", { enabled: body.enabled !== false }, 3e4), { ok: false, unsupported: true });
      case "degrade.test":
        return { ok: true, unsupported: "degrade.test" };
      default:
        return { ok: true, unsupported: String(method) };
    }
  });
}
__name(createMeooWebRpc, "createMeooWebRpc");

// ui/channels/doubao-rpc.js
var DOUBAO_TRANSPORT = { name: "doubao-rest" };
function createDoubaoRpc() {
  return wrapRpc(DOUBAO_TRANSPORT, async (method, payload, timeoutMs) => {
    const { body, accountId, modelId, disabled } = parsePayload(payload);
    const readStatus = statusTimeout(timeoutMs);
    const load = /* @__PURE__ */ __name((timeout = readStatus) => api("/doubao/status", { timeout }), "load");
    switch (method) {
      case "account.list": {
        const data = await load();
        return {
          accounts: (data?.accounts ?? []).map((row) => ({
            id: row.id,
            nickname: row.accountName || row.name || row.id,
            enabled: row.enabled !== false,
            expiresAt: 0,
            refreshable: true,
            online: row.online === true
          }))
        };
      }
      case "model.list": {
        const data = await load();
        const merged = /* @__PURE__ */ new Map();
        for (const account of data?.accounts ?? []) {
          for (const model of account.modelList ?? []) {
            const previous = merged.get(model.id);
            const off = model.disabled === true;
            if (previous === void 0) merged.set(model.id, { id: model.id, name: model.name || model.id, disabled: off, dead: false, isFree: String(model.ratio ?? "") === "0" });
            else if (!off) previous.disabled = false;
          }
        }
        return { models: [...merged.values()] };
      }
      case "model.refresh": {
        const value = await callOrMissing(() => post("/doubao/refresh", { part: "models", force: true }, 18e4), null);
        if (value === null) return { refreshed: [] };
        const accounts = Array.isArray(value?.accounts) ? value.accounts : [];
        if (accounts.length > 0 && accounts.every((row) => !(Array.isArray(row?.modelList) && row.modelList.length > 0))) {
          const broken = accounts.find((row) => row?.error != null) ?? accounts.find((row) => row?.modelsError != null);
          const reason = String(broken?.error?.message ?? broken?.modelsError?.message ?? "");
          throw new Error(reason === "" ? "豆包没有返回任何模型，账号可能都已失效" : reason);
        }
        return { refreshed: ["doubao"], value };
      }
      case "model.setDisabled":
        return post("/doubao/models/toggle", { ids: [modelId], disabled }, 3e4);
      case "model.setAllDisabled":
        return post("/doubao/models/toggle", { all: true, disabled }, 6e4);
      case "model.clearDead":
        return { ok: true };
      case "credits.status": {
        const data = await load();
        const todayStr = (/* @__PURE__ */ new Date()).toDateString();
        return {
          accounts: (data?.accounts ?? []).map((row) => {
            const last = row.lastCheckin ?? null;
            const today = last !== null && typeof last.at === "number" && new Date(last.at).toDateString() === todayStr;
            return {
              accountId: row.id,
              status: {
                todayCheckedIn: today && ["claimed", "already"].includes(String(last.status ?? "")),
                todayCredit: 0,
                lastCheckinAt: last?.at ?? 0,
                lastStatus: last?.status ?? ""
              }
            };
          })
        };
      }
      case "credits.balances": {
        let data = await load();
        const accounts = data?.accounts ?? [];
        const missing = accounts.filter((row) => row?.quota == null);
        if (missing.length === accounts.length) {
          data = await api("/doubao/status?refresh=1", { timeout: 9e4 }).catch(() => data);
        } else if (missing.length > 0) {
          for (const row of missing) await post("/doubao/refresh", { id: row.id, part: "quota" }, 6e4).catch(() => {
          });
          data = await load().catch(() => data);
        }
        return {
          accounts: (data?.accounts ?? []).map((row) => ({
            accountId: row.id,
            nickname: row.accountName || row.name || row.id,
            balance: row.quota ? {
              total: Number(row.quota.left ?? 0),
              packages: (row.quota?.windows ?? []).map((win) => ({ name: win.label ?? win.kind, remaining: win.left }))
            } : null,
            error: row.quota ? void 0 : String(row.quotaError ?? "余额接口没有返回数据")
          }))
        };
      }
      case "account.create":
        await post("/doubao/login", {}, 3e4);
        return { accountId: "doubao-login", loginUrl: "" };
      case "login.poll": {
        const state = await load(15e3);
        const status = String(state?.status ?? "");
        if (status === "done") return { done: true, success: true, login: String(state?.account?.accountName ?? state?.account?.name ?? "") };
        if (status === "error") return { done: true, success: false, error: String(state?.error ?? "登录失败") };
        if (status === "canceled") return { done: true, success: false, error: "已取消" };
        return { done: false };
      }
      case "account.test": {
        const result = await post("/doubao/degrade", { id: accountId, modelId: "0" }, 18e4);
        const ok = result?.ok === true;
        return {
          ok,
          ms: Number(result?.totalMs ?? 0),
          latencyMs: Number(result?.firstMs ?? 0),
          message: ok ? String(result?.text ?? "").slice(0, 80) : String(result?.message ?? "失败"),
          error: ok ? void 0 : String(result?.message ?? "失败")
        };
      }
      case "account.refresh":
        await post("/doubao/refresh", { id: accountId, part: "all" }, 12e4);
        return { ok: true };
      case "account.update":
        return post("/doubao/accounts/update", { id: accountId, enabled: body.patch?.enabled !== false }, 2e4);
      case "account.delete":
        return post("/doubao/accounts/remove", { id: accountId }, 2e4);
      case "degrade.test":
        return post("/doubao/degrade", { id: accountId, modelId }, 24e4);
      default:
        return { ok: true, unsupported: String(method) };
    }
  });
}
__name(createDoubaoRpc, "createDoubaoRpc");

// ui/channels/deveco-rpc.js
var DEVECO_TRANSPORT = { name: "deveco-rest" };
function createDevecoRpc() {
  let loginBaseline = 0;
  return wrapRpc(DEVECO_TRANSPORT, async (method, payload, timeoutMs) => {
    const { modelId, disabled } = parsePayload(payload);
    const readStatus = statusTimeout(timeoutMs);
    const load = /* @__PURE__ */ __name((timeout = readStatus) => api("/deveco/status", { timeout }), "load");
    switch (method) {
      case "account.list": {
        const data = await load();
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        return {
          accounts: rows.map((row) => ({
            id: row.id,
            nickname: row.nickname || "DevEco Code",
            enabled: row.enabled !== false,
            dead: row.dead === true,
            deadReason: typeof row.deadReason === "string" ? row.deadReason : "",
            expiresAt: 0,
            refreshable: true,
            online: data?.signedIn === true
          })),
          activeAccountId: typeof data?.activeAccountId === "string" ? data.activeAccountId : ""
        };
      }
      case "model.list": {
        const data = await load();
        if (data?.signedIn !== true) return { models: [], catalogFallback: false, lastFetchedAt: 0 };
        const rows = Array.isArray(data?.models) ? data.models : [];
        return {
          models: rows.map((row) => ({ id: row.id, name: row.name || row.id, disabled: row.disabled === true, dead: false, isFree: true })),
          catalogFallback: data?.catalogSource !== "remote",
          lastFetchedAt: Number(data?.catalogFetchedAt ?? 0)
        };
      }
      case "model.refresh": {
        const value = await callOrMissing(() => post("/deveco/refresh", {}, 6e4), null);
        if (value === null) return { refreshed: [] };
        if (value?.ok === false) throw new Error(String(value?.error ?? "刷新失败"));
        return { refreshed: ["deveco"], value };
      }
      case "model.setDisabled":
        return post("/deveco/models/toggle", { ids: [modelId], disabled }, 3e4);
      case "model.setAllDisabled": {
        const data = await load();
        const ids = (Array.isArray(data?.models) ? data.models : []).map((row) => row.id).filter(Boolean);
        return post("/deveco/models/toggle", { ids, disabled }, 6e4);
      }
      case "model.clearDead":
      case "account.update":
      case "account.use":
        return { ok: true };
      case "credits.status":
      case "credits.balances":
        return { accounts: [] };
      case "account.test": {
        try {
          const value = await post("/deveco/refresh", {}, 6e4);
          return value?.ok === true ? { ok: true, ms: 0, message: `目录已刷新（${Number(value.count ?? 0)} 个模型）` } : { ok: false, ms: 0, message: String(value?.error ?? "刷新失败") };
        } catch (error) {
          return { ok: false, ms: 0, message: String(error?.message ?? error).slice(0, 120) };
        }
      }
      case "account.refresh": {
        try {
          const value = await post("/deveco/refresh", {}, 6e4);
          return { ok: value?.ok === true, message: String(value?.error ?? "") };
        } catch (error) {
          return { ok: false, message: String(error?.message ?? error).slice(0, 120) };
        }
      }
      case "account.delete":
        return post("/deveco/logout", {}, 25e3);
      case "account.create": {
        const before = await load(15e3).catch(() => null);
        loginBaseline = Array.isArray(before?.accounts) ? before.accounts.length : 0;
        const reply = await post("/deveco/login", {}, 3e4);
        return { accountId: "deveco-login", loginUrl: validateLoginUrl(reply?.url) };
      }
      case "login.cancel":
        try {
          return await post("/deveco/login/cancel", {}, 15e3);
        } catch {
          return { pending: false, cancelled: false };
        }
      case "login.poll": {
        const data = await load(2e4);
        const state = data?.login ?? null;
        if (state?.pending === true) return { done: false };
        if (typeof state?.error === "string" && state.error !== "") return { done: true, success: false, error: state.error };
        if (data?.signedIn !== true) return { done: false };
        const rows = Array.isArray(data?.accounts) ? data.accounts : [];
        if (rows.length === 0 || loginBaseline > 0 && rows.length <= loginBaseline && state?.ok !== true) return { done: false };
        return { done: true, success: true, login: String(rows[rows.length - 1]?.nickname ?? "").trim() || "DevEco Code" };
      }
      default:
        return { ok: true, unsupported: String(method) };
    }
  });
}
__name(createDevecoRpc, "createDevecoRpc");

// ui/channels/capy-rpc.js
function parseCapyStatus(data) {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  const models = normalizeModels(data);
  return countStatus(accounts, models, {
    signedIn: data?.signedIn === true,
    needsRelogin: data?.needsRelogin === true,
    loginPending: data?.loginPending === true,
    proxy: data?.proxy ?? { mode: "none", qualified: false },
    error: typeof data?.error === "string" ? data.error : ""
  });
}
__name(parseCapyStatus, "parseCapyStatus");
function createCapyRpc() {
  return createStandardChannelRpc("/capy", {
    name: "capy-rest",
    defaultAccountId: "capy-default",
    defaultAccountName: "Capy",
    extraHandlers: {
      "login.cookie": /* @__PURE__ */ __name((payload) => post("/capy/login/cookie", { cookie: String(payload?.cookie ?? "") }, 3e4), "login.cookie"),
      "proxy.test": /* @__PURE__ */ __name(() => post("/capy/proxy/test", {}, 3e4), "proxy.test")
    }
  });
}
__name(createCapyRpc, "createCapyRpc");

// ui/channels/capy-outlet-panel.js
function CapyOutletPanel({ status, rpc, onChanged, t }) {
  const proxy = status?.proxy ?? { mode: "none", qualified: false };
  const [showCookie, setShowCookie] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const run = /* @__PURE__ */ __name(async (label, fn) => {
    setBusy(label);
    setNote("");
    try {
      const res = await fn();
      setNote(res?.test?.reason || res?.proxy?.reason || res?.reason || (res?.qualified === false ? t("chan.capy.outlet.unqualified") : t("chan.capy.outlet.ok")));
      onChanged?.();
    } catch (error) {
      setNote(String(error?.message ?? error));
    } finally {
      setBusy("");
    }
  }, "run");
  const qualified = proxy.qualified === true;
  const country = proxy.country || "";
  const sourceLabel = proxy.label || "";
  const statusHint = note || (!qualified && proxy.reason ? proxy.reason : "");
  return h(
    "div",
    { className: "ofm_chanfold" },
    h(
      "div",
      { className: "ofm_row", style: { justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 } },
      h(
        "div",
        { className: "ofm_row", style: { gap: 6, alignItems: "center", flexWrap: "wrap" } },
        h(
          Pill,
          { tone: qualified ? "ok" : "warn" },
          qualified ? `${t("chan.capy.outlet.ready")} · ${country || "US"}` : country ? `${t("chan.capy.outlet.needed")} · ${country}` : t("chan.capy.outlet.needed")
        ),
        sourceLabel ? h("span", { className: "ofm_note" }, sourceLabel) : null
      ),
      h(
        "div",
        { className: "ofm_row", style: { gap: 6 } },
        h("button", {
          type: "button",
          className: "ofm_btn ghost",
          disabled: busy !== "" || !rpc,
          onClick: /* @__PURE__ */ __name(() => void run("test", () => rpc("proxy.test")), "onClick")
        }, busy === "test" ? "…" : t("chan.capy.outlet.retest")),
        h("button", {
          type: "button",
          className: "ofm_btn ghost",
          onClick: /* @__PURE__ */ __name(() => setShowCookie((v) => !v), "onClick")
        }, showCookie ? t("chan.capy.outlet.collapse") : t("chan.capy.cookie.toggle"))
      )
    ),
    statusHint ? h("p", { className: "ofm_note", role: "status", style: { marginTop: 6 } }, statusHint) : null,
    showCookie ? h(
      "div",
      { className: "ofm_row", style: { gap: 6, marginTop: 8 } },
      h("input", {
        className: "ofm_input",
        type: "password",
        value: cookieInput,
        placeholder: t("chan.capy.cookie.placeholder"),
        onChange: /* @__PURE__ */ __name((e) => setCookieInput(e.target.value), "onChange")
      }),
      h("button", {
        type: "button",
        className: "ofm_btn ghost",
        disabled: busy !== "" || !rpc || cookieInput.trim() === "",
        onClick: /* @__PURE__ */ __name(() => void run("cookie", async () => {
          const res = await rpc("login.cookie", { cookie: cookieInput.trim() });
          setCookieInput("");
          return res;
        }), "onClick")
      }, busy === "cookie" ? "…" : t("chan.capy.cookie.submit"))
    ) : null
  );
}
__name(CapyOutletPanel, "CapyOutletPanel");

// ui/channels/deepseek-web-rpc.js
function parseDeepSeekWebStatus(data) {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  const models = normalizeModels(data);
  return countStatus(accounts, models, {
    signedIn: data?.signedIn === true,
    needsRelogin: data?.needsRelogin === true,
    loginPending: data?.loginPending === true,
    error: typeof data?.error === "string" ? data.error : ""
  });
}
__name(parseDeepSeekWebStatus, "parseDeepSeekWebStatus");
function createDeepSeekWebRpc() {
  return createStandardChannelRpc("/deepseek-web", {
    name: "deepseek-web-rest",
    defaultAccountId: "deepseek-web-default",
    defaultAccountName: "DeepSeek 网页账号",
    extraHandlers: {
      "login.token": /* @__PURE__ */ __name((payload) => post("/deepseek-web/login/token", payload ?? {}, 3e4), "login.token")
    }
  });
}
__name(createDeepSeekWebRpc, "createDeepSeekWebRpc");

// ui/channels/deepseek-web-token-panel.js
function DeepSeekWebTokenPanel({ rpc, onChanged, t }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [cookie, setCookie] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const submit = /* @__PURE__ */ __name(async () => {
    if (!rpc || !token.trim() && !cookie.trim()) return;
    setBusy(true);
    setNote("");
    try {
      await rpc("login.token", { token: token.trim(), cookie: cookie.trim() });
      setToken("");
      setCookie("");
      setNote(t("chan.deepseekweb.manual.ok"));
      onChanged?.();
    } catch (error) {
      setNote(String(error?.message ?? error));
    } finally {
      setBusy(false);
    }
  }, "submit");
  return h(
    "div",
    { className: "ofm_chanfold" },
    h(
      "div",
      { className: "ofm_row", style: { justifyContent: "space-between", alignItems: "center" } },
      h("span", { className: "ofm_note" }, t("chan.deepseekweb.manual.hint")),
      h("button", {
        type: "button",
        className: "ofm_btn ghost",
        onClick: /* @__PURE__ */ __name(() => setOpen((v) => !v), "onClick")
      }, open ? t("chan.capy.outlet.collapse") : t("chan.deepseekweb.manual.toggle"))
    ),
    open ? h(
      "div",
      { style: { display: "grid", gap: 6, marginTop: 8 } },
      h("input", {
        className: "ofm_input",
        type: "password",
        value: token,
        placeholder: t("chan.deepseekweb.manual.tokenPlaceholder"),
        onChange: /* @__PURE__ */ __name((e) => setToken(e.target.value), "onChange")
      }),
      h("input", {
        className: "ofm_input",
        type: "password",
        value: cookie,
        placeholder: t("chan.deepseekweb.manual.cookiePlaceholder"),
        onChange: /* @__PURE__ */ __name((e) => setCookie(e.target.value), "onChange")
      }),
      h(
        "div",
        { className: "ofm_row", style: { gap: 6 } },
        h("button", {
          type: "button",
          className: "ofm_btn ghost",
          disabled: busy || !rpc || !token.trim() && !cookie.trim(),
          onClick: /* @__PURE__ */ __name(() => void submit(), "onClick")
        }, busy ? "…" : t("chan.deepseekweb.manual.submit"))
      ),
      note ? h("p", { className: "ofm_note", role: "status" }, note) : null
    ) : null
  );
}
__name(DeepSeekWebTokenPanel, "DeepSeekWebTokenPanel");

// ui/channels/channel-card.js
function closeLoginPopup(popup) {
  try {
    if (popup && !popup.closed) popup.close();
  } catch {
  }
}
__name(closeLoginPopup, "closeLoginPopup");
function expiryText(entry, t) {
  if (!Number.isFinite(entry?.expiresAt) || entry.expiresAt <= 0) return t("chan.expires.never");
  return ago(entry.expiresAt, t.locale);
}
__name(expiryText, "expiryText");
function authExpiryBadge(entry, t) {
  if (entry?.needsRelogin === true || entry?.dead === true) {
    return h("span", { className: "ofm_tagpill authdanger", title: t("chan.auth.needsRelogin") }, t("chan.auth.needsRelogin"));
  }
  const days = entry?.authDaysLeft;
  if (!Number.isFinite(days)) return null;
  const at = typeof entry?.authExpiresAt === "string" ? Date.parse(entry.authExpiresAt) : Number.NaN;
  const date = Number.isFinite(at) ? new Date(at).toLocaleDateString(t.locale) : "—";
  if (days <= 0) return h("span", { className: "ofm_tagpill authdanger", title: t("chan.auth.hint") }, t("chan.auth.expired").replace("{date}", date));
  const text = t(days <= 7 ? "chan.auth.expiring" : "chan.auth.expiry").replace("{date}", date).replace("{days}", String(days));
  const cls = days <= 3 ? "ofm_tagpill authdanger" : days <= 7 ? "ofm_tagpill authwarn" : "ofm_tagpill";
  return h("span", { className: cls, title: t("chan.auth.hint") }, text);
}
__name(authExpiryBadge, "authExpiryBadge");
var DialogModal = /* @__PURE__ */ __name(({ label, body, foot }) => h(
  "div",
  { className: "ofm_scrim" },
  h(
    "div",
    { className: "ofm_modal", role: "dialog", "aria-modal": "true", "aria-label": label },
    h("div", { className: "ofm_modalhead" }, label),
    h("div", { className: "ofm_modalbody" }, body),
    h("div", { className: "ofm_modalfoot" }, foot)
  )
), "DialogModal");
var Chevron = /* @__PURE__ */ __name(() => h("svg", { viewBox: "0 0 12 12", "aria-hidden": "true" }, h("path", { d: "M3 1.5l6 4.5-6 4.5z" })), "Chevron");
var btn = /* @__PURE__ */ __name((cls, props, label) => h("button", { type: "button", className: cls, ...props }, label), "btn");
function ChannelCard(props) {
  const { channel, status, rpc, t, onError, onChanged, onRemove, autoLogin = false, onAutoSettled, extraSection = null } = props;
  const [open, setOpen] = useState("accounts");
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const [accounts, setAccounts] = useState(void 0);
  const [models, setModels] = useState(void 0);
  const [modelMeta, setModelMeta] = useState({});
  const [credits, setCredits] = useState(void 0);
  const [balances, setBalances] = useState(void 0);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef(null);
  const flashNotice = useCallback((text) => {
    setNotice(text);
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null;
      setNotice((current) => current === text ? "" : current);
    }, 4e3);
  }, []);
  useEffect(() => () => {
    if (noticeTimer.current !== null) {
      clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
  }, []);
  const [login, setLogin] = useState(null);
  const [apiKeyState, setApiKeyState] = useState(void 0);
  const [apiKeyText, setApiKeyText] = useState("");
  const [apiKeyNote, setApiKeyNote] = useState("");
  const [apiKeyBusy, setApiKeyBusy] = useState("");
  useEffect(() => {
    if (channel.id !== "meoo-web" || typeof rpc !== "function") return void 0;
    let alive = true;
    Promise.resolve().then(() => rpc("apikey.status", { provider: channel.id })).then((value) => {
      if (alive) setApiKeyState(value);
    }).catch(() => {
      if (alive) setApiKeyState({ has: false, prefix: "", length: 0, path: "", error: "" });
    });
    return () => {
      alive = false;
    };
  }, [channel.id, rpc]);
  const runApiKeyAction = useCallback(async (action, payload) => {
    if (apiKeyBusy !== "") return;
    setApiKeyBusy(action);
    setApiKeyNote("");
    try {
      const value = await rpc(action, { provider: channel.id, ...payload ?? {} }, action === "apikey.auto" ? 12e4 : 9e4);
      if (value?.ok === false || value?.needsText === true) {
        const reason = typeof value?.error === "string" && value.error !== "" ? value.error : value?.needsText === true ? t("chan.meooweb.apikey.empty") : "—";
        setApiKeyNote(t("chan.meooweb.apikey.failed").replace("{reason}", reason));
        return;
      }
      setApiKeyState(value);
      setApiKeyText("");
      if (action === "apikey.auto") setApiKeyNote(t("chan.meooweb.apikey.autoDone").replace("{prefix}", String(value?.prefix ?? "")));
      else if (action === "apikey.clear") setApiKeyNote(t("chan.meooweb.apikey.cleared"));
      else setApiKeyNote(t("chan.meooweb.apikey.saved").replace("{count}", String(Array.isArray(value?.models) ? value.models.length : 0)));
      onChanged();
    } catch (error) {
      setApiKeyNote(t("chan.meooweb.apikey.failed").replace("{reason}", String(error?.message ?? error).slice(0, 160)));
    } finally {
      setApiKeyBusy("");
    }
  }, [apiKeyBusy, rpc, channel.id, t, onChanged]);
  const [daily, setDaily] = useState(void 0);
  const [dailyBusy, setDailyBusy] = useState("");
  useEffect(() => {
    if (channel.id !== "meoo-web" || typeof rpc !== "function") return void 0;
    let alive = true;
    Promise.resolve().then(() => rpc("dailyLogin.state", { provider: channel.id })).then((value) => {
      if (alive) setDaily(value);
    }).catch(() => {
      if (alive) setDaily({ supported: false, auto: false, last: null });
    });
    return () => {
      alive = false;
    };
  }, [channel.id, rpc]);
  const runDailyLogin = useCallback(async () => {
    if (dailyBusy !== "") return;
    setDailyBusy("run");
    try {
      const value = await rpc("dailyLogin.run", { provider: channel.id }, 12e4);
      if (value?.unsupported === true) {
        setDaily({ supported: false, auto: false, last: null });
        return;
      }
      setDaily((current) => ({
        ...current ?? { supported: true, auto: false, amount: 2e3 },
        ...Number.isFinite(Number(value?.amount)) ? { amount: Number(value.amount) } : {},
        last: value?.last ?? current?.last ?? null,
        today: typeof value?.today === "string" ? value.today : current?.today
      }));
    } catch (error) {
      setDaily((current) => ({
        ...current ?? { supported: true, auto: false, amount: 2e3 },
        last: { day: "", result: "failed", at: "", error: String(error?.message ?? error).slice(0, 160) }
      }));
    } finally {
      setDailyBusy("");
    }
  }, [dailyBusy, rpc, channel.id]);
  const toggleDailyAuto = useCallback(async (enabled) => {
    if (dailyBusy !== "") return;
    setDailyBusy("auto");
    try {
      const value = await rpc("dailyLogin.auto", { provider: channel.id, enabled }, 3e4);
      if (value?.unsupported === true) setDaily((current) => ({ ...current ?? {}, autoWritable: false }));
      else if (value?.ok === false) onError(channel, new Error(String(value?.error ?? "自动领取开关没写进去")));
      else setDaily((current) => ({ ...current ?? {}, auto: value?.auto === true }));
    } catch (error) {
      onError(channel, error);
    } finally {
      setDailyBusy("");
    }
  }, [dailyBusy, rpc, channel.id, channel, onError]);
  const [degrade, setDegrade] = useState(null);
  const runDegrade = useCallback(async (model) => {
    const name2 = model.name ?? model.id;
    setDegrade({ modelId: model.id, name: name2, running: true });
    try {
      const value = await rpc("degrade.test", { provider: channel.id, modelId: model.id }, 24e4);
      setDegrade({ modelId: model.id, name: name2, running: false, value });
    } catch (error) {
      setDegrade({ modelId: model.id, name: name2, running: false, value: { ok: false, message: String(error?.message ?? error) } });
    }
  }, [rpc, channel.id]);
  const modelBatchPending = useRef(false);
  const [balanceError, setBalanceError] = useState("");
  const [balanceLoading, setBalanceLoading] = useState(false);
  const balancePending = useRef(null);
  const balanceGeneration = useRef(0);
  const creditGeneration = useRef(0);
  const claimPending = useRef(false);
  const creditCapability = CHANNEL_CREDITS[channel.id];
  const zcodeProvider = "bigmodel";
  const loginAttempt = useRef(null);
  const balanceLabel = creditCapability?.unit === "tokens" ? t("chan.credits.tokens") : creditCapability?.unit === "dollars" ? t("chan.credits.dollars") : creditCapability?.quota ? t("chan.credits.quota") : t("chan.credits.left");
  const accountsCount = status?.accounts?.total ?? 0;
  const enabledCount = status?.accounts?.enabled ?? 0;
  const modelsTotal = status?.models?.total ?? 0;
  const modelsOff = status?.models?.disabled ?? 0;
  const catalogue = Array.isArray(models) ? models : models === null ? null : void 0;
  const catalogueTotal = Array.isArray(catalogue) ? catalogue.length : void 0;
  const catalogueOn = Array.isArray(catalogue) ? catalogue.filter((row) => row?.disabled !== true).length : void 0;
  const modelsLabel = Array.isArray(catalogue) ? catalogueTotal === 0 ? "—" : `${catalogueOn}/${catalogueTotal}` : modelsTotal > 0 ? `${modelsTotal - modelsOff}/${modelsTotal}` : "…";
  const connected = enabledCount > 0;
  const closedByAccounts = accountsCount > 0 && enabledCount === 0;
  const chanState = connected ? "on" : closedByAccounts ? "off" : "idle";
  const stateText = connected ? t("chan.state.on") : closedByAccounts ? t("chan.state.closed") : t("chan.state.off");
  const loadAccounts = useCallback(async () => {
    try {
      const value = await rpc("account.list", { provider: channel.id });
      setAccounts(value?.accounts ?? []);
    } catch (error) {
      setAccounts([]);
      onError(channel, error);
    }
  }, [rpc, channel.id, onError]);
  const loadModels = useCallback(async () => {
    try {
      if (rpc) {
        const stamp = AUTO_MODEL_REFRESH.get(channel.id) ?? 0;
        if (Date.now() - stamp > AUTO_MODEL_REFRESH_MS) {
          AUTO_MODEL_REFRESH.set(channel.id, Date.now());
          try {
            await rpc("model.refresh", { provider: channel.id }, 6e4);
          } catch {
          }
        }
      }
      const value = await rpc("model.list", { provider: channel.id });
      setModels(value?.models ?? []);
      setModelMeta({ catalogFallback: value?.catalogFallback === true, lastFetchedAt: Number(value?.lastFetchedAt ?? 0) });
    } catch (error) {
      setModels(null);
      onError(channel, error);
    }
  }, [rpc, channel.id, onError]);
  const reloadQwenModels = useCallback(async () => {
    if (busy !== "" || !rpc) return;
    setBusy("refreshModels");
    setNotice("");
    try {
      const value = await post("/qwenwork/reload", {}, 18e4);
      await loadModels();
      const reason = typeof value?.refreshError === "string" ? value.refreshError : typeof value?.error === "string" ? value.error : "";
      flashNotice(reason === "" ? t("chan.models.refreshed") : `重新获取模型失败：${reason}`);
    } catch (error) {
      onError(channel, error);
    } finally {
      setBusy("");
    }
  }, [busy, rpc, loadModels, channel, t, flashNotice, onError]);
  const loadCredits = useCallback(async () => {
    if (!CHANNEL_CREDITS[channel.id]?.status) return;
    const generation = ++creditGeneration.current;
    try {
      const value = await rpc("credits.status", { provider: channel.id });
      if (generation !== creditGeneration.current) return;
      const rows = Array.isArray(value?.accounts) ? value.accounts : null;
      if (rows === null) return;
      setCredits((previous) => {
        const known = new Map((previous ?? []).map((row) => [row.accountId, row.status]));
        return rows.map((row) => {
          const prior = known.get(row.accountId);
          return row.status == null && prior != null ? { ...row, status: prior } : row;
        });
      });
    } catch {
    }
  }, [rpc, channel.id]);
  const loadBalances = useCallback((afterWrite = false) => {
    if (!CHANNEL_CREDITS[channel.id] || !rpc) return Promise.resolve();
    const pending = balancePending.current;
    if (!afterWrite && pending?.provider === channel.id && pending.rpc === rpc) return pending.promise;
    const generation = ++balanceGeneration.current;
    const request = { provider: channel.id, rpc };
    balancePending.current = request;
    setBalanceLoading(true);
    setBalanceError("");
    request.promise = (async () => {
      try {
        const value = await rpc("credits.balances", { provider: channel.id, ...afterWrite ? { force: true } : {} }, 9e4);
        if (generation === balanceGeneration.current) setBalances(value?.accounts ?? []);
      } catch (error) {
        if (generation === balanceGeneration.current) {
          setBalances([]);
          setBalanceError(String(error?.message ?? error));
        }
      } finally {
        if (generation === balanceGeneration.current) setBalanceLoading(false);
        if (balancePending.current === request) balancePending.current = null;
      }
    })();
    return request.promise;
  }, [rpc, channel.id]);
  useEffect(() => {
    setBalances(void 0);
    setBalanceError("");
    void loadBalances();
    return () => {
      balanceGeneration.current++;
      balancePending.current = null;
    };
  }, [loadBalances]);
  useEffect(() => {
    if (!CHANNEL_CREDITS[channel.id]) return void 0;
    const timer = setInterval(() => {
      void loadBalances();
    }, 9e4);
    return () => clearInterval(timer);
  }, [channel.id, loadBalances]);
  const balanceOf = /* @__PURE__ */ __name((accountId) => {
    const row = (balances ?? []).find((entry) => entry.accountId === accountId);
    return row?.balance ?? null;
  }, "balanceOf");
  const balancesTotal = (balances ?? []).reduce((sum, row) => sum + (Number.isFinite(row.balance?.total) ? row.balance.total : 0), 0);
  const balancesKnown = (balances ?? []).some((row) => Number.isFinite(row.balance?.total));
  const balanceFailures = (balances ?? []).filter((row) => row.error || !Number.isFinite(row.balance?.total)).length;
  useEffect(() => {
    const onEvent = /* @__PURE__ */ __name(() => {
      if (open === "accounts") {
        void loadAccounts();
        void loadCredits();
      }
      if (open === "models") void loadModels();
      void loadBalances();
    }, "onEvent");
    window.addEventListener("ofm:channels", onEvent);
    return () => window.removeEventListener("ofm:channels", onEvent);
  }, [open, loadAccounts, loadModels, loadCredits, loadBalances]);
  useEffect(() => {
    const timer = setTimeout(() => {
      void loadModels();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadModels]);
  useEffect(() => {
    if (open !== "accounts" || accounts !== void 0) return;
    void loadAccounts();
    void loadCredits();
  }, [open, accounts, loadAccounts, loadCredits]);
  const autoClosed = useRef(false);
  useEffect(() => {
    if (autoClosed.current) return;
    if (!status?.accounts || typeof status.accounts.total !== "number") return;
    if (!Array.isArray(catalogue) || accountsCount !== 0) return;
    if (!catalogue.some((row) => row?.disabled !== true)) {
      autoClosed.current = true;
      return;
    }
    autoClosed.current = true;
    void (async () => {
      try {
        await rpc("model.setAllDisabled", { provider: channel.id, disabled: true });
        await loadModels();
        onChanged();
      } catch (error) {
        onError(channel, error);
      }
    })();
  }, [status, catalogue, accountsCount, rpc, channel.id, loadModels, onChanged, onError]);
  const toggle = /* @__PURE__ */ __name(async (fold) => {
    if (open === fold) {
      setOpen(null);
      return;
    }
    setOpen(fold);
    if (fold === "accounts") {
      setAccounts(void 0);
      await loadAccounts();
      void loadCredits();
      void loadBalances();
    }
    if (fold === "models") {
      setModels(void 0);
      await loadModels();
    }
  }, "toggle");
  useEffect(() => {
    if (loginAttempt.current?.cancelled) {
      loginAttempt.current = null;
      setBusy((value) => value === "add" ? "" : value);
    }
    return () => {
      const attempt = loginAttempt.current;
      if (attempt) {
        attempt.cancelled = true;
        closeLoginPopup(attempt.popup);
      }
    };
  }, [channel.id]);
  useEffect(() => {
    const attempt = loginAttempt.current;
    if (!attempt || sameChannelTransport(attempt.transport, channelTransport(rpc))) return;
    attempt.cancelled = true;
    closeLoginPopup(attempt.popup);
    loginAttempt.current = null;
    setBusy((value) => value === "add" ? "" : value);
  }, [rpc]);
  const startLogin = /* @__PURE__ */ __name(async () => {
    if (channel.login === "window") {
      if (busy !== "") return;
      setBusy("add");
      setNotice(t("chan.login.window"));
      setOpen("accounts");
      try {
        const value = await rpc("login.window", {}, 36e4);
        if (value?.ok === true) {
          setNotice(t("chan.login.windowDone").replace("{name}", channel.name));
          onChanged();
          await loadAccounts();
          void loadModels();
          void loadCredits();
          void loadBalances(true);
        } else {
          setNotice(t("chan.login.failed").replace("{reason}", String(value?.error ?? "登录窗没完成")));
        }
      } catch (error) {
        setNotice(t("chan.login.failed").replace("{reason}", String(error?.message ?? error)));
      } finally {
        setBusy("");
      }
      return;
    }
    if (loginAttempt.current && !loginAttempt.current.cancelled) return;
    const attempt = { popup: null, cancelled: false, transport: channelTransport(rpc) };
    const current = /* @__PURE__ */ __name(() => !attempt.cancelled && sameChannelTransport(attempt.transport, channelTransport(rpc)), "current");
    loginAttempt.current = attempt;
    setBusy("add");
    setNotice("");
    try {
      attempt.popup = window.open("about:blank", "_blank");
      if (attempt.popup) attempt.popup.opener = null;
    } catch {
      closeLoginPopup(attempt.popup);
      attempt.popup = null;
    }
    try {
      const value = await rpc("account.create", {
        provider: channel.id,
        ...channel.id === "zcode" ? { zcodeProvider } : {}
      }, 9e4);
      if (!current()) {
        attempt.cancelled = true;
        closeLoginPopup(attempt.popup);
        return;
      }
      const accountId = value?.accountId;
      const url = value?.loginUrl;
      if (typeof accountId !== "string" || accountId === "") throw new Error("bad-answer");
      if (typeof url === "string" && url !== "") {
        const target = new URL(url);
        if (url.length > 2048 || !["http:", "https:"].includes(target.protocol) || target.username || target.password) throw new Error("bad-login-url");
        let opened = false;
        try {
          if (attempt.popup && !attempt.popup.closed) {
            attempt.popup.location.replace(url);
            opened = true;
            attempt.popup = null;
          }
        } catch {
        }
        closeLoginPopup(attempt.popup);
        attempt.popup = null;
        if (!opened) {
          try {
            opened = (await post("/open-external", { url }, 15e3))?.opened === true;
          } catch {
          }
        }
        if (!current()) {
          attempt.cancelled = true;
          return;
        }
        if (!opened) {
          try {
            window.open(url, "_blank", "noopener");
          } catch {
          }
        }
      } else {
        closeLoginPopup(attempt.popup);
        attempt.popup = null;
      }
      setLogin({ accountId, url: typeof url === "string" ? url : "", startedAt: Date.now() });
      setOpen("accounts");
    } catch (error) {
      closeLoginPopup(attempt.popup);
      if (current()) onError(channel, error);
    } finally {
      if (loginAttempt.current === attempt && !attempt.cancelled) {
        loginAttempt.current = null;
        setBusy("");
      }
    }
  }, "startLogin");
  const autoRan = useRef(false);
  const autoRunning = useRef(false);
  const autoSettled = useRef(false);
  const [autoTick, setAutoTick] = useState(0);
  useEffect(() => {
    if (autoLogin !== true || autoRan.current) return;
    autoRan.current = true;
    autoRunning.current = true;
    Promise.resolve().then(() => startLogin()).catch(() => {
    }).finally(() => {
      autoRunning.current = false;
      setAutoTick((v) => v + 1);
    });
  }, [autoLogin]);
  useEffect(() => {
    if (autoRan.current !== true || autoSettled.current || typeof onAutoSettled !== "function") return;
    if (login !== null || autoRunning.current || busy === "add") return;
    if ((status?.accounts?.enabled ?? 0) > 0) {
      autoSettled.current = true;
      onAutoSettled();
      return;
    }
    const timer = setTimeout(() => {
      if (!autoSettled.current) {
        autoSettled.current = true;
        onAutoSettled();
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [login, busy, status, autoTick, onAutoSettled]);
  useEffect(() => {
    if (login === null) return void 0;
    let alive = true;
    const timer = setInterval(async () => {
      if (Date.now() - login.startedAt > 10 * 6e4) {
        if (alive) {
          setLogin(null);
          setNotice(t("chan.login.expired"));
        }
        return;
      }
      try {
        const value = await rpc("login.poll", { accountId: login.accountId, provider: channel.id });
        if (!alive) return;
        if (value?.done === true) {
          setLogin(null);
          if (value.success === false) {
            setNotice(t("chan.login.failed").replace("{reason}", value.error ?? "未知原因"));
          } else {
            setNotice(t("chan.login.done").replace("{login}", value.login ?? ""));
            onChanged();
            void loadAccounts();
            void loadCredits();
            void loadBalances(true);
          }
        } else if (typeof value?.error === "string" && value.error !== "") {
          setLogin(null);
          setNotice(t("chan.login.failed").replace("{reason}", value.error));
        }
      } catch {
      }
    }, 3e3);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [login, rpc, channel.id, t, onChanged, loadAccounts, loadCredits, loadBalances]);
  const accountAction = /* @__PURE__ */ __name(async (key, fn) => {
    setBusy(key);
    setNotice("");
    try {
      await fn();
    } catch (error) {
      onError(channel, error);
    } finally {
      setBusy("");
    }
  }, "accountAction");
  const setAllModels = /* @__PURE__ */ __name(async (disabled2) => {
    if (busy !== "" || modelBatchPending.current || !rpc || !models?.length) return;
    modelBatchPending.current = true;
    try {
      await accountAction(disabled2 ? "models:hide" : "models:show", async () => {
        await rpc("model.setAllDisabled", { provider: channel.id, disabled: disabled2 });
        await loadModels();
        onChanged();
      });
    } finally {
      modelBatchPending.current = false;
    }
  }, "setAllModels");
  const removeAccount = /* @__PURE__ */ __name(async (accountId) => {
    const entry = (accounts ?? []).find((row) => row.id === accountId);
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(t("chan.confirm.delete").replace("{name}", entry?.nickname ?? accountId))) return;
    await accountAction("del:" + accountId, async () => {
      await rpc("account.delete", { accountId });
      onChanged();
      await loadAccounts();
      void loadBalances(true);
    });
  }, "removeAccount");
  const claim = /* @__PURE__ */ __name(async () => {
    if (!creditCapability?.claim || busy !== "" || claimPending.current) return;
    claimPending.current = true;
    setBusy("claim");
    setNotice("");
    try {
      const value = await rpc("credits.claimAll", { provider: channel.id }, 18e4);
      const summary = value?.summary ?? value;
      const claimed = Number(summary?.claimed ?? 0), credit = Number(summary?.totalCredit ?? 0);
      const results = value?.results ?? [];
      const failed = results.filter((row) => row.outcome?.kind === "failed");
      const ineligible = results.filter((row) => row.outcome?.kind === "ineligible");
      const already = results.filter((row) => row.outcome?.kind === "already-claimed");
      const alreadyCredit = already.reduce((sum, row) => {
        const amount = Number(row.outcome?.credit);
        return sum + (Number.isFinite(amount) && amount > 0 ? amount : 0);
      }, 0);
      const parts = [];
      if (claimed > 0) parts.push(t("chan.claim.result").replace("{count}", String(claimed)).replace("{credit}", String(credit)));
      if (already.length > 0) parts.push(alreadyCredit > 0 ? t("chan.claim.alreadyCredit").replace("{count}", String(already.length)).replace("{credit}", String(alreadyCredit)) : t("chan.claim.already").replace("{count}", String(already.length)));
      if (failed.length > 0) parts.push(t("chan.claim.failed").replace("{reason}", failed.map((row) => row.outcome.message).join("；")));
      if (ineligible.length > 0) parts.push(t("chan.claim.ineligible").replace("{count}", String(ineligible.length)).replace("{reason}", ineligible[0]?.outcome?.message ?? ""));
      setNotice(parts.length > 0 ? parts.join("；") : t("chan.claim.none"));
      void loadCredits();
      void loadBalances(true);
    } catch (error) {
      onError(channel, error);
    } finally {
      claimPending.current = false;
      setBusy("");
    }
  }, "claim");
  const creditFor = /* @__PURE__ */ __name((accountId) => (credits ?? []).find((row) => row.accountId === accountId)?.status ?? null, "creditFor");
  const disabled = busy !== "" || !rpc;
  const desktopImportBtn = /* @__PURE__ */ __name((busyKey, rpcMethod, i18nPrefix) => btn("ofm_btn", {
    disabled,
    "aria-busy": busy === busyKey ? "true" : void 0,
    title: t(`${i18nPrefix}.import`),
    onClick: /* @__PURE__ */ __name(() => accountAction(busyKey, async () => {
      const value = await rpc(rpcMethod, {}, 3e4);
      const added = Number(value?.added ?? 0), updated = Number(value?.updated ?? 0);
      setNotice(added + updated > 0 ? t(`${i18nPrefix}.done`).replace("{added}", String(added)).replace("{updated}", String(updated)) : t(`${i18nPrefix}.none`));
      if (added + updated > 0) {
        onChanged();
        await loadAccounts();
        await loadModels();
        void loadBalances(true);
      }
    }), "onClick")
  }, busy === busyKey ? "…" : t(`${i18nPrefix}.import`)), "desktopImportBtn");
  const foldToggle = /* @__PURE__ */ __name((fold, count) => btn("ofm_foldtoggle", {
    "data-open": open === fold ? "true" : "false",
    onClick: /* @__PURE__ */ __name(() => void toggle(fold), "onClick")
  }, h(Fragment, null, h(Chevron), t(`chan.fold.${fold}`), count === void 0 ? null : ` (${count})`)), "foldToggle");
  const card = h(
    "article",
    {
      className: `ofm_chan ofm_glass${chanState === "off" ? " off" : ""}`,
      "data-state": chanState,
      style: { "--chan-accent": channel.accent }
    },
    h(
      "div",
      { className: "ofm_chanhead" },
      h("span", { className: "ofm_chanid" }, h("b", null, channel.name), h("span", null, channel.org)),
      h("span", { className: "ofm_chanstate" }, h("span", { className: `ofm_dot ${connected ? "ok" : closedByAccounts ? "err" : ""}` }), stateText),
      typeof onRemove === "function" ? btn("ofm_chanclose", { title: t("chan.hide"), "aria-label": t("chan.hide"), onClick: /* @__PURE__ */ __name(() => onRemove(channel), "onClick") }, "×") : null
    ),
    h(
      "div",
      { className: "ofm_chanmeta" },
      h("span", null, `${t("chan.meta.accounts")} `, h("b", null, `${enabledCount}/${accountsCount}`)),
      h("span", null, `${t("chan.meta.models")} `, h("b", null, modelsLabel)),
      creditCapability ? h(
        "span",
        { className: "ofm_credittotal" },
        `${balanceLabel} `,
        h("b", null, balanceLoading ? "…" : balancesKnown ? creditCapability.quota ? t("chan.credits.loaded").replace("{count}", String((balances ?? []).filter((row) => Number.isFinite(row.balance?.total)).length)) : kilo(balancesTotal) : balances === void 0 ? "…" : "—")
      ) : null
    ),
    h(
      "div",
      { className: "ofm_chanacts" },
      channel.id === "trae" ? desktopImportBtn("traeDesktopImport", "trae.desktop.import", "chan.trae.desktop") : null,
      channel.id === "workbuddy" ? desktopImportBtn("wbDesktopImport", "workbuddy.desktop.import", "chan.wb.desktop") : null,
      btn("ofm_btn", { disabled, "aria-busy": busy === "add" ? "true" : void 0, onClick: startLogin }, busy === "add" ? "…" : t("chan.act.add")),
      accountsCount > 0 ? btn("ofm_btn ghost", {
        disabled,
        "aria-busy": busy === "refreshAll" ? "true" : void 0,
        onClick: /* @__PURE__ */ __name(() => accountAction("refreshAll", async () => {
          for (const row of accounts ?? await rpc("account.list", { provider: channel.id }).then((v) => v?.accounts ?? [])) {
            try {
              await rpc("account.refresh", { accountId: row.id }, 9e4);
            } catch (error) {
              onError(channel, error);
            }
          }
          onChanged();
          await loadAccounts();
          void loadBalances(true);
        }), "onClick")
      }, busy === "refreshAll" ? "…" : t("chan.act.refresh")) : null,
      creditCapability ? btn("ofm_btn ghost", {
        disabled: balanceLoading || disabled,
        "aria-busy": balanceLoading ? "true" : void 0,
        onClick: /* @__PURE__ */ __name(() => void loadBalances(true), "onClick")
      }, balanceLoading ? t("chan.credits.loading") : t("chan.credits.refresh")) : null,
      btn("ofm_btn ghost", {
        disabled,
        "aria-busy": busy === "refreshModels" ? "true" : void 0,
        onClick: /* @__PURE__ */ __name(async () => {
          setBusy("refreshModels");
          setNotice("");
          try {
            await rpc("model.refresh", { provider: channel.id }, 6e4);
            await loadModels();
            flashNotice(t("chan.models.refreshed"));
          } catch (error) {
            onError(channel, error);
          } finally {
            setBusy("");
          }
        }, "onClick")
      }, busy === "refreshModels" ? "…" : t("chan.models.refresh")),
      creditCapability?.claim ? btn("ofm_btn ghost", {
        disabled,
        "aria-busy": busy === "claim" ? "true" : void 0,
        onClick: claim
      }, busy === "claim" ? "…" : t("chan.act.claim")) : null,
      foldToggle("accounts", accounts?.length),
      foldToggle("models", models?.length)
    ),
    channel.id === "meoo-web" ? h(
      "div",
      { className: "ofm_apikey" },
      btn("ofm_apikeyhead ofm_foldtoggle", {
        "data-open": apiKeyOpen ? "true" : "false",
        "aria-expanded": apiKeyOpen ? "true" : "false",
        onClick: /* @__PURE__ */ __name(() => setApiKeyOpen((value) => value !== true), "onClick")
      }, h(
        Fragment,
        null,
        h(Chevron),
        h("b", null, t("chan.meooweb.apikey.title")),
        h("span", { className: `ofm_dot ${apiKeyState?.has === true ? "ok" : ""}` }),
        h("span", null, apiKeyState === void 0 ? "…" : apiKeyState?.has === true ? t("chan.meooweb.apikey.on").replace("{prefix}", String(apiKeyState?.prefix ?? "")) : t("chan.meooweb.apikey.off"))
      )),
      apiKeyOpen ? h(
        "div",
        { className: "ofm_apikeybox" },
        h("p", { className: "ofm_note ofm_apikeyhint" }, t("chan.meooweb.apikey.hint")),
        h(
          "div",
          { className: "ofm_apikeyrow" },
          h("input", {
            type: "password",
            className: "ofm_input",
            value: apiKeyText,
            placeholder: t("chan.meooweb.apikey.placeholder"),
            spellCheck: false,
            autoComplete: "off",
            "aria-label": t("chan.meooweb.apikey.placeholder"),
            onChange: /* @__PURE__ */ __name((event) => setApiKeyText(String(event.target.value ?? "")), "onChange")
          }),
          btn("ofm_btn", {
            disabled: apiKeyBusy !== "" || apiKeyText.trim() === "",
            "aria-busy": apiKeyBusy === "apikey.set" ? "true" : void 0,
            onClick: /* @__PURE__ */ __name(() => {
              void runApiKeyAction("apikey.set", { apiKey: apiKeyText.trim() });
            }, "onClick")
          }, apiKeyBusy === "apikey.set" ? "…" : t("chan.meooweb.apikey.save")),
          btn("ofm_btn ghost", {
            disabled: apiKeyBusy !== "" || !rpc,
            "aria-busy": apiKeyBusy === "apikey.auto" ? "true" : void 0,
            title: t("chan.meooweb.apikey.autoHint"),
            onClick: /* @__PURE__ */ __name(() => {
              void runApiKeyAction("apikey.auto");
            }, "onClick")
          }, apiKeyBusy === "apikey.auto" ? "…" : t("chan.meooweb.apikey.auto")),
          apiKeyState?.has === true ? btn("ofm_btn ghost", {
            disabled: apiKeyBusy !== "" || !rpc,
            onClick: /* @__PURE__ */ __name(() => {
              void runApiKeyAction("apikey.clear");
            }, "onClick")
          }, t("chan.meooweb.apikey.clear")) : null
        ),
        apiKeyNote !== "" ? h("p", { className: "ofm_note", role: "status" }, apiKeyNote) : null,
        typeof apiKeyState?.path === "string" && apiKeyState.path !== "" ? h("p", { className: "ofm_note ofm_mono" }, t("chan.meooweb.apikey.where").replace("{path}", apiKeyState.path)) : null
      ) : null
    ) : null,
    channel.id === "meoo-web" ? h(DailyLoginRow, {
      t,
      state: daily,
      busy: dailyBusy !== "",
      running: dailyBusy === "run",
      onRun: /* @__PURE__ */ __name(() => {
        void runDailyLogin();
      }, "onRun"),
      onAuto: /* @__PURE__ */ __name((enabled) => {
        void toggleDailyAuto(enabled);
      }, "onAuto")
    }) : null,
    typeof channel.noteKey === "string" ? h("p", { className: "ofm_note ofm_channote" }, t(channel.noteKey)) : null,
    extraSection,
    notice !== "" ? h("p", { className: "ofm_note" }, notice) : null,
    balanceError !== "" ? h("p", { className: "ofm_balanceerror", role: "alert" }, t("chan.credits.failed").replace("{reason}", balanceError)) : balanceFailures > 0 ? h("p", { className: "ofm_balanceerror", role: "status" }, t("chan.credits.partial").replace("{count}", String(balanceFailures))) : null,
    open === "accounts" ? h(
      "div",
      { className: "ofm_chanfold" },
      accounts === void 0 ? h("div", { className: "ofm_skel", style: { minHeight: 44 } }) : accounts.length === 0 ? h("p", { className: "ofm_note" }, t("chan.noAccount")) : h("div", { className: "ofm_acctlist" }, accounts.map((row) => {
        const credit = creditFor(row.id);
        const pending = row.refreshable !== true && !Number.isFinite(row.expiresAt);
        const multi = row.active !== void 0;
        const balance = balanceOf(row.id);
        const result = creditCapability ? (balances ?? []).find((entry) => entry.accountId === row.id) : null;
        const balanceNode = !creditCapability ? null : balanceLoading ? h("span", { className: "ofm_note" }, t("chan.credits.loading")) : balance === null || !Number.isFinite(balance.total) ? h("span", { className: "ofm_balanceerror" }, balanceError ? t("chan.credits.failed").replace("{reason}", balanceError) : result?.error || t("chan.credits.unavailable")) : h(
          "span",
          { className: "ofm_creditbadge strong", title: balanceLabel },
          `${balanceLabel} ${creditCapability.quota ? (balance.packages ?? []).map((pkg) => `${pkg.name} ${pkg.remaining}%`).join(" · ") || "—" : kilo(balance.total)}`
        );
        return h(
          "div",
          { className: "ofm_acct" + (pending ? " pending" : "") + (multi && row.active ? " current" : ""), key: row.id },
          h("span", { className: "ofm_acctname", title: row.nickname ?? row.id }, row.nickname ?? row.id),
          multi && row.active === true ? h("span", { className: "ofm_creditbadge current" }, t("chan.act.inuse")) : null,
          multi && row.active !== true && row.enabled !== false ? btn("ofm_minibtn", {
            disabled,
            onClick: /* @__PURE__ */ __name(() => accountAction("use:" + row.id, async () => {
              await rpc("account.use", { accountId: row.id });
              onChanged();
              await loadAccounts();
              void loadBalances(true);
            }), "onClick")
          }, t("chan.act.use")) : null,
          h("span", { className: "ofm_acctmeta" }, row.enabled === false ? t("chan.disabled") : t("chan.enabled"), " · ", expiryText(row, t)),
          authExpiryBadge(row, t),
          row.dead === true ? h("span", { className: "ofm_tagpill dead", title: typeof row.deadReason === "string" ? row.deadReason : "" }, t("chan.acct.dead")) : null,
          credit?.todayCheckedIn === true ? h(
            "span",
            { className: "ofm_creditbadge" },
            Number.isFinite(credit.todayCredit) && credit.todayCredit > 0 ? t("chan.credit.today").replace("{credit}", String(credit.todayCredit)) : t("chan.credit.todayPlain")
          ) : null,
          credit?.ineligible === true ? h("span", { className: "ofm_tagpill", title: typeof credit.message === "string" ? credit.message : "" }, t("chan.credit.ineligible")) : null,
          balanceNode,
          h(
            "span",
            { className: "ofm_acctacts" },
            row.dead === true ? btn("ofm_minibtn", {
              disabled,
              onClick: /* @__PURE__ */ __name(() => accountAction("relogin:" + row.id, async () => {
                setNotice(t("chan.login.window"));
                const value = await rpc("login.window", { accountId: row.id, clear: true }, 36e4);
                if (value?.ok !== true) throw new Error(String(value?.error ?? "登录窗没完成"));
                onChanged();
                await loadAccounts();
                void loadModels();
                void loadCredits();
              }), "onClick")
            }, t("chan.acct.relogin")) : null,
            btn("ofm_minibtn", {
              disabled,
              onClick: /* @__PURE__ */ __name(() => accountAction("test:" + row.id, async () => {
                const value = await rpc("account.test", { accountId: row.id }, 9e4);
                setNotice(value?.ok === false ? t("chan.test.failed").replace("{reason}", value?.message ?? value?.error ?? "") : t("chan.test.ok").replace("{ms}", String(value?.ms ?? value?.latencyMs ?? "—")));
              }), "onClick")
            }, t("chan.act.test")),
            btn("ofm_minibtn", {
              disabled,
              onClick: /* @__PURE__ */ __name(() => accountAction("refresh:" + row.id, async () => {
                await rpc("account.refresh", { accountId: row.id }, 9e4);
                onChanged();
                await loadAccounts();
                void loadBalances(true);
              }), "onClick")
            }, t("chan.act.refresh")),
            btn("ofm_minibtn", {
              disabled,
              onClick: /* @__PURE__ */ __name(() => accountAction("toggle:" + row.id, async () => {
                await rpc("account.update", { accountId: row.id, patch: { enabled: row.enabled === false } });
                onChanged();
                await loadAccounts();
              }), "onClick")
            }, row.enabled === false ? t("chan.act.enable") : t("chan.act.disable")),
            btn("ofm_minibtn danger", { disabled, onClick: /* @__PURE__ */ __name(() => void removeAccount(row.id), "onClick") }, t("chan.act.delete"))
          )
        );
      }))
    ) : null,
    open === "models" ? h(
      "div",
      { className: "ofm_chanfold" },
      channel.id === "qwenwork" ? h(
        "div",
        { className: "ofm_row", style: { marginBottom: "6px" } },
        h("span", {
          className: "ofm_badge " + (modelMeta.catalogFallback !== false ? "region-blocked" : "available"),
          role: "status",
          title: modelMeta.catalogFallback !== false ? "目录仍是内置静态表，尚未成功从上游拉取" : "目录来自上游实时清单"
        }, modelMeta.catalogFallback !== false ? "内置列表(离线)" : `实时 · 上次拉取 ${formatQwenFetchedAt(modelMeta.lastFetchedAt)}`),
        h("span", { style: { flex: 1 } }),
        btn(
          "ofm_btn ghost",
          { disabled, "aria-busy": busy === "refreshModels" ? "true" : void 0, onClick: /* @__PURE__ */ __name(() => {
            void reloadQwenModels();
          }, "onClick") },
          busy === "refreshModels" ? "…" : "重新获取模型"
        )
      ) : null,
      models === void 0 ? h("div", { className: "ofm_skel", style: { minHeight: 44 } }) : models.length === 0 ? h("p", { className: "ofm_note" }, "—") : h(
        Fragment,
        null,
        h(
          "div",
          { className: "ofm_row" },
          h("span", { className: "ofm_note" }, t("chan.model.enabledCount").replace("{enabled}", String(models.filter((model) => model.disabled !== true).length)).replace("{total}", String(models.length))),
          btn("ofm_btn ghost", { disabled, title: t("chan.model.allScope"), "aria-busy": busy === "models:show" ? "true" : void 0, onClick: /* @__PURE__ */ __name(() => void setAllModels(false), "onClick") }, t("chan.model.enableAll")),
          btn("ofm_btn ghost", { disabled, title: t("chan.model.allScope"), "aria-busy": busy === "models:hide" ? "true" : void 0, onClick: /* @__PURE__ */ __name(() => void setAllModels(true), "onClick") }, t("chan.model.disableAll"))
        ),
        h("div", { className: "ofm_modellist" }, models.map((model) => h(
          "div",
          {
            className: "ofm_modelrow" + (model.disabled === true ? " off" : ""),
            key: model.id
          },
          h("span", { className: "ofm_id", title: model.id }, model.name ?? model.id),
          model.isFree === true ? h("span", { className: "ofm_tagpill free" }, t("chan.model.free")) : null,
          model.route === "cookie" ? h("span", { className: "ofm_tagpill" }, t("chan.meooweb.route.web")) : model.route === "agent" ? h("span", { className: "ofm_tagpill" }, t("chan.meooweb.route.api")) : null,
          model.dead === true ? h("span", { className: "ofm_tagpill dead" }, t("chan.model.dead")) : null,
          typeof model.forbiddenReason === "string" && model.forbiddenReason !== "" ? h("span", { className: "ofm_tagpill dead", title: model.forbiddenReason }, t("chan.model.forbidden")) : null,
          model.quotaBlocked === true ? h("span", { className: "ofm_tagpill dead", title: t("chan.model.quotaBlockedHint") }, t("chan.model.quotaBlocked")) : null,
          model.disabled === true ? h("span", { className: "ofm_tagpill" }, t("chan.model.hidden")) : null,
          btn("ofm_minibtn", { disabled: !rpc, title: t("chan.model.degrade"), onClick: /* @__PURE__ */ __name(() => {
            void runDegrade(model);
          }, "onClick") }, t("chan.model.degrade")),
          btn("ofm_minibtn", {
            disabled,
            onClick: /* @__PURE__ */ __name(() => accountAction("model:" + model.id, async () => {
              if (model.dead === true) await rpc("model.clearDead", { provider: channel.id, modelId: model.id });
              else await rpc("model.setDisabled", { provider: channel.id, modelId: model.id, disabled: model.disabled !== true });
              await loadModels();
              onChanged();
            }), "onClick")
          }, model.dead === true ? t("chan.model.restore") : model.disabled === true ? t("chan.model.on") : t("chan.model.off"))
        )))
      )
    ) : null
  );
  const modal = login === null ? null : h(DialogModal, {
    label: t("chan.login.title").replace("{name}", channel.name),
    body: h(
      "div",
      { className: "ofm_loginbody" },
      h("div", { className: "ofm_loginstep" }, h("b", null, "1"), h("span", null, t("chan.login.step1"))),
      h("div", { className: "ofm_loginstep" }, h("b", null, "2"), h("span", null, t("chan.login.step2"))),
      login.url === "" ? null : h("code", { className: "ofm_mono", style: { wordBreak: "break-all", whiteSpace: "pre-wrap" } }, login.url),
      h("p", { className: "ofm_note ofm_scanline" }, t("chan.login.waiting"))
    ),
    foot: h(
      Fragment,
      null,
      login.url === "" ? null : h("a", { className: "ofm_btn primary", href: login.url, target: "_blank", rel: "noreferrer noopener" }, t("chan.login.open")),
      btn("ofm_btn ghost", { onClick: /* @__PURE__ */ __name(() => {
        if (["deveco", "capy", "deepseek-web"].includes(channel.id) && rpc) void Promise.resolve(rpc("login.cancel", {})).catch(() => {
        });
        setLogin(null);
      }, "onClick") }, t("chan.login.cancel"))
    )
  });
  const degradeModal = degrade === null ? null : h(DialogModal, {
    label: t("chan.degrade.title").replace("{name}", degrade.name ?? ""),
    body: degrade.running === true ? h("p", { className: "ofm_note" }, t("chan.degrade.running")) : degrade.value !== void 0 && degrade.value.ok === true ? h(
      Fragment,
      null,
      h("p", { className: "ofm_note" }, t("chan.degrade.meta").replace("{first}", String(degrade.value.firstMs ?? 0)).replace("{total}", String(degrade.value.totalMs ?? 0)).replace("{account}", String(degrade.value.nickname ?? ""))),
      h(
        "pre",
        { className: "ofm_mono", style: { margin: 0, maxHeight: "52vh", overflow: "auto", whiteSpace: "pre", lineHeight: 1.1, fontSize: "12px" } },
        degrade.value.text === "" ? t("chan.degrade.empty") : degrade.value.text
      )
    ) : h("p", { className: "ofm_note" }, t("chan.degrade.failed").replace("{reason}", String(degrade.value?.message ?? "—"))),
    foot: h(
      Fragment,
      null,
      btn("ofm_btn ghost", { disabled: degrade.running === true, onClick: /* @__PURE__ */ __name(() => {
        void runDegrade({ id: degrade.modelId, name: degrade.name });
      }, "onClick") }, t("chan.degrade.retry")),
      btn("ofm_btn ghost", { onClick: /* @__PURE__ */ __name(() => setDegrade(null), "onClick") }, t("chan.degrade.close"))
    )
  });
  return h(Fragment, null, card, modal, degradeModal);
}
__name(ChannelCard, "ChannelCard");

// ui/panels/gateway-card.js
function GatewayCard(props) {
  const { t } = props;
  const rpc = typeof props.rpc === "function" ? props.rpc : null;
  const [state, setState] = useState(void 0);
  const [busy, setBusy] = useState("");
  const [shown, setShown] = useState(false);
  const [test, setTest] = useState(void 0);
  const load = useCallback(async () => {
    if (rpc === null) {
      setState({ error: t("chan.rpc.unavailable") });
      return;
    }
    try {
      setState(await rpc("gateway.getEnabled", {}, 2e4));
    } catch (error) {
      setState({ error: String(error?.message ?? error) });
    }
  }, [rpc, t]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = useCallback(async (method, payload, timeout) => {
    if (rpc === null) return void 0;
    setBusy(method);
    try {
      const value = await rpc(method, payload, timeout ?? 3e4);
      setState((current) => ({ ...current ?? {}, ...value !== null && typeof value === "object" ? value : {} }));
      return value;
    } catch (error) {
      showToast({ title: t("chan.error").replace("{reason}", String(error?.message ?? error).slice(0, 160)), tone: "warn" });
      return void 0;
    } finally {
      setBusy("");
    }
  }, [t]);
  const copy = useCallback(async (text, label) => {
    try {
      await navigator.clipboard.writeText(String(text));
      showToast({ title: t("gw.copied"), body: label });
    } catch (error) {
      showToast({ title: String(error?.message ?? error).slice(0, 160), body: label, tone: "warn" });
    }
  }, [t]);
  const info = state ?? {};
  const failure = typeof info.error === "string" ? info.error : "";
  const enabled = info.enabled === true;
  const running = info.running === true;
  const blocked = info.blockedByEnv === true;
  const key = info.apiKey !== null && typeof info.apiKey === "object" ? info.apiKey : null;
  const keyValue = typeof key?.value === "string" ? key.value : "";
  const keyFromEnv = key?.fromEnv === true;
  const address = info.address !== null && typeof info.address === "object" ? info.address : null;
  const base = address !== null && typeof address.port === "number" ? `http://${address.host}:${address.port}/v1` : "";
  const models = Array.isArray(info.models) ? info.models : [];
  const tone = blocked ? "warn" : running ? "ok" : "";
  const stateText = blocked ? t("gw.envBlocked") : running ? t("gw.running") : t("gw.stopped");
  return h(
    "div",
    { className: `ofm_chan ofm_glass${enabled ? "" : " off"}`, "data-state": enabled ? "on" : "off" },
    h(
      "div",
      { className: "ofm_chanhead" },
      h(
        "span",
        { className: "ofm_chanid" },
        h("b", null, t("gw.channelTitle")),
        h("span", null, t("gw.channelSub"))
      ),
      h(
        "span",
        { className: "ofm_chanstate" },
        h("span", { className: `ofm_dot ${tone}` }),
        state === void 0 ? "…" : stateText
      )
    ),
    failure !== "" ? h("p", { className: "ofm_note" }, failure) : null,
    h(
      "div",
      { className: "ofm_chanmeta" },
      h("span", null, `${t("gw.base")} `, h("b", null, base === "" ? "—" : base)),
      base === "" ? null : h("button", { type: "button", className: "ofm_btn", onClick: /* @__PURE__ */ __name(() => void copy(base, t("gw.base")), "onClick") }, t("gw.copy")),
      base === "" || keyValue === "" ? null : h("button", {
        type: "button",
        className: "ofm_btn",
        onClick: /* @__PURE__ */ __name(() => void copy(`base_url: ${base}
api_key: ${keyValue}`, t("gw.copyConfig")), "onClick")
      }, t("gw.copyConfig")),
      h("span", null, `${t("gw.models")} `, h("b", null, state === void 0 ? "…" : String(models.length))),
      keyValue === "" ? null : h(
        "span",
        null,
        `${t("gw.key")} `,
        h("b", null, shown ? keyValue : "•".repeat(Math.min(keyValue.length, 12))),
        h(
          "button",
          { type: "button", className: "ofm_btn", onClick: /* @__PURE__ */ __name(() => setShown((value) => !value), "onClick") },
          shown ? t("gw.hide") : t("gw.show")
        ),
        h("button", { type: "button", className: "ofm_btn", onClick: /* @__PURE__ */ __name(() => void copy(keyValue, t("gw.key")), "onClick") }, t("gw.copy"))
      )
    ),
    keyValue === "" ? h("p", { className: "ofm_note" }, t("gw.keyNoneHint")) : null,
    keyValue === "" ? null : h(
      "p",
      { className: "ofm_note" },
      keyFromEnv ? t("gw.keyNote") : `${t("gw.keyNote")} ${typeof key?.path === "string" ? key.path : ""}`
    ),
    h(
      "div",
      { className: "ofm_chanacts" },
      h(Switch, {
        checked: enabled,
        label: t("gw.switch"),
        disabled: busy === "gateway.setEnabled" || blocked,
        onChange: /* @__PURE__ */ __name(() => {
          void act("gateway.setEnabled", { enabled: !enabled });
        }, "onChange")
      }),
      h(Button, {
        disabled: busy !== "" || blocked,
        onClick: /* @__PURE__ */ __name(() => {
          setTest(void 0);
          void act("gateway.regenerateKey").then((value) => {
            if (value !== void 0) showToast({ title: t("gw.regenerated") });
          });
        }, "onClick")
      }, busy === "gateway.regenerateKey" ? "…" : keyValue === "" ? "生成 API Key" : t("gw.regenerate")),
      h(Button, {
        disabled: busy !== "" || !running,
        onClick: /* @__PURE__ */ __name(async () => {
          setTest(void 0);
          const first = typeof models[0]?.id === "string" ? models[0].id : "";
          const value = await act("gateway.selfTest", first === "" ? {} : { model: first }, 18e4);
          if (value !== void 0) setTest(value);
        }, "onClick")
      }, busy === "gateway.selfTest" ? t("gw.testing") : t("gw.test"))
    ),
    test === void 0 ? null : h(
      "div",
      { className: "ofm_chanmeta" },
      h(
        Pill,
        { tone: test?.reachable === true ? "ok" : "err" },
        test?.reachable === true ? t("gw.testModels").replace("{count}", String(test?.models ?? 0)) : t("gw.testDead").replace("{reason}", String(test?.reason ?? "—"))
      ),
      test?.reachable !== true ? null : h(
        Pill,
        { tone: test?.authEnforced === true ? "ok" : "err" },
        test?.authEnforced === true ? t("gw.testAuthOk") : t("gw.testAuthBad")
      ),
      typeof test?.chat?.status === "number" ? h(
        Pill,
        { tone: test.chat.status === 200 ? "ok" : "err" },
        `${t("gw.testChat")} HTTP ${test.chat.status}`
      ) : null
    )
  );
}
__name(GatewayCard, "GatewayCard");

// ui/panels/mimo-card.js
function MiMoCard(props) {
  const { t, onRemove } = props;
  const [state, setState] = useState(void 0);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (force) => {
    try {
      setState(await api(`/mimo/status${force ? "?refresh=1" : ""}`, { timeout: 25e3 }));
    } catch (error) {
      setState({ signedIn: false, reason: String(error?.message ?? error) });
    }
  }, []);
  useEffect(() => {
    void load(false);
  }, [load]);
  const signedIn = state?.signedIn === true;
  const quota = state?.quota ?? null;
  const percent = typeof quota?.percent === "number" ? Math.round(quota.percent) : null;
  const reset = typeof quota?.resetDate === "string" && quota.resetDate !== "" ? quota.resetDate : typeof quota?.resetAt === "number" && Number.isFinite(quota.resetAt) ? new Date(quota.resetAt).toLocaleDateString() : "";
  const models = Array.isArray(state?.models) ? state.models.length : 0;
  return h(
    "div",
    {
      className: `ofm_chan ofm_glass${signedIn ? "" : " off"}`,
      "data-state": signedIn ? "on" : "off"
    },
    h(
      "div",
      { className: "ofm_chanhead" },
      h(
        "span",
        { className: "ofm_chanid" },
        h("b", null, "MiMo"),
        h("span", null, "小米 · 桌面端额度")
      ),
      h(
        "span",
        { className: "ofm_chanstate" },
        h("span", { className: `ofm_dot ${signedIn ? "ok" : ""}` }),
        state === void 0 ? "…" : signedIn ? t("chan.state.on") : t("chan.state.off")
      ),
      typeof onRemove === "function" ? h("button", {
        type: "button",
        className: "ofm_chanclose",
        title: t("chan.hide"),
        "aria-label": t("chan.hide"),
        onClick: /* @__PURE__ */ __name(() => onRemove({ id: "mimo", name: "MiMo" }), "onClick")
      }, "×") : null
    ),
    h(
      "div",
      { className: "ofm_chanmeta" },
      h("span", null, "额度 ", h("b", null, state === void 0 ? "…" : percent === null ? "—" : `${percent}%`)),
      reset === "" ? null : h("span", null, "重置 ", h("b", null, reset)),
      h("span", null, `${t("chan.meta.models")} `, h("b", null, state === void 0 ? "…" : String(models)))
    ),
    signedIn || state === void 0 ? null : h("p", { className: "ofm_note" }, String(state?.reason ?? "未在小米 MiMo 桌面端登录")),
    h(
      "div",
      { className: "ofm_chanacts" },
      h("button", {
        type: "button",
        className: "ofm_btn",
        disabled: busy,
        "aria-busy": busy ? "true" : void 0,
        onClick: /* @__PURE__ */ __name(() => {
          setBusy(true);
          void load(true).finally(() => setBusy(false));
        }, "onClick")
      }, busy ? "…" : "刷新额度")
    )
  );
}
__name(MiMoCard, "MiMoCard");

// ui/panels/cli-lane-card.js
var CLI_SPECS = {
  codebuddy: {
    id: "cli-lane",
    title: "CodeBuddy CLI",
    org: "腾讯 · 官方客户端通道",
    status: "/cli-lane/status",
    selfTest: "/cli-lane/self-test",
    flag: "cliLaneEnabled",
    accountNote: /* @__PURE__ */ __name((names) => names.length === 0 ? "现在用本机 codebuddy 登录的那个账号。" : `正在用 ${names.length} 个腾讯账号：${names.join("、")}。每个账号各自一份额度，请求会在它们之间轮着走；模型选择器里只列模型本身，不显示账号。`, "accountNote"),
    missing: "想在 DSH 里用官方客户端通道，先在终端里装好并登录 codebuddy（npm 包 @tencent-ai/codebuddy-code）。装好后这条通道会自己出现在模型选择器里，和现有渠道并存。"
  },
  antigravity: {
    id: "antigravity",
    title: "Antigravity CLI",
    org: "Google · 官方客户端通道",
    status: "/antigravity/status",
    selfTest: "/antigravity/self-test",
    flag: "antigravityEnabled",
    accountNote: /* @__PURE__ */ __name(() => "用的是 agy 自己缓存的 Google 登录态；换账号在终端里重新跑一次 agy 登录即可。", "accountNote"),
    missing: "想在 DSH 里用反重力，先在终端里装好并登录 agy（官方安装脚本见 antigravity.google/cli）。装好后这条通道会自己出现在模型选择器里。"
  }
};
function CliLaneCard(props) {
  const { t, onRemove, spec } = props;
  const [state, setState] = useState(void 0);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState(void 0);
  const load = useCallback(async (force) => {
    try {
      setState(await api(`${spec.status}${force ? "?refresh=1" : ""}`, { timeout: 25e3 }));
    } catch (error) {
      setState({ installed: false, error: String(error?.message ?? error) });
    }
  }, [spec]);
  const runCheck = useCallback(async () => {
    setCheck({ running: true });
    try {
      const reply = await api(spec.selfTest, { timeout: 12e4 });
      setCheck({
        running: false,
        ok: reply?.ok === true,
        code: String(reply?.code ?? ""),
        message: String(reply?.message ?? ""),
        durationMs: Number(reply?.durationMs ?? 0)
      });
    } catch (error) {
      const message = String(error?.message ?? error);
      const stale = message.toLowerCase().includes("not found") || message.toLowerCase().includes("404");
      setCheck({
        running: false,
        ok: false,
        code: "REQUEST_FAILED",
        stale,
        message: stale ? "后端跑的还是旧版插件（自检接口不存在）。要完全退出 DeepSeek 再打开，只刷新这个页面不够。" : message,
        durationMs: 0
      });
    }
  }, [spec]);
  useEffect(() => {
    void load(false);
  }, [load]);
  const installed = state?.installed === true;
  const models = Array.isArray(state?.models) ? state.models.length : 0;
  const version = typeof state?.version === "string" ? state.version : "";
  const accounts = Array.isArray(state?.accounts) ? state.accounts : [];
  const nicknames = accounts.map((row) => row?.nickname).filter((name2) => typeof name2 === "string" && name2 !== "");
  const toggleEnabled = useCallback(async () => {
    const wanted = state?.enabled === false;
    setBusy(true);
    try {
      await post("/settings", { [spec.flag]: wanted });
      await load(true);
      showToast({ title: wanted ? "已打开通道" : "已关闭通道" });
    } catch (error) {
      showToast({ title: String(error?.message ?? error).slice(0, 160), tone: "warn" });
    } finally {
      setBusy(false);
    }
  }, [load, spec, state]);
  return h(
    "div",
    {
      className: `ofm_chan ofm_glass${installed ? "" : " off"}`,
      "data-state": installed ? "on" : "off"
    },
    h(
      "div",
      { className: "ofm_chanhead" },
      h(
        "span",
        { className: "ofm_chanid" },
        h("b", null, spec.title),
        h("span", null, spec.org)
      ),
      h(
        "span",
        { className: "ofm_chanstate" },
        h("span", { className: `ofm_dot ${installed ? "ok" : ""}` }),
        state === void 0 ? "…" : installed ? "已找到 CLI" : "未安装"
      ),
      typeof onRemove === "function" ? h("button", {
        type: "button",
        className: "ofm_chanclose",
        title: t("chan.hide"),
        "aria-label": t("chan.hide"),
        onClick: /* @__PURE__ */ __name(() => onRemove({ id: spec.id, name: spec.title }), "onClick")
      }, "×") : null
    ),
    h(
      "div",
      { className: "ofm_chanmeta" },
      h(Switch, {
        checked: state?.enabled !== false,
        label: "在选择器里投放",
        disabled: busy,
        onChange: /* @__PURE__ */ __name(() => {
          void toggleEnabled();
        }, "onChange")
      }),
      h("span", null, state === void 0 ? "" : state.enabled === false ? "已关闭：模型选择器里看不到这一组" : "开着：CLI 在，就投放")
    ),
    h(
      "div",
      { className: "ofm_chanmeta" },
      h("span", null, `版本 `, h("b", null, state === void 0 ? "…" : version === "" ? "—" : version)),
      h("span", null, `账号 `, h("b", null, state === void 0 ? "…" : String(nicknames.length === 0 ? 1 : nicknames.length))),
      h("span", null, `${t("chan.meta.models")} `, h("b", null, state === void 0 ? "…" : String(models)))
    ),
    typeof state?.error === "string" && state.error !== "" ? h("p", { className: "ofm_note" }, `检测失败：${state.error}（刚升级完插件的话，需要重启 DSH 让后端接口生效）`) : installed ? h("p", { className: "ofm_note" }, spec.accountNote(nicknames)) : state === void 0 ? null : h("p", { className: "ofm_note" }, spec.missing),
    check !== void 0 && check.running !== true ? h(
      "p",
      { className: "ofm_note" },
      check.ok ? `自检通过：${Math.round(check.durationMs / 1e3)} 秒拿到回复「${check.message}」。` : check.stale === true ? `${check.message}` : `自检失败（${check.code === "" ? "未知原因" : check.code}）：${check.message}。原始输出写在 ~/.dsh/get-it-for-free/cli-failure.log。`
    ) : check?.running === true ? h("p", { className: "ofm_note" }, "自检中：正在跑一次最小的 CLI 请求，最多 90 秒…") : null,
    h(
      "div",
      { className: "ofm_chanacts" },
      h("button", {
        type: "button",
        className: "ofm_btn",
        disabled: busy,
        "aria-busy": busy ? "true" : void 0,
        onClick: /* @__PURE__ */ __name(() => {
          setBusy(true);
          void load(true).finally(() => setBusy(false));
        }, "onClick")
      }, busy ? "…" : "重新检测"),
      h("button", {
        type: "button",
        className: "ofm_btn",
        disabled: check?.running === true || !installed,
        onClick: /* @__PURE__ */ __name(() => {
          void runCheck();
        }, "onClick")
      }, check?.running === true ? "自检中…" : "自检一次")
    )
  );
}
__name(CliLaneCard, "CliLaneCard");

// ui/panels/risk-notice.js
var RISK_LINES = [
  "官方从不支持代理链接行为，随时可判定违规并永久封禁相关账号。软件内部余额、会员权益全部清空，不会保留。",
  "同时也可能会对相关使用者进行进一步的追究（本插件完全开源，作者不负任何责任）。",
  "若在使用本插件过程中相关损失实有发生，损失应由使用者全权承担。"
];
function RiskNotice(props) {
  const { onAccept } = props;
  const [busy, setBusy] = useState(false);
  const remove = /* @__PURE__ */ __name(async () => {
    if (busy) return;
    setBusy(true);
    try {
      await post("/uninstall", {});
    } catch (error) {
      setBusy(false);
      void error;
      return;
    }
  }, "remove");
  return h(
    "div",
    { className: "ofm_scrim" },
    h(
      "div",
      { className: "ofm_risk", role: "dialog", "aria-modal": "true", "aria-label": "使用前必读" },
      h("h2", { className: "ofm_risk_title" }, "贪生怕死勿入斯门"),
      h(
        "div",
        { className: "ofm_risk_body" },
        RISK_LINES.map((line, i) => h("p", { key: i }, line))
      ),
      h(
        "div",
        { className: "ofm_risk_foot" },
        h("button", {
          type: "button",
          className: "ofm_risk_delete",
          disabled: busy,
          onClick: remove
        }, busy ? "正在删除…" : "删除该插件并退出"),
        h("button", {
          type: "button",
          className: "ofm_risk_ignore",
          onClick: onAccept
        }, "无视风险继续使用。")
      )
    )
  );
}
__name(RiskNotice, "RiskNotice");

// ui/panels/channels-page.js
var diagMounts = 0;
var diagApplies = 0;
function normalizeHiddenChannels(value) {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id) => typeof id === "string" && /^[a-z][a-z0-9_-]{1,39}$/.test(id));
  return [...new Set(ids)].slice(0, 64);
}
__name(normalizeHiddenChannels, "normalizeHiddenChannels");
function useChannelStatusLoader(path, parse, fallback, keepPrevOnError = false) {
  const [state, setState] = useState(void 0);
  const load = useCallback(async () => {
    try {
      const data = await api(path, { timeout: 3e4 });
      setState(parse(data));
    } catch {
      setState((prev) => keepPrevOnError && prev !== void 0 ? prev : fallback);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return [state, load];
}
__name(useChannelStatusLoader, "useChannelStatusLoader");
var parseDoubaoStatus = /* @__PURE__ */ __name((data) => {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  const models = /* @__PURE__ */ new Map();
  let disabled = 0;
  for (const account of accounts) {
    for (const model of account.modelList ?? []) {
      models.set(model.id, true);
      if (model.disabled === true) disabled += 1;
    }
  }
  return {
    accounts: { total: accounts.length, enabled: accounts.filter((row) => row.enabled !== false).length },
    models: { total: models.size, disabled }
  };
}, "parseDoubaoStatus");
var parseRowOrSignedIn = /* @__PURE__ */ __name((data, extra) => {
  const signedIn = data?.signedIn === true;
  const rows = Array.isArray(data?.accounts) ? data.accounts : [];
  const models = qwenworkModelsOf(data);
  const total = rows.length > 0 ? rows.length : signedIn ? 1 : 0;
  const enabled = rows.length > 0 ? rows.filter((row) => row?.enabled !== false).length : signedIn ? 1 : 0;
  return { ...extra, accounts: { total, enabled }, models: { total: models.length, disabled: models.filter((model) => model.disabled === true).length } };
}, "parseRowOrSignedIn");
var parseQwenStatus = /* @__PURE__ */ __name((data) => parseRowOrSignedIn(data, {}), "parseQwenStatus");
var parseMeooWebStatus = /* @__PURE__ */ __name((data) => parseRowOrSignedIn(data, { signedIn: data?.signedIn === true, error: String(data?.error ?? "") }), "parseMeooWebStatus");
var parseDevecoStatus = /* @__PURE__ */ __name((data) => countStatus(
  Array.isArray(data?.accounts) ? data.accounts : [],
  Array.isArray(data?.models) ? data.models : [],
  { signedIn: data?.signedIn === true }
), "parseDevecoStatus");
function ChannelsPage(props) {
  const { t, ctx, summary } = props;
  const { available, rpc } = useChannelRpc(ctx);
  const [auto, setAuto] = useState(void 0);
  const loadAuto = useCallback(async () => {
    if (!available) return;
    try {
      const value = await rpc("usage.autoCheckin", {}, 3e4);
      setAuto(value?.autoCheckin ?? null);
    } catch {
      setAuto(null);
    }
  }, [available, rpc]);
  useEffect(() => {
    void loadAuto();
  }, [loadAuto]);
  const toggleAuto = /* @__PURE__ */ __name(async () => {
    try {
      const value = await rpc("usage.autoCheckin", { enabled: auto?.enabled !== true }, 6e4);
      setAuto(value?.autoCheckin ?? null);
    } catch {
    }
  }, "toggleAuto");
  const [statuses, setStatuses] = useState(void 0);
  const doubaoRpc = useMemo(() => createDoubaoRpc(), []);
  const qwenRpc = useMemo(() => createQwenWorkRpc(), []);
  const devecoRpc = useMemo(() => createDevecoRpc(), []);
  const meooWebRpc = useMemo(() => createMeooWebRpc(), []);
  const capyRpc = useMemo(() => createCapyRpc(), []);
  const deepseekWebRpc = useMemo(() => createDeepSeekWebRpc(), []);
  const [doubaoStatus, loadDoubao] = useChannelStatusLoader("/doubao/status", parseDoubaoStatus, emptyStatus());
  const [qwenStatus, loadQwen] = useChannelStatusLoader("/qwenwork/status", parseQwenStatus, emptyStatus());
  const [devecoStatus, loadDeveco] = useChannelStatusLoader("/deveco/status", parseDevecoStatus, emptyStatus());
  const [meooWebStatus, loadMeooWeb] = useChannelStatusLoader("/meooweb/status", parseMeooWebStatus, emptyStatus({ signedIn: false, error: "" }), true);
  const [capyStatus, loadCapy] = useChannelStatusLoader("/capy/status", parseCapyStatus, emptyStatus({ signedIn: false, proxy: { mode: "none", qualified: false } }));
  const [deepseekWebStatus, loadDeepSeekWeb] = useChannelStatusLoader("/deepseek-web/status", parseDeepSeekWebStatus, emptyStatus({ signedIn: false }));
  const [error, setError] = useState("");
  const hasPropSettings = summary?.settings !== void 0;
  const [hiddenChannels, setHiddenChannels] = useState(() => hasPropSettings ? normalizeHiddenChannels(summary.settings.hiddenChannels) : void 0);
  const [riskAccepted, setRiskAccepted] = useState(() => hasPropSettings ? summary.settings.riskAccepted === true : void 0);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (summary?.settings !== void 0) {
      setHiddenChannels(normalizeHiddenChannels(summary.settings.hiddenChannels));
      setRiskAccepted(summary.settings.riskAccepted === true);
      return void 0;
    }
    let alive = true;
    api("/summary").then((data) => {
      if (!alive) return;
      setHiddenChannels(normalizeHiddenChannels(data?.settings?.hiddenChannels));
      setRiskAccepted(data?.settings?.riskAccepted === true);
    }).catch(() => {
      if (!alive) return;
      setHiddenChannels([]);
      setRiskAccepted(true);
    });
    return () => {
      alive = false;
    };
  }, [summary?.settings]);
  const hidden = hiddenChannels ?? [];
  const hasAccount = /* @__PURE__ */ __name((row) => (statuses?.[row.id]?.accounts?.enabled ?? 0) > 0, "hasAccount");
  const visibleProviders = CHANNEL_PROVIDERS.filter((row) => !hidden.includes(row.id)).sort((a, b) => Number(hasAccount(b)) - Number(hasAccount(a)));
  const filledProviders = statuses === void 0 ? visibleProviders : visibleProviders.filter(hasAccount);
  const emptyProviders = statuses === void 0 ? [] : visibleProviders.filter((row) => !hasAccount(row));
  const [pendingLogin, setPendingLogin] = useState(null);
  const hideableCards = [...FIXED_CARDS, ...CHANNEL_PROVIDERS];
  const hiddenProviders = hideableCards.filter((row) => hidden.includes(row.id));
  const addCandidates = [];
  for (const row of [...hiddenProviders, ...emptyProviders]) {
    if (!addCandidates.some((item) => item.id === row.id)) addCandidates.push(row);
  }
  const pendingChannel = pendingLogin === null || hasAccount({ id: pendingLogin }) ? null : hideableCards.find((row) => row.id === pendingLogin) ?? null;
  const closePendingLogin = useCallback(() => setPendingLogin(null), []);
  const saveHidden = useCallback(async (next) => {
    const list = normalizeHiddenChannels(next);
    const before = hiddenChannels ?? [];
    setHiddenChannels(list);
    try {
      await post("/settings", { hiddenChannels: list }, 8e3);
    } catch (err) {
      setHiddenChannels(before);
      showToast({ title: t("chan.hide.failed"), body: String(err?.message ?? err).slice(0, 120), tone: "warn" });
    }
  }, [hiddenChannels, t]);
  const onRemove = useCallback((channel) => {
    void saveHidden([...hiddenChannels ?? [], channel.id]);
  }, [saveHidden, hiddenChannels]);
  const pack = summary?.channels ?? { state: "pending", error: "" };
  const [ready, setReady] = useState(true);
  const statusGeneration = useRef(0);
  const statusRetry = useRef(null);
  const statusRequest = useRef(0);
  const statusApplied = useRef(0);
  const loadStatus = useCallback(async (attempt = 0, generation = statusGeneration.current) => {
    if (attempt === 0) {
      clearTimeout(statusRetry.current);
      statusRetry.current = null;
    }
    if (!available) return;
    const request = ++statusRequest.current;
    const transport = channelTransport(rpc);
    const current = /* @__PURE__ */ __name(() => generation === statusGeneration.current && request >= statusApplied.current && sameChannelTransport(transport, channelTransport(rpc)), "current");
    try {
      let value;
      try {
        const listed = await api("/channels", { timeout: 15e3 });
        value = { statuses: listed?.statuses ?? {} };
      } catch {
        value = await rpc("provider.status", { providers: CHANNEL_PROVIDERS.map((row) => row.id) }, 8e3);
      }
      if (request < statusApplied.current) return;
      statusApplied.current = request;
      diagApplies++;
      setStatuses(value?.statuses ?? {});
      setReady(true);
      setError("");
    } catch (err) {
      if (request < statusApplied.current) return;
      if (attempt < 4) {
        clearTimeout(statusRetry.current);
        statusRetry.current = setTimeout(() => {
          if (current()) void loadStatus(attempt + 1, generation);
        }, 4e3);
        return;
      }
      setError(String(err?.message ?? err));
    }
  }, [available, rpc]);
  useEffect(() => {
    diagMounts++;
    void loadStatus();
    return () => {
      statusGeneration.current++;
      clearTimeout(statusRetry.current);
      statusRetry.current = null;
    };
  }, [loadStatus]);
  useEffect(() => {
    if (!available) return void 0;
    const timer = setInterval(() => {
      void loadStatus();
    }, 45e3);
    return () => clearInterval(timer);
  }, [available, loadStatus]);
  const onChanged = useCallback(() => {
    void loadStatus();
    void loadDoubao();
    void loadQwen();
    void loadMeooWeb();
    void loadDeveco();
    void loadCapy();
    void loadDeepSeekWeb();
    try {
      window.dispatchEvent(new CustomEvent("ofm:channels"));
    } catch {
    }
  }, [loadStatus, loadDoubao, loadQwen, loadMeooWeb, loadDeveco, loadCapy, loadDeepSeekWeb]);
  const onError = useCallback((channel, err) => {
    showToast({ title: t("chan.error").replace("{reason}", String(err?.message ?? err)).slice(0, 120), body: channel.name, tone: "warn" });
  }, [t]);
  const connected = statuses === void 0 ? 0 : filledProviders.length;
  const failed = !ready && pack.state === "failed";
  const acceptRisk = useCallback(() => {
    setRiskAccepted(true);
    void post("/settings", { riskAccepted: true }).catch(() => {
    });
  }, []);
  if (riskAccepted === false) {
    return h("div", { className: "ofm_page" }, h(RiskNotice, { onAccept: acceptRisk }));
  }
  const renderCard = /* @__PURE__ */ __name((channel, status, channelRpc, extra = {}) => h(ChannelCard, {
    key: extra.key ?? channel.id,
    channel,
    status,
    rpc: channelRpc,
    t,
    onError,
    onChanged,
    onRemove,
    ...extra
  }), "renderCard");
  return h(
    "div",
    { className: "ofm_page" },
    h(
      "header",
      { className: "ofm_hero ofm_glass" },
      h(
        "div",
        { className: "ofm_pagehead" },
        h(
          "div",
          { className: "ofm_pagetitle" },
          h("h2", null, t("chan.title")),
          h("p", { className: "ofm_pagesub" }, t("chan.sub"))
        ),
        h(
          "div",
          { className: "ofm_pills" },
          h(
            Pill,
            { strong: true, tone: ready ? "ok" : failed ? "err" : "warn" },
            ready ? `${connected}/${filledProviders.length} ${t("chan.state.on")}` : t("chan.state.off")
          ),
          h(Pill, null, `${t("chan.meta.accounts")} ${statuses === void 0 ? "—" : visibleProviders.reduce((sum, row) => sum + (statuses[row.id]?.accounts?.enabled ?? 0), 0)}`)
        )
      ),
      auto == null ? null : h(
        "div",
        { className: "ofm_row" },
        h(Switch, { checked: auto.enabled === true, label: t("chan.auto.title"), onChange: /* @__PURE__ */ __name(() => void toggleAuto(), "onChange") }),
        h(
          Pill,
          { tone: auto.running === true ? "warn" : auto.ranToday === true ? "ok" : "" },
          auto.running === true ? t("chan.auto.running") : auto.ranToday === true ? t("chan.auto.ran") : t("chan.auto.off")
        ),
        typeof auto.lastResult === "string" && auto.lastResult !== "" ? h("span", { className: "ofm_note", title: auto.lastResult }, t("chan.auto.last").replace("{result}", auto.lastResult.length > 60 ? `${auto.lastResult.slice(0, 60)}…` : auto.lastResult)) : null
      )
    ),
    failed ? h(
      "div",
      { className: "ofm_callout ofm_error" },
      h("div", null, t("chan.pack.failed").replace("{reason}", pack.error ?? ""), h("div", { className: "ofm_note" }, t("chan.pack.hint")))
    ) : null,
    !available ? h("div", { className: "ofm_callout" }, h("div", null, t("chan.rpc.unavailable"))) : null,
    !ready && available ? h(
      "div",
      { className: "ofm_chanwrap" },
      [0, 1, 2].map((index) => h("div", { className: "ofm_skel", key: index, style: { minHeight: 168 } }))
    ) : null,
    ready ? h("div", { className: "ofm_chanwrap" }, [
      hidden.includes("mimo") ? null : h(MiMoCard, { key: "mimo", t, onRemove }),
      hidden.includes("cli-lane") ? null : h(CliLaneCard, { key: "cli-lane", spec: CLI_SPECS.codebuddy, t, onRemove }),
      hidden.includes("antigravity") ? null : h(CliLaneCard, { key: "antigravity", spec: CLI_SPECS.antigravity, t, onRemove }),
      h(GatewayCard, { key: "gateway", t, rpc: available ? rpc : null }),
      hidden.includes("doubao") ? null : renderCard(DOUBAO_CHANNEL, doubaoStatus, doubaoRpc),
      ...filledProviders.map((channel) => renderCard(channel, statuses?.[channel.id], available ? rpc : null)),
      hidden.includes("qwenwork") ? null : renderCard(QWENWORK_CHANNEL, qwenStatus, qwenRpc),
      hidden.includes("meoo-web") ? null : renderCard(MEOOWEB_CHANNEL, meooWebStatus, meooWebRpc),
      hidden.includes("deveco") ? null : renderCard(DEVECO_CHANNEL, devecoStatus, devecoRpc),
      hidden.includes("capy") ? null : renderCard(CAPY_CHANNEL, capyStatus, capyRpc, {
        extraSection: h(CapyOutletPanel, { status: capyStatus, rpc: capyRpc, onChanged, t })
      }),
      hidden.includes("deepseek-web") ? null : renderCard(DEEPSEEK_WEB_CHANNEL, deepseekWebStatus, deepseekWebRpc, {
        extraSection: h(DeepSeekWebTokenPanel, { rpc: deepseekWebRpc, onChanged, t })
      }),
      pendingChannel === null ? null : renderCard(pendingChannel, statuses?.[pendingChannel.id], available ? rpc : null, {
        key: `pending-${pendingChannel.id}`,
        autoLogin: true,
        onAutoSettled: closePendingLogin
      })
    ]) : null,
    ready ? h(
      "div",
      { className: "ofm_addzone" },
      h("button", {
        type: "button",
        className: "ofm_btn ofm_addbtn",
        "aria-expanded": adding ? "true" : "false",
        disabled: addCandidates.length === 0,
        title: addCandidates.length === 0 ? t("chan.add.none") : t("chan.add.sub"),
        onClick: /* @__PURE__ */ __name(() => setAdding((value) => !value), "onClick")
      }, addCandidates.length === 0 ? t("chan.add.none") : `＋ ${t("chan.add.title")} (${addCandidates.length})`),
      adding && addCandidates.length > 0 ? h(
        "div",
        { className: "ofm_addlist" },
        addCandidates.map((channel) => {
          const needsLogin = !hasAccount(channel) && CHANNEL_PROVIDERS.some((row) => row.id === channel.id);
          return h("button", {
            key: channel.id,
            type: "button",
            className: needsLogin ? "ofm_addchip unlinked" : "ofm_addchip",
            style: { "--chan-accent": channel.accent },
            title: needsLogin ? `${channel.name} · ${t("chan.add.unlinked")}` : channel.name,
            onClick: /* @__PURE__ */ __name(() => {
              if (!needsLogin || hidden.includes(channel.id)) {
                void saveHidden((hiddenChannels ?? []).filter((id) => id !== channel.id));
              }
              if (needsLogin) {
                setPendingLogin(channel.id);
                setAdding(false);
              }
            }, "onClick")
          }, h("b", null, channel.name), h("span", null, needsLogin ? t("chan.add.unlinked") : channel.org));
        })
      ) : null
    ) : null,
    error !== "" && !failed ? h("p", { className: "ofm_note" }, `${t("chan.error").replace("{reason}", error)}`) : null
  );
}
__name(ChannelsPage, "ChannelsPage");

// ui/panels/search-channels-page.js
function isValidHttpUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return true;
  try {
    const parsed = new URL(s);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
__name(isValidHttpUrl, "isValidHttpUrl");
function SearchChannelsPage({ t }) {
  const aliveRef = useRef(true);
  const [status, setStatus] = useState(null);
  const [searxngUrl, setSearxngUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [testNotes, setTestNotes] = useState({});
  const [error, setError] = useState("");
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    try {
      const data = await api("/search/status");
      if (!aliveRef.current) return;
      setStatus(data);
      setSearxngUrl(String(data?.searxngUrl ?? ""));
      setError("");
    } catch (err) {
      if (!aliveRef.current) return;
      setError(String(err?.message ?? err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const savePatch = /* @__PURE__ */ __name(async (patch) => {
    setBusy("save");
    setError("");
    try {
      const res = await post("/search/config", patch, 2e4);
      if (!aliveRef.current) return;
      if (res?.status) setStatus(res.status);
      else await load();
    } catch (err) {
      if (!aliveRef.current) return;
      setError(String(err?.message ?? err));
    } finally {
      if (aliveRef.current) setBusy("");
    }
  }, "savePatch");
  const toggleEngine = /* @__PURE__ */ __name((engineId) => {
    const engines2 = Array.isArray(status?.engines) ? status.engines : [];
    const disabled = new Set(engines2.filter((e) => !e.enabled).map((e) => e.id));
    if (disabled.has(engineId)) disabled.delete(engineId);
    else disabled.add(engineId);
    void savePatch({ disabledEngines: [...disabled] });
  }, "toggleEngine");
  const moveEngine = /* @__PURE__ */ __name((orderedIds, idx, delta) => {
    const target = idx + delta;
    if (target < 0 || target >= orderedIds.length) return;
    const next = [...orderedIds];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    void savePatch({ order: next });
  }, "moveEngine");
  const saveSearxng = /* @__PURE__ */ __name(() => {
    if (!isValidHttpUrl(searxngUrl)) {
      setError(t("search.searxng.invalidUrl"));
      return;
    }
    void savePatch({ searxngUrl: searxngUrl.trim() });
  }, "saveSearxng");
  const testEngine = /* @__PURE__ */ __name(async (engineId) => {
    setBusy(`test:${engineId}`);
    try {
      const res = await post("/search/test", { engine: engineId, query: "DeepSeek" }, 25e3);
      if (!aliveRef.current) return;
      setTestNotes((prev) => ({
        ...prev,
        [engineId]: res?.ok ? `${res.count} 条结果 · ${res.elapsedMs}ms` : t("search.test.empty")
      }));
    } catch (err) {
      if (!aliveRef.current) return;
      setTestNotes((prev) => ({ ...prev, [engineId]: String(err?.message ?? err) }));
    } finally {
      if (aliveRef.current) setBusy("");
    }
  }, "testEngine");
  const rawEngines = Array.isArray(status?.engines) ? status.engines : [];
  const byId = new Map(rawEngines.map((e) => [e.id, e]));
  const orderList = Array.isArray(status?.order) && status.order.length > 0 ? [...status.order.filter((id) => byId.has(id)), ...rawEngines.map((e) => e.id).filter((id) => !status.order.includes(id))] : rawEngines.map((e) => e.id);
  const engines = orderList.map((id) => byId.get(id)).filter(Boolean);
  return h(
    "div",
    { className: "ofm_page" },
    h(
      "header",
      { className: "ofm_hero ofm_glass" },
      h(
        "div",
        { className: "ofm_pagehead" },
        h(
          "div",
          { className: "ofm_pagetitle" },
          h("h2", null, t("search.title")),
          h("p", { className: "ofm_pagesub" }, t("search.sub"))
        ),
        h(
          "div",
          { className: "ofm_pills" },
          h(
            Pill,
            { strong: true, tone: status?.enabled ? "ok" : "" },
            status?.enabled ? t("search.state.on") : t("search.state.off")
          ),
          h(
            Pill,
            { tone: status?.hostSupported ? "ok" : "warn" },
            status?.hostSupported ? t("search.host.ok") : t("search.host.missing")
          )
        )
      ),
      status ? h(
        "div",
        { className: "ofm_row" },
        h(Switch, {
          checked: status.enabled === true,
          label: t("search.master.toggle"),
          onChange: /* @__PURE__ */ __name(() => void savePatch({ enabled: status.enabled !== true }), "onChange")
        })
      ) : null
    ),
    error ? h("div", { className: "ofm_callout ofm_error" }, error) : null,
    h(
      "div",
      { className: "ofm_chanwrap" },
      engines.map((eng, idx) => h(
        "article",
        {
          key: eng.id,
          className: `ofm_chan ofm_glass${eng.enabled ? "" : " off"}`
        },
        h(
          "div",
          { className: "ofm_chanhead" },
          h(
            "span",
            { className: "ofm_chanid" },
            h("b", null, `${idx + 1}. ${eng.name}`),
            h("span", null, eng.auth === "account" ? t("search.auth.account") : t("search.auth.none"))
          ),
          h(
            "span",
            { className: "ofm_chanstate" },
            h("span", { className: `ofm_dot ${eng.enabled && eng.configured && !eng.cooling ? "ok" : eng.cooling ? "err" : ""}` }),
            eng.cooling ? t("search.engine.cooling") : eng.enabled ? t("search.engine.on") : t("search.engine.off")
          )
        ),
        eng.id === "searxng" ? h(
          "div",
          { className: "ofm_row", style: { gap: 6, marginTop: 8 } },
          h("input", {
            className: "ofm_input",
            type: "text",
            value: searxngUrl,
            placeholder: t("search.searxng.placeholder"),
            onChange: /* @__PURE__ */ __name((e) => setSearxngUrl(e.target.value), "onChange")
          }),
          h("button", {
            type: "button",
            className: "ofm_btn ghost",
            disabled: busy !== "",
            onClick: saveSearxng
          }, t("search.searxng.save"))
        ) : null,
        h(
          "div",
          { className: "ofm_chanacts", style: { marginTop: 8, flexWrap: "wrap", gap: 6 } },
          h(Switch, {
            checked: eng.enabled === true,
            label: t("search.engine.enable"),
            onChange: /* @__PURE__ */ __name(() => toggleEngine(eng.id), "onChange")
          }),
          h("button", {
            type: "button",
            className: "ofm_btn ghost",
            disabled: busy !== "" || idx === 0,
            onClick: /* @__PURE__ */ __name(() => moveEngine(orderList, idx, -1), "onClick")
          }, t("search.moveUp")),
          h("button", {
            type: "button",
            className: "ofm_btn ghost",
            disabled: busy !== "" || idx === engines.length - 1,
            onClick: /* @__PURE__ */ __name(() => moveEngine(orderList, idx, 1), "onClick")
          }, t("search.moveDown")),
          h("button", {
            type: "button",
            className: "ofm_btn ghost",
            disabled: busy !== "" || !eng.configured,
            onClick: /* @__PURE__ */ __name(() => void testEngine(eng.id), "onClick")
          }, busy === `test:${eng.id}` ? "…" : t("search.engine.test"))
        ),
        testNotes[eng.id] ? h("p", { className: "ofm_note" }, testNotes[eng.id]) : null,
        eng.lastError ? h("p", { className: "ofm_note" }, eng.lastError) : null
      ))
    )
  );
}
__name(SearchChannelsPage, "SearchChannelsPage");

// ui/panels/settings-page.js
function readInitialTab() {
  try {
    const saved = window.localStorage?.getItem("ofm.activeTab");
    return saved === "search" ? "search" : "models";
  } catch {
    return "models";
  }
}
__name(readInitialTab, "readInitialTab");
function SettingsPage(props) {
  const tagged = props.locale === void 0 ? props.t : Object.assign((x) => props.t(x), { locale: props.locale });
  const t = tagged;
  const summary = useAsync(() => api("/summary"), []);
  if (summary.status === "loading" && summary.data === void 0) {
    return h("div", { className: "ofm_root" }, h("p", { className: "ofm_note" }, t("loading")));
  }
  if (summary.status === "error") {
    return h(
      "div",
      { className: "ofm_root" },
      h(
        "div",
        { className: "ofm_callout ofm_error" },
        h("div", null, h("b", null, t("loadFailed")), h("div", null, summary.error))
      ),
      h("div", null, h(Button, { onClick: /* @__PURE__ */ __name(() => summary.reload(), "onClick") }, t("retry")))
    );
  }
  return h(Shell, { t: tagged, summary, ctx: props.ctx });
}
__name(SettingsPage, "SettingsPage");
function Shell(props) {
  const { t, summary, ctx } = props;
  const [tab, setTab] = useState(readInitialTab);
  const selectTab = /* @__PURE__ */ __name((next) => {
    setTab(next);
    try {
      window.localStorage?.setItem("ofm.activeTab", next);
    } catch {
    }
  }, "selectTab");
  return h(
    "div",
    { className: "ofm_root ofm_shell" },
    h("div", { className: "ofm_aurora", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
    h(
      "nav",
      {
        className: "ofm_glass ofm_row",
        role: "tablist",
        "aria-label": t("nav.label"),
        style: { padding: "8px 12px", borderRadius: 12, marginBottom: 12, gap: 8 }
      },
      h("button", {
        type: "button",
        role: "tab",
        "aria-selected": tab === "models" ? "true" : "false",
        className: `ofm_btn ${tab === "models" ? "primary" : "ghost"}`,
        onClick: /* @__PURE__ */ __name(() => selectTab("models"), "onClick")
      }, t("nav.models")),
      h("button", {
        type: "button",
        role: "tab",
        "aria-selected": tab === "search" ? "true" : "false",
        className: `ofm_btn ${tab === "search" ? "primary" : "ghost"}`,
        onClick: /* @__PURE__ */ __name(() => selectTab("search"), "onClick")
      }, t("nav.search"))
    ),
    tab === "search" ? h(SearchChannelsPage, { t, ctx }) : h(ChannelsPage, { t, ctx, summary })
  );
}
__name(Shell, "Shell");
function localeTag(ctx) {
  try {
    const snapshot = typeof ctx.locale?.getLocale === "function" ? ctx.locale.getLocale() : ctx.locale?.getSnapshot?.();
    const value = snapshot?.active ?? ctx.locale?.locale;
    return typeof value === "string" ? value : document.documentElement.lang || "en";
  } catch {
    return "en";
  }
}
__name(localeTag, "localeTag");

// ui/panels/picker-layout.js
var PICKER_HIDDEN_PROVIDERS = /* @__PURE__ */ new Set(["raccoon"]);
var PICKER_TWIN_OF = { raccoon: "raccoon-vision" };
var PICKER_TWIN_SUFFIX = " + 自动识图";
var PICKER_PROVIDER_LABELS = { "raccoon-vision": "Raccoon" };
var pickerStateCache = /* @__PURE__ */ new WeakMap();
var pickerDirectoryCache = /* @__PURE__ */ new WeakMap();
function buildTwinModelIds(state) {
  const byGroup = /* @__PURE__ */ new Map();
  if (state === null || typeof state !== "object" || !Array.isArray(state.groups)) return byGroup;
  for (const group of state.groups) {
    if (group === null || typeof group !== "object" || typeof group.id !== "string") continue;
    if (!Array.isArray(group.models) || group.models.length === 0) continue;
    const ids = /* @__PURE__ */ new Set();
    for (const model of group.models) {
      if (model !== null && typeof model === "object" && typeof model.id === "string" && model.id !== "") {
        ids.add(model.id);
      }
    }
    if (ids.size > 0) byGroup.set(group.id, ids);
  }
  return byGroup;
}
__name(buildTwinModelIds, "buildTwinModelIds");
function hasTwinModel(state, twinId, modelId) {
  if (typeof twinId !== "string" || twinId === "") return false;
  if (typeof modelId !== "string" || modelId === "") return false;
  const ids = buildTwinModelIds(state).get(twinId);
  return ids !== void 0 && ids.has(modelId);
}
__name(hasTwinModel, "hasTwinModel");
function readDirectorySnapshot(directory) {
  if (directory === null || typeof directory !== "object") return void 0;
  try {
    if (typeof directory.getSnapshot === "function") return directory.getSnapshot();
    if (directory.store !== null && typeof directory.store === "object" && typeof directory.store.getSnapshot === "function") {
      return directory.store.getSnapshot();
    }
  } catch {
  }
  return void 0;
}
__name(readDirectorySnapshot, "readDirectorySnapshot");
function projectPickerState(state) {
  if (state === null || typeof state !== "object" || !Array.isArray(state.groups)) return state;
  const cached = pickerStateCache.get(state);
  if (cached !== void 0) return cached;
  let changed = false;
  const groups = [];
  const twinModelIds = buildTwinModelIds(state);
  for (const group of state.groups) {
    if (group === null || typeof group !== "object" || typeof group.id !== "string") {
      groups.push(group);
      continue;
    }
    if (PICKER_HIDDEN_PROVIDERS.has(group.id)) {
      const mergedInto = PICKER_TWIN_OF[group.id];
      const coveredIds = mergedInto === void 0 ? void 0 : twinModelIds.get(mergedInto);
      if (coveredIds !== void 0 && coveredIds.size > 0 && Array.isArray(group.models)) {
        const remaining = group.models.filter((model) => !(model !== null && typeof model === "object" && typeof model.id === "string" && coveredIds.has(model.id)));
        if (remaining.length === 0) {
          changed = true;
          continue;
        }
        if (remaining.length < group.models.length) {
          changed = true;
          groups.push({ ...group, models: remaining });
          continue;
        }
      }
      groups.push(group);
      continue;
    }
    const label = PICKER_PROVIDER_LABELS[group.id];
    const stripped = typeof group.name === "string" && group.name.endsWith(PICKER_TWIN_SUFFIX) ? group.name.slice(0, -PICKER_TWIN_SUFFIX.length) : void 0;
    if (label !== void 0 || stripped !== void 0) {
      changed = true;
      groups.push({ ...group, name: label !== void 0 ? label : stripped });
      continue;
    }
    groups.push(group);
  }
  let current = state.current;
  if (current !== null && typeof current === "object" && typeof current.provider === "string" && PICKER_HIDDEN_PROVIDERS.has(current.provider)) {
    const twin = PICKER_TWIN_OF[current.provider];
    if (twin !== void 0 && hasTwinModel(state, twin, current.model)) {
      current = { ...current, provider: twin };
      changed = true;
    }
  }
  const projected = changed ? { ...state, groups, current } : state;
  pickerStateCache.set(state, projected);
  return projected;
}
__name(projectPickerState, "projectPickerState");
function projectPickerSelection(selection, state) {
  if (selection === null || typeof selection !== "object" || typeof selection.provider !== "string") return selection;
  if (!PICKER_HIDDEN_PROVIDERS.has(selection.provider)) return selection;
  const twin = PICKER_TWIN_OF[selection.provider];
  if (twin === void 0 || !hasTwinModel(state, twin, selection.model)) return selection;
  return { ...selection, provider: twin };
}
__name(projectPickerSelection, "projectPickerSelection");
function projectPickerDirectory(directory) {
  if (directory === null || typeof directory !== "object") return directory;
  const cached = pickerDirectoryCache.get(directory);
  if (cached !== void 0) return cached;
  const facade = Object.create(directory);
  if (typeof directory.getSnapshot === "function") {
    facade.getSnapshot = () => projectPickerState(directory.getSnapshot());
  }
  if (typeof directory.subscribe === "function") {
    facade.subscribe = (listener) => directory.subscribe(listener);
  }
  if (typeof directory.load === "function") {
    facade.load = () => Promise.resolve(directory.load()).then((state) => projectPickerState(state));
  }
  if (typeof directory.select === "function") {
    facade.select = (selection) => directory.select(projectPickerSelection(selection, readDirectorySnapshot(directory)));
  }
  if (directory.store !== null && typeof directory.store === "object") {
    const store = directory.store;
    facade.store = {
      ...typeof store.getSnapshot === "function" ? { getSnapshot: /* @__PURE__ */ __name(() => projectPickerState(store.getSnapshot()), "getSnapshot") } : {},
      ...typeof store.subscribe === "function" ? { subscribe: /* @__PURE__ */ __name((listener) => store.subscribe(listener), "subscribe") } : {},
      ...typeof store.set === "function" ? { set: /* @__PURE__ */ __name((value) => store.set(value), "set") } : {},
      ...typeof store.update === "function" ? { update: /* @__PURE__ */ __name((updater) => store.update(updater), "update") } : {}
    };
  }
  pickerDirectoryCache.set(directory, facade);
  return facade;
}
__name(projectPickerDirectory, "projectPickerDirectory");
function installProviderLayout(ctx) {
  ctx.inject(["modelDirectories"], (scope) => {
    const models = scope.modelDirectories;
    if (models === null || typeof models !== "object" || typeof models.directoryFor !== "function") return;
    if (models.__getItForFreePicker === true) return;
    const original = models.directoryFor;
    try {
      models.directoryFor = /* @__PURE__ */ __name(function directoryFor(sessionId) {
        return projectPickerDirectory(original.call(this, sessionId));
      }, "directoryFor");
      models.__getItForFreePicker = true;
    } catch (error) {
      void error;
      return;
    }
    scope.effect?.(() => () => {
      try {
        models.directoryFor = original;
        delete models.__getItForFreePicker;
      } catch (error) {
        void error;
      }
    });
  });
}
__name(installProviderLayout, "installProviderLayout");

// ui/index.js
function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), "get-it-for-free: dictionaries");
  ctx.effect(() => injectStyles(), "get-it-for-free: styles");
  installProviderLayout(ctx);
  ctx.effect(() => {
    if (typeof EventSource !== "function") return;
    let disposed = false;
    let source;
    let retryTimer;
    let retries = 0;
    const open = /* @__PURE__ */ __name(async () => {
      if (disposed) return;
      if (source !== void 0) {
        try {
          source.close();
        } catch {
        }
      }
      resetApiToken();
      const token = await ensureToken();
      if (disposed) return;
      const query = token === "" ? "" : `?token=${encodeURIComponent(token)}`;
      source = new EventSource(`${API}/events${query}`);
      let errCount = 0;
      source.onopen = () => {
        errCount = 0;
        retries = 0;
      };
      source.onerror = () => {
        errCount += 1;
        if (errCount < 5) return;
        try {
          source.close();
        } catch {
        }
        if (disposed || retryTimer !== void 0) return;
        retryTimer = setTimeout(() => {
          retryTimer = void 0;
          open();
        }, Math.min(3e4 * 2 ** retries, 3e5));
        retries += 1;
      };
      source.addEventListener("hello", (event) => {
        errCount = 0;
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          data = {};
        }
        window.dispatchEvent(new CustomEvent("ofm:hello", { detail: data }));
      });
    }, "open");
    open();
    return () => {
      disposed = true;
      if (retryTimer !== void 0) {
        clearTimeout(retryTimer);
        retryTimer = void 0;
      }
      try {
        source?.close();
      } catch {
      }
    };
  }, "get-it-for-free: push subscription");
  ctx.effect(() => {
    void (async () => {
      try {
        const meta = await api("/meta");
        const at = Number(meta?.reloadedAt ?? 0);
        if (at <= 0) return;
        let seen = "";
        try {
          seen = window.localStorage?.getItem("ofm.reloadedAt") ?? "";
        } catch {
        }
        if (String(at) === seen) return;
        try {
          window.localStorage?.setItem("ofm.reloadedAt", String(at));
        } catch {
        }
        showToast({
          title: meta.version !== "" ? `Get It For Free ${meta.version}` : "Get It For Free",
          body: t("reload.done").replace("{n}", String(meta.reloadCount ?? 0)),
          actions: [{ label: t("reload.refresh"), onClick: /* @__PURE__ */ __name(() => {
            try {
              window.location.reload();
            } catch {
            }
          }, "onClick") }],
          holdMs: 12e3
        });
      } catch {
      }
    })();
    return () => {
    };
  }, "get-it-for-free: reload notice");
  ctx.slots.inject("settings.section", () => ctx.slots.register({
    name: "settings.section",
    id: "get-it-for-free",
    order: 35,
    label: /* @__PURE__ */ __name(() => "Get It For Free", "label"),
    locale: NS
  }, (props) => h(SettingsPage, { ...props, locale: localeTag(ctx), ctx })));
}
__name(apply, "apply");
var name = "get-it-for-free";
var __test = { DailyLoginRow };

    return module.exports
  },
})

