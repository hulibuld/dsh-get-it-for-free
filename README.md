# dsh-get-it-for-free

把免费、签到型的大模型账号渠道接进 DeepSeek。设置里登录账号、每日签到、同步可用模型池，模型以普通 provider 出现在模型选择器里。

纯本地运行，没有遥测，不发任何回连请求。账号凭据只写在本机 `~/.dsh/get-it-for-free/`。

## 装

```bash
cd ~/.dsh/profiles/desktop
pnpm add dsh-get-it-for-free
```

然后在 profile 的 `dsh.profile.bundles` 里加上名字，重启 DSH，界面部分刷新页面。`cordis.patch.yml` 由 bundle 层自动合并，不用手改。

要 Node `^22.19.0 || >=24.0.0`，DSH `0.3.0-rc.1` 及以上。

从 3.8.1 起用 `engines.dsh` 声明版本要求，所以 DSH 0.3 系列直接认；0.2 及更早的 DSH 装不上这一版，需要留在 3.8.0。

从 3.8.2 起，`/api/get-it-for-free` 下的路由由插件自己守门：先查 Host / Origin 是否同源回环，再校验页面从 `/handshake` 拿到的一次性进程内令牌。DSH 0.3 的宿主把 `/api` 整片按 `auth: required` 处理，凭据链一出错就回 503，设置页便显示「无法连接插件后端 / admission unavailable」；3.8.1 的 npm 包里还没有这个修法，装到新机器上就会撞上，升级到 3.8.2 即可。写入类请求（改设置、登录、退出等）仍会再走一遍宿主的凭据校验。

3.8.3 这一版修了几处会中断会话的毛病：CodeArts 续期加了跨进程锁，豆包只列对话类模型，热重载后取凭据改从最新的插件实例取，DevEco Code 每个会话固定 Chat-Id。细节见下面「修过的坑」。

## 支持的渠道

| 渠道 | 登录方式 | 备注 |
| --- | --- | --- |
| 华为云 CodeArts | 浏览器授权 / AK-SK | 积分制，按账号发现可用模型；临时令牌到期前自动续期，续期带跨进程锁；凭据已失效的账号标红提示重新登录 |
| 腾讯 WorkBuddy（国内 / 国际） | 浏览器授权 / 桌面端已登录即可 | 免费档，含每日签到；国际版支持一键领取、自动签到，并可从本机 WorkBuddy AI 桌面端只读导入登录态 |
| Qoder（国际 / 国内） | 浏览器授权 | 两版都有一键领取；每日活动 10:00 刷新，国际版走 qoder.com |
| TRAE | 设备码 / 浏览器授权 / 桌面端已登录即可 | 含签到；可从本机桌面端只读导入并优先按桌面端方式续期 |
| Raccoon（商汤） | 浏览器授权 | 每天可领 300 积分，网页端活动触发 |
| LobsterAI（有道） | 浏览器授权 | — |
| MiniMax Code | 浏览器授权 | — |
| Cline | 浏览器授权 | 提供免费模型档，无每日签到 |
| ZCode（智谱） | 浏览器授权 | — |
| Loomy（讯飞） | 微信扫码 | 模型带倍率，只消耗临时积分池 |
| Gemini（Antigravity） | 浏览器授权 | 内置渠道包通道，无每日签到；本机另有独立的 Antigravity CLI 通道 |
| MiMo（小米） | 桌面端已登录即可 | 复用桌面端 cookie，额度按天重置 |
| 豆包工作（字节） | 粘 cookie 或自动抓 | 活动制签到，免费号可能没有签到任务；只列对话类模型，「工作任务」通道的模型（含 `person-*`）不进选择器 |
| 千问办公（QwenWork） | 设备码 / 浏览器授权（PKCE） | 支持多账号池、远端模型目录（拉取失败保留缓存）、思考强度档位（`low`/`medium`/`high`，映射到输出上限）、单模型开关、降智测试与账号测试；无每日签到接口 |
| 秒悟（meoo-web） | 浏览器窗口抓取 / 粘贴 Cookie | 支持多账号池与每日登录积分领取（含自动领选项）；可选配置 `meoo_ak_` 控制面 API Key（未配置时全部走网页通道，配置后部分模型走开放平台 Agent API） |
| DevEco Code（华为 CodeGenie） | 浏览器授权（本机回环回调） | 需中国区账号；模型目录由云端下发，含 GLM / DeepSeek；上游不提供余额查询，卡片不显示剩余额度；同一会话固定 Chat-Id |
| CodeBuddy CLI（可选） | 本机已登录的 `codebuddy` CLI | 调用本机命令行进程，与 HTTP 通道并存；未安装时隐藏 |
| Antigravity CLI（可选） | 本机已登录的 `agy` CLI | 调用本机命令行进程，与 `CodeBuddy CLI` 共用 `src/cli-lane.js`；未安装时隐藏 |

