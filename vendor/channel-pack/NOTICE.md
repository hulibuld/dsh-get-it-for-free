# vendor/channel-pack — 上游免费渠道包的来源与再构建

本目录是 **[dsh-codearts-auth](https://gitee.com/iJetLi/deepseek-harness-codearts)**
的完整拷贝，由 `dsh-free-ride` 的 Host 半身在独立 fiber 上挂载，
使 CodeArts、CodeBuddy、WorkBuddy、LobsterAI、Qoder、Qoder 中国版、TRAE、
Cline、Loomy、Raccoon、MiniMax Code、ZCode、Gemini 这十三个账号渠道的
登录流程、账号池、积分领取、模型黑名单与本地 OpenAI 网关可用。OFM 挂载时关闭上游 OpenCode 账号接入，原有匿名免费车道保持独立。
目录名与内部标识符在本插件的再构建中统一改为 channel-pack；出处与许可证不变。

- 上游仓库：`https://gitee.com/iJetLi/deepseek-harness-codearts`
- 吸收的提交：`345f0a07b22713c0ae189ca7d8b97ec4f64626c6`（2026-10-06）
- 许可证：MIT（见 `LICENSE`，与上游一致）

## 目录内容

| 路径 | 说明 |
| --- | --- |
| `pack.js` | **插件运行时实际加载的代码**：由上游 `src/` 打包而来；自 Phase 2 重构起，`jose` 与 `undici` 已不再内联在 `pack.js` 中，改为通过根目录 `package.json` 的 `dependencies` 声明并以标准 ESM `import` 引入（宿主 `@deepseek-ai/*` 仍保持外部） |
| `qoder-auth-wasm.wasm` | Qoder 加密推理所需的 WASM，必须与 `pack.js` 同目录（`pack.js` 按 `import.meta.url` 定位它） |
| `LICENSE` | 上游 MIT 许可证 |

> 注：本目录当前仅保留运行时产物 `pack.js`、`qoder-auth-wasm.wasm` 与许可证/说明文件；`src/`、`locale/`、`scripts/`、`tsconfig.json`、`package.json` 等再构建输入未在本分支中保留。

宿主提供的依赖（`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-credentials`、
`@deepseek-ai/cordis`、`@deepseek-ai/schemastery`）不在此目录，按 Node 解析规则
从安装它的 profile 的 `node_modules` 取；缺少时渠道包整体降级（`/summary.channels`
报告 `state: "failed"` 与原因），免费车道不受影响。

运行时第三方依赖（`jose`、`undici`）已移出 `pack.js` 内联区，统一由仓库根目录
`package.json` 的 `dependencies` 声明并固定为与原内联代码一致的版本：

- `jose@6.2.9`：实际调用 `generateKeyPair`、`exportJWK`、`importJWK`、`SignJWT`（用于 `oauth.ts` 的 DPoP ES256 密钥生成与 JWS 签名）
- `undici@8.11.2`：实际调用 `ProxyAgent`、`Pool`、`Agent`、`Dispatcher1Wrapper`、`fetch`（用于 `opencode-proxy.ts`、`channel-fetch.ts`、`direct-fetch.ts` 的 HTTP/SOCKS5 代理与直连通道）

## 再构建（历史记录）

原上游单文件构建曾内联 `jose@6.2.9` 与 `undici@8.11.2`（`esbuild@0.24.2`）；若未来从上游源码重新构建，应将 `jose`、`undici` 与 `@deepseek-ai/*` 一并设为 `--external`，不要再内联进 `pack.js`。

## OFM 本地适配

- `src/index.ts`：增加可选 `disableOpencode` 挂载配置；OFM 开启它时跳过重复 OpenCode adapter、默认匿名账号和能力表预热，保留历史账号及凭据。省略时维持上游行为。
- `src/channel-pack-rpc.ts`：追加同一配置，关闭时拒绝 `opencode.*` 与通用 `account.create(provider=opencode)`。
- `pack.js` 已剥离内联的 `jose@6.2.9` 与 `undici@8.11.2`，改为根目录 `package.json` 依赖声明与标准 ESM `import`；未借此升级依赖版本。

本目录**不含**上游的浏览器半身（`plugin-src/client`）与其设置页——
界面由 `dsh-free-ride` 自己的三页界面取代，渠道操作经上游的
`/api/channel-pack` RPC 完成（`connection.rpc.call('/api', 'channel-pack', { method, payload })`）。