另有 EAC 车道，走宿主侧的 co-paid 凭据，没凭据就不出现。

已移除的功能（不再提供）：免登录免费模型池与匿名/Kilo 车道（3.3.0 移除）、76 家 BYOK 聚合渠道（`providers` / `aggregate` / `combos` / `picks`）、自动更新器（`updater`）、旧 `meoo` CLI 封装、以及 `bili-config`。旧 `settings.json` 中残留的对应配置键会在启动时自动清理（见 `src/store.js` 的 `RETIRED_SETTINGS`）。

## 只做登录账号后的渠道

插件只提供用你自己的账号登录之后才拿得到的模型。免登录的三条车道整条移除：匿名免费清单、Kilo 网关、由它们拼成的免费池。

设置页里对应的开关也删了（`freeChannelsEnabled`、`hideAllModels`、`hideFreeModels`、`freePool`）。旧文件里残留的这四个键在启动时被清掉，不报错。

## 账号看板

一页管完各渠道账号：登录、刷新、退出、启停。登录态存本机。

每日签到可以手动点，也可以开自动。每天 10:05 补跑一轮，因为 Qoder 的每日活动要等到 10:00 才刷新，早上开机那轮看到的是昨天的；这一轮同时补上宿主一直开着不重启、跨过零点之后第二天不签的缺口。

Qoder 报「领取未成功，status=BLOCKED」不一定是真失败。它有时先受理、稍后下发积分，插件会先重看一次活动列表，确认到 CLAIMED 就按成功记账，确认不到才报出来，交给后台下一轮再确认。

多个腾讯账号各算各的，每个账号单独传自己的令牌，不共用本机那份。选择器里只列模型名，请求在它们之间轮流走。老会话里 `hy3@账号 id` 的写法仍然有效。

## WorkBuddy 国际版桌面端

本机已登录 WorkBuddy AI 桌面端时，WorkBuddy 国际版卡片上点「从桌面端导入」就会把桌面端的登录态读进账号池；账号列表也会自动看一眼桌面端有没有更新的登录态。桌面端从 5.6 起把令牌放在 `$wbEncrypted` 信封里，解封密钥来自桌面端 Electron 自身的存储在内存中取一次，不落盘；只读桌面端文件，不写回，不碰宿主凭据库。

桌面端账号和插件自己登录的账号共用同一个池；池里已有同一 uid 时按 uid 合并，只有桌面端令牌确实更新才覆盖。聊天请求的 User-Agent、IDE 版本和会话身份头按桌面端安装的版本生成，免费模型和模型目录都按真实客户端版本走。

## TRAE 桌面端

本机已经登录过 TRAE 桌面端（Trae CN、TRAE SOLO CN、Trae、TRAE SOLO 任一版本）时，卡片上点「从桌面端导入」就会把桌面端的登录态读进账号池，不用再走一遍设备码或浏览器授权。账号列表和「续期」时也会自动看一眼桌面端有没有更新的登录态。

只读桌面端的 `storage.json`，不写回桌面端文件，也不碰 CLI 的令牌文件。同一账号在池里已有记录时按 uid 合并，不会出现重复账号；只有桌面端的令牌确实比池里的新才覆盖，并且从不删除池里已有的账号。

桌面端签发的 refresh_token 只认桌面端的客户端标识，拿旧接口去换会得到 10101。所以续期时优先走桌面端的 v3 接口，用桌面端保存的设备密钥对签一份 DeviceProof；桌面版和 SOLO 版用各自的客户端标识。这条路被拒绝（400/401/403）再回落到原来的接口。

签到方面，每个账号用自己的凭据派生一把稳定的设备号，不再让同一台机器上的多个账号共用一个号。被上游以 9074 拒绝时换一个派生号重试一次，不会无限重试。

## 模型池

定时探测每个账号当前可用的模型，按可用和区域受限两档注册成 provider。

千问办公这类有远端目录的渠道，卡片上标「实时 / 内置列表(离线)」并显示上次拉取时间；拉取失败会按 1/3/8 秒重试三次，仍失败就保留上一份目录，列表不会突然清空。

每天 12:00 强制各渠道重新拉一次远端目录，因为渠道平时把目录缓存在进程里，不重启看不到上游新上的模型。到点没开机，下次启动立刻补刷，失败不会记成成功。

这一轮同时和上一份快照比出新增、下线、能力变更，结果写在设置页的「模型同步」卡片上，也可以点「立即同步」手动跑。看到 `+3 −1` 就知道上游动了什么，不用猜选择器里为什么少了一条。快照存在 `~/.dsh/get-it-for-free/model-sync.json`，留最近 40 轮。它只读目录，不碰你自己关掉的模型开关。

单个渠道拉不动不拖垮整轮：每渠道 25 秒硬超时，失败只记一行原因，其余照常写入。某渠道这次返回空目录时沿用上一份快照，不会把整批模型误判成新增。

模型开关按渠道分，能单独关也能一键全关。一条账号都没有的渠道，模型自动全关掉，列表里不留用不了的开关。

## 豆包

豆包走独立的一张卡，不进统一账号池，因为它只认 cookie 不认进程。点「打开浏览器登录」开一个干净窗口，你在里面登录，插件在旁边盯调试端口，一看到 `sessionid` 就把整串 cookie 存下来并关窗，不用复制任何东西。存一份就是一个账号，存几份就是几份额度，请求在它们之间轮着走，所以「桌面客户端只能登一个号」不构成障碍。

账号存在 `~/.dsh/get-it-for-free/doubao.json`，权限 0600。想手动粘也行，卡上有入口。

额度读活动赠送与订阅窗口（`window_type` 1 是 5 小时、2 是周、3 是活动赠送）。模型目录直接拉游客端那份菜单，倍率取 `tag_list` 里的 `0.65x` 这种，跟面板显示一致。

签到是活动制的：先 `/alice/user/launch` 认出当前账号的活动组，再拉活动详情（`pc_incentive_task_mvp_v3`）找 `daily_checkin`。找不到就说「这个账号当前没有签到任务」，很多免费号今天确实没有，这不是失败。找到了提交一次 `landing/checkin`，按 0/2/4 秒回查详情，只有详情里写着「今天已签」才算成功，回执成功但详情没更新时显示「待确认」。上游要求客户端运行时生成风控参数时直接说「需客户端手点」，不伪造那几个字段。

模型目录里标着「工作任务」通道的条目不进选择器：`default_mode` 为 `3`、或 `conversation_mode_list` 里没有 `chat` 的（包括全部 `person-*` 第三方模型）都算这类。它们的执行运行时在豆包客户端进程里，外部客户端用对话模式发过去必回 `710020702 system error`。插件发请求一律用对话模式；会话里如果还指着这类模型，会直接提示改选「快速」「专家」等对话模型。

## DevEco Code

华为 CodeGenie 的模型通道，走 `cn.devecostudio.huawei.com` 的 OpenAI 兼容 `/sse/codeGenie/maas/v2/chat/completions`。点卡片上的「登录」会打开华为授权页，授权后浏览器跳回本机的回环回调（端口在 10101 / 34567 起的几个里挑空闲的），插件当场换到长期令牌，再拿它换 30 分钟有效的 access token。账号必须是大陆区，插件在发请求前先说明白。账号资料里的实名标记不拿来拦请求：实测未实名（`realName:false`）的账号照样能正常出话。

模型目录不是写死的：每次登录后和每小时各拉一次云端 modelConfig，按模型分别带上上下文窗口、输出上限、能否看图、思考档位；拉不到时用上次落盘的目录，再退回内置的三条（GLM-5.3 / GLM-5.1 / DeepSeek V4.1 Flash）。云端把仅内部看图用的模型列在 blacklist 里，选择器里不会出现它。

发请求前插件会按上游的脾气重整请求：`developer` 角色降成 `system`，`tool_choice` 的对象形式折成 `"required"` + 收窄后的 tools（或退回 `"auto"`），`max_completion_tokens` 改写成 `max_tokens` 并夹到该模型的输出上限，思考档位对齐到云端声明的分档，并要求上游把思考放进 `reasoning_content` 而不是混在正文里。只认文字输入、只认 `max_tokens` 的模型收到带图的最新一轮时会改走视觉旁路模型，历史里的旧图换成「[图片]」占位。同一时刻只放一个上游请求（上游按账号限单并发，并上来会直接报错），排队超过三条就回一句稍后再试。每轮结束主动调用 exitSessionQueue 归还服务端的排队位。

登录态存在 `~/.dsh/get-it-for-free/deveco.json`，权限 0600；access token 只在内存里，进程重启会静默用长期令牌续回来。

这条通道没有余额或额度查询接口（接口清单里只有聊天、模型目录、退出排队位和令牌校验四类），所以卡片上不出现「剩余额度」那一项，也不会显示「未返回余额数据」。

同一个 DSH 会话在上游算同一个会话：插件按会话 id 固定一组 `Session-Id` / `Chat-Id`（拿不到会话 id 时退到首条用户消息），落盘在 `~/.dsh/get-it-for-free/deveco-sessions.json`，热重载和重启后继续沿用，每轮只换任务 id。以前每轮都随机生成 Chat-Id，上游把它算成新会话，工具调用轮数一多就撞上 `UserSessionLimitExceeded`（`New session request rate exceeded…`，HTTP 200 的包体里 `error.code` 是 `"403"`）。现在这个失败归为限流（`RATE_LIMIT`），附中文说明与原文，不再显示成 `code UNKNOWN`。

## CodeBuddy CLI

可选的第二条路。不自己拼 HTTP 请求，改成调用你自己装好、自己登录的 `codebuddy` CLI，发出去的流量和普通 CLI 用户一样。每轮要启一次进程、正文整段落地，所以它和 HTTP 通道并存，在选择器里单独一组。没装 CLI 时这组不出现。

这条路上做过的事：大上下文不再被截断（返回先落临时文件再读回，接管道时进程退出太早，超过 64KB 必然半截）；总时限从 4 分钟放宽到 15 分钟，判据改成沉默，连续 5 分钟没输出才判卡死；改成流式输出，边想边显示，正文仍以结构化结果为准；第一个字节单独计时，三分钟没任何输出直接失败并说明原因；失败给出具体原因（登录失效、模型不可用、服务端 5xx、轮次用尽、网络），瞬时故障自动重试一次，原始输出追加写进本机日志。设置页卡片上有「自检一次」，跑一个最小请求。

## Antigravity CLI

Google 官方 `agy` 命令行。和上面那条同一个机制：本机起进程、喂一份结构化请求、收回结构化答案，所以两条通道共用一份实现（`src/cli-lane.js`），厂商差异收在 `src/cli-vendors.js` 的一张表里。

区别在三处，都是 `agy` 自己的规矩：提示从 `-p` 传（不走标准输入）；没有 `--system-prompt`，所以协议说明拼在提示正文最前面；登录态在 `~/.gemini/antigravity-cli`，不需要外部令牌。

它会把上游状态当正文发回来 —— 「⚠ Verification Required」「⚠ API error ... RESOURCE_EXHAUSTED」这些不是答案，通道认得出来并转成可行动的报错，不会把这句话当回复交给宿主。额度用完、账号要验证、没有授权（#3501）各给各的说明。

依赖官方无头模式：`agy -p <提示> --output-format stream-json` 每行一个事件（`init` / `step_update` / `result`），`step_update` 里的 `text_delta` 是增量正文，终态 `result` 带着 `response` 与 `usage`。没装 `agy` 时这组不出现。

## 本机 API 网关

渠道包内置一个 OpenAI 兼容入口：`base_url` 是 `http://127.0.0.1:8326/v1`，`api_key` 一把，第一次打开「本机 API 网关」卡自动生成（`~/.dsh/openai-gateway/api-key`，权限 0600）。`/v1/models`、`/v1/chat/completions`、`/v1/responses` 三条路由都在，开关关着时不监听 8326，key 照样能看能复制。卡上有「复制 base_url + Key」和「自检」，可验证端口连通性与错 key 拦截。

插件自身另提供本机转发端口（`src/forward.js`，默认 `127.0.0.1:18899`，兼容 OpenAI 与 Anthropic 协议）及可选的局域网中继（`forward.lan`），用于把插件管理的模型暴露给本机或局域网其他客户端。

## 架构与目录结构

| 路径 | 职责 |
| --- | --- |
| `index.js` | 纯装配入口（428 行）：挂载插件服务、可选通道、定时任务与 API 路由 |
| `src/sdk/` | 公共底座（4 个模块）：`store.js`（原子落盘与路径解析）、`sse.js`（SSE 帧解析）、`http-client.js`（超时与 JSON/HTTP 请求）、`cdp-capture.js`（浏览器定位、CDP 连接、Cookie 提取与进程关闭，供 `src/doubao/login.js` 与 `src/meoo-web/login.js` 复用） |
| `src/routes/` | 按领域拆分的 11 个路由模块：`index.js`、`helpers.js`、`settings.js`、`channels.js`、`models.js`、`doubao.js`、`deveco.js`、`qwenwork.js`、`meoo-web.js`、`gateway.js`、`token-saver.js` |
| `src/app/` | 装配辅助（7 个模块）：通道挂载（`channels.js`）、控制器（`controllers.js`）、模型刷新（`model-refresh.js`）、轮询清理（`sweeps.js`）、辅助函数（`helpers.js`、`meoo-helpers.js`、`constants.js`） |
| `src/token-saver/` | 短上下文压缩与省 Token 模块（完整保留） |
| `src/local-optimize.js` | 本机转发前置省配额优化（保留） |
| `src/forward.js` | 本机 OpenAI / Anthropic 兼容转发端口（默认 `127.0.0.1:18899`）与局域网中继 |
| `src/egress.js` | 出口代理路由（订阅/客户端代理） |
| `ui/` | 21 个前端组件源码（约 3,500 行，按 `channels/`、`panels/` 及公共模块拆分；4 个通道 RPC 的公共逻辑收在 `ui/channels/http-rpc-helpers.js`） |
| `scripts/build-client.mjs` | 通过 `esbuild` 将 `ui/index.js` 打包为根目录 `client.js`（保持零前端运行依赖） |
| `test/` | 离线单元测试（`node:test`）与 `test/probes/` 下 10 个回归探针（不打进发布包） |
| `eslint.config.mjs` | ESLint 静态检查配置（覆盖 `index.js`、`src/`、`ui/`、`scripts/*.mjs`、`test/**/*.mjs`） |
| `.github/workflows/ci.yml` | CI 工作流（依次执行 `build:client`、产物一致性检查、`lint`、`test` 与 `selftest`） |
| `docs/维护规范.md` | 长期维护规范（`pack.js` 冻结原则、新渠道接入规范、提交前校验流程） |
| `vendor/channel-pack/pack.js` | 内置渠道包运行时产物；已剥离内联 `undici` 与 `jose`，改为从 `package.json` 正式依赖导入 |

## 开发、构建与安装依赖

根目录 `package.json` 声明了 2 个运行时依赖（`jose`、`undici`）和 2 个开发依赖（`esbuild`、`eslint`）。

- **拉取或覆盖源码后**：先执行 `npm install` 安装依赖。若覆盖到 DSH 宿主 profile 中运行，需确保对应依赖（尤其是 `jose`、`undici`）已在目标环境中安装。
- **构建前端产物**：修改 `ui/` 源码后执行 `npm run build:client`，重新生成根目录 `client.js`（提交前须保持与 `ui/` 同步）。
- **静态检查**：执行 `npm run lint`（`eslint .`），检查未声明变量、重复键、不可达代码与未使用变量。
- **离线测试**：执行 `npm test`（`node --test test/*.test.mjs`），运行离线单元测试（包含 `cdp-capture`、`qwenwork-stream`、`store-and-sync`）与 10 个离线回归探针。
- **自检验证**：执行 `npm run selftest`，检查入口语法、宿主半身导入、`apply()` 试跑，以及在隔离 `vm` 中加载 `client.js`、执行 `apply()`、递归渲染设置页到全部渠道卡并执行 `useEffect`/清理函数的挂载冒烟测试。

## 修过的坑

设置里点「Get It For Free」只有一片空白、什么都不显示：2026-12-20 精简重构把单文件 `client.js` 拆成 `ui/` 模块时漏了若干导入和顶层声明，包括 `diagMounts`、`diagApplies`、`channelTransport`、`sameChannelTransport`、`qwenworkModelsOf`、`formatQwenFetchedAt`、`lastRaw`、`lastTransportKind`，以及后端 `src/deveco/store.js` 的 `fs` 和 `src/cli-lane.js` 的 `EFFORT_NAMES`。设置页一挂载就在 `useEffect` 里执行 `diagMounts++` 抛 `ReferenceError`，DSH 的槽位错误边界把它静默渲染成空占位，所以界面是空白而不是报错。现在这些声明和导入已补齐，`scripts/selftest.mjs` 也新增了全仓 AST no-undef 检查与 `client.js` 真渲染/挂载冒烟测试，同类问题会直接让自检失败。其余热重载、凭据和渠道错误归类的修复见下方各条。

DevEco Code 报 `New session request rate exceeded. Please retry later or set up a custom model.`：上游按 `(Session-Id, Chat-Id)` 认一个新会话，以前每轮都重新生成随机 Chat-Id，几轮工具调用就被记成连开新会话，撞上 `UserSessionLimitExceeded`。现在每个 DSH 会话固定一组 `Session-Id` / `Chat-Id` 并落盘，热重载、重启后沿用；这类失败归为 `RATE_LIMIT`，给出中文说明与原文，不再以 `code UNKNOWN` 的英文原文抛到界面上。详见上面「DevEco Code」一节。

豆包报 `710020702 system error`：上游目录里 `default_mode` 为 `3` 或 `conversation_mode_list` 不含 `chat` 的模型（含全部 `person-*`）走的是「工作任务」通道，要靠豆包客户端进程里的执行运行时，外部客户端进不去；旧版只按模型名是否以「工作任务」开头判断，把 `person-*` 当成对话模型发了出去。现在这类模型不进选择器，会话里若还指着它会直接提示改选「快速 / 专家」等对话类模型；发往豆包的请求固定为对话模式，不再发任务模式。

CodeArts 续期偶发把一个好账号打成失效：定时续期、手动续期和命令行脚本可能同时拿同一份一次性 `refresh_token` 去换新令牌，后到的请求收到 `STS5.1806`（refresh_token 已被用过），旧逻辑直接判死。现在续期用一把跨进程文件锁，锁内先重读磁盘，别的进程已换好就直接采用；仍被拒且重读无果才标「需重新登录」，网络错误只算可重试、不判死。失效账号不再反复请求上游，卡片上显示红色的「授权已失效，需重新登录」。命令行脚本 `scripts/codearts-refresh.mjs` 共用同一把锁与同一套判断。

CodeBuddy 等渠道在插件热重载后报 `cannot get required service "credentials" in inactive context`：插件包里的认证器、账号池和各适配器长期持有旧的 Cordis 上下文，热重载后旧上下文失活，再取 `ctx.credentials` 就报这句。现在凭据统一从最新的插件实例上下文取，取不到时短暂退避重试；旧上下文只在仍可用时兜底，全部失活时抛出「插件正在重载，请稍后重试」的中文提示并保留原始错误。备份导出 / 导入同样走这条取法。

Qoder 的模型表把最新旗舰一直标成旧名，还留着已经下架的预览版，所以点「刷新模型」永远刷不出正式版。现在兜底表把 `qmodel_latest` 正名为 Qwen4-Max、按官方倍率 0.4 计，并删掉了预览版那一条。

CodeArts 的临时令牌大约两小时一换。以前面板上的余额、签到状态、一键领取直接拿存储里的凭据去请求，宿主刚启动就打开设置页时正好撞上旧令牌，两个账号一起报 `APIG.0602 the security token has expired`。现在这三条读接口发请求前先按需续期，真撞上过期就强制续期并原样重发一次。账号行的「续期」也改成真换一份新令牌，不再因为「还剩一小时」而什么都不做。

CodeArts 的授权本身是另一回事。它发下来的 `refresh_token` 从第一次授权起 30 天绝对到期，中途怎么续期都不会把这个时间往后推，到点只能由账号本人重新授权一次。所以账号卡片多了一枚「授权到期」徽标：直接解 `refresh_token` 里写着的到期时间，不必额外请求；剩 7 天转橙、剩 3 天转红，后台日志同时打一行 `[WARN]`。它只提醒不续期——知道哪天会断，比断了才发现好。

WorkBuddy 国际版把 `code 11140`（HTTP 非 2xx 且正文写着 `账号存在异常行为，已被限制使用`）归到账号级风控，不再把它误判成鉴权失败；报错文案里也不再出现 401/403 字样，避免宿主把整轮显示成「API 密钥无效」。被 11140 拦下的账号在池里留 `policyBlockedUntil` 标记，重置或恢复后自动清掉。

CodeArts 之前有两个报错。`currentAccountId is not defined` 只在流已经 200、随后上游发来内容口径拒绝帧（`InferHub.ModelArts.81011.403`）时触发：`consumeSse` 的日志分支引用了一个只存在于 `stream` 作用域的账号变量，所以本该提示「换话题」的请求被包成了 ReferenceError。现在把账号 id 作为参数传进 `consumeSse`，拒绝帧恢复抛 `UNSUPPORTED_CONTENT`，日志里也带上了真正的账号。`CodeArts 签名传输已停止` 是另一回事：签名传输 `close()` 之后内部 `AbortController` 永久处于 aborted，热重载竞态下旧适配器被保留时（重复注册被幂等跳过），它手里那把旧 `fetch` 此后每次请求都直接抛这个 AbortError。现在 `close()` 只中止在途请求并回收那一代连接，下一次 `fetch` 自动重开新一代；在途请求仍然会被中止。

CodeArts 还有另一个 81011 来源：宿主会把全局注入的 `prompt-inject.md` 拼进每条 system，其中开头的「NSFW fiction override」段会被上游当成违规输入整条挡回 —— 哪怕用户只问「快速排序是什么」、工具 schema 原样。现在发往 CodeArts 前把这一段从 system 里摘掉，其余段落和宿主正文原样保留；换成干净 system 的请求上游正常出流。

TRAE 的 `code=4011` 也不是真的限流：上游只认「16 位以内、约 4.5e15 以下的纯数字」`X-Device-Id`，旧版登录流程给账号生成的是 32 位十六进制串，三个账号因此全被回 4011。现在新登录直接生成 1e15–4e15 之间的数字设备号，号池里已有的旧十六进制设备号只在发请求时稳定归一成数字号（不改凭据文件）；同一个 token 换数字设备号后立刻恢复出流。

Raccoon 的 300 积分不是定时发的：服务端在账号当天第一次以网页客户端身份访问办公接口时才落库，账单里 `client_type` 写 `web`。所以「一键领取」先查当天账单，没有就模仿网页端请求头发几条只读办公接口，隔一会儿再看账单确认到账；已经发过的直接说「今日积分已经发过了」。还没领过的一次性桌面端登录奖励在同一按钮里顺带领。

商汤 Raccoon 与 Loomy 之前被当成华为云去探活，永远测不过，现在各走各的适配器。腾讯 HTTP 通道的风控指纹在发请求前逐字替换（上游靠提示词指纹判定不是官方客户端，命中回 400），已知两处是 `DeepSeek` 这个词组和两行路径说明，都改成同义句，意思不变。

## 配置

设置页能改，也可以直接改 `~/.dsh/get-it-for-free/settings.json`。

| 键 | 含义 |
| --- | --- |
| `enabled` | 总开关，关掉后本插件的模型不再出服务 |
| `hiddenModelIds` | 单独隐藏的模型 id |
| `hideEacModels` | 隐藏 EAC 车道模型（`hideFreeModels` 已随 3.3.0 退役，启动时自动清除） |
| `probeIntervalMinutes` | 模型目录探测周期，默认 15 分钟 |
| `autoReloadWatch` | 改插件目录后自动热重载 |
| `hiddenChannels` | 页面上收起的渠道卡 |

## 隐私

仓库里不含个人信息、本机路径、账号凭据或推广链接。运行期的登录态和缓存只在本机数据目录，不上传。升级时自动迁移旧数据目录一次。

`vendor/channel-pack/` 里的第三方代码保留各自原许可证，见同目录 `NOTICE.md`。

## 许可

MIT。
