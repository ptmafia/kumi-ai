# Kumi 自定义应用 vs Ptengine Custom App：调研与迁移方案（2026-11-21）

> 用途：评估「把 Kumi 的自定义应用改成 Ptengine 那个版本」怎么做。只读调研，未改代码。
>
> **依据**：全部来自本地源码（2026-11-21 checkout）。本地没有源码的部分在 §1.2.8 写明「未读到」，没有靠猜。
>
> **出处简写**（行号以本地 checkout 为准）：
>
> | 简写 | 路径 | 备注 |
> |---|---|---|
> | `KUMI/` | `/Users/nathan/Downloads/kumi-plan/`（分支 `feat/plan-and-assets`） | 自定义应用的代码与 main 没有分叉 |
> | `FB/` | `~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src/` | `views/apps` 最近一次提交 `3850d789`（11-18） |
> | `BE/` | `~/Documents/Ptmind/Ptengine/backend/src/components/custom-app/` | 最近一次提交 `d442b02a9`（11-06），分支 `feat/mcp-asset` |
> | `IAM/` | `~/Documents/Ptmind/Ptengine/iam-service/` | `a7b075b3`（11-03） |
> | `SDK/` | `frontend-base/node_modules/.pnpm/@ptengine+app-sdk@2.11.0/node_modules/@ptengine/app-sdk/` | 前端实际用的版本。本地 `~/Documents/Ptmind/Ptengine/app-sdk` 仓库停在 2.5.0，已过时 |
> | `STARTER/` | `~/Documents/Ptmind/Ptengine/app-starter/` | `ptx` CLI 内联在里面 |
> | `PROTO/` | `~/Documents/Ptmind/research/platform-service/` | 部署平台的研究原型（09-14）。正式的 `custom-app-platform` 仓库本地没有 |
> | `SKILL` | `~/.claude/skills/ptengine-custom-app/SKILL.md` | 规格参考。与源码不一致的地方以源码为准，见 §1.2.9 |

---

## 0. 结论速览

- **两边各是什么**
  - **Kumi 自定义应用**：用户说一句话，Kumi 的 Agent 在执行沙箱里写一个 Vite 静态站，用 `publish_app` 发到 Kumi 自己的 Workers for Platforms。页面通过 MCP Apps 协议加 `kumi/invoke` 扩展，以使用者身份调 Kumi 的能力：数据表、资产、本体、系统集成、Agent。应用还能把 `tools.js` 作为工具交给 Agent 用。
  - **Ptengine Custom App**：开发者（或灰度中的 App Builder）按 starter 写一个 zip，里面是前端静态包，加上可选的 `_backend/` Worker。上传后由 Ptengine 的平台服务发布：每个应用一个子域，后端有 D1 / KV / 出网白名单 / 密钥。页面通过 `window.PtApp` 调 Ptengine 的取数（`data.query`）、资产和热图。还有工作区管理员授权、商店（投稿、审核、安装、fork）和定时任务。
- **关键差异**
  - Kumi 应用的「后端」是 Kumi 本身：能力都在 Kumi 进程里，应用没有自己的服务端代码，`backend` 字段被硬拒（`KUMI/server/engine/apps/manifest.ts:85,101-102`）。Ptengine 应用可以带自己的 Worker 后端，它是一个真正的应用平台。
  - Kumi 的长处在 AI：Agent 生成、调 Agent、调本体动作且必经确认、应用工具交给 Agent、会话里内联界面。Ptengine 的长处在平台与运维：D1/KV、出网控制、密钥与配置、九步发布流水线、管理员授权、商店审核、按计划运行的任务。
  - 两边各有一套 AI 生成应用的路子。Ptengine 已经有 App Builder（`BE/builder/*`，经 AI Gateway 调 Claude），并且给「外部生成器」留好了服务到服务的内部契约 `api/custom-app/internal/builder/{apps,publish,deploy,preview-token}`（`BE/builder/builder-internal.controller.ts:42-58`）。
- **推荐**：选项 (c)，「Kumi 做 Ptengine Custom App 的 AI 搭建端和能力提供方」。
  - 应用的格式、运行、托管、授权、商店全部采用 Ptengine 的。Kumi 不再自己跑一套自定义应用的运行时。
  - Kumi 保留并提供它独有的东西：Agent 生成与迭代应用、本体口径与动作、调 Agent。提供方式是应用后端带着 Ptengine App Token 调 Kumi 的 headless 接口，Kumi 用 JWKS 验签（§4.2）。
  - Kumi 自己的界面里用一个轻量的 PtApp 宿主打开这些应用（§3 选项 a-lite），调用全部经 Ptengine 代理转发。
  - 工作量约 **4–5 周**（1 人），前提是 Ptengine 代理与账号打通先就绪。账号打通现在 Kumi 里还没有代码（§4.1 第 0 步）。
- **要问 Ptengine 团队的**：§4.6 一共 14 个问题。最关键的四个：
  1. Kumi 走哪条发布通道：用户会话、builder 内部契约，还是 deploy token。
  2. Kumi 工作空间与 Ptengine profile / 用户怎么对应。
  3. App Token 能不能给 Kumi 验（JWKS、`aud`）。
  4. 进程内限流（并发 6、jti 账本）的多副本问题。

---

## 1. 两边各自是什么

### 1.1 Kumi 自定义应用

#### 1.1.1 开发方式：Agent 生成，人不写代码

- **入口**：「全部应用 → 新建应用」。先查前置条件 `GET /api/apps/create/readiness`，然后回到首页发起一个带 `build: { kind: "app" }` 的会话，由 Kumi 来做（`KUMI/docs/APPS.md:30`）。「接着改」用同一个对话框，可以带附件和 @ 资产（`APPS.md:32`）。资产库里的 HTML 资产可以「发布为应用」，成为没有权限的纯展示应用（`APPS.md:30`）。
- **生成者**：内置技能 `app-creator`（`KUMI/server/engine/builtin-skills/app-creator/SKILL.md`，369 行），加上 `publish_app` / `preview_app` / `open_app_project` 工具。这些只在 Agent 开了「能做应用」（`appCreator`，会一并打开执行沙箱）、平台开了执行服务、工作空间开了应用发布时才给（`APPS.md:34`）。改已有应用时必须先用 `open_app_project` 恢复源码（`KUMI/server/engine/build-modes.ts:68-69`）。
- **模板**：`app-creator/templates/vite-ts/`，带 `src/kumi-sdk.js`（415 行，零依赖 ESM）、`kumi-sdk.d.ts`、`kumi-theme.css`、`kumi-app.json`。多页构建：`index.html` 加上工具的 `ui.entry`（`APPS.md:36`）。
- **manifest `kumi-app.json`**（`KUMI/server/engine/apps/manifest.ts:66-97`）：
  - `manifestVersion: 2`、`name`、`description`、`icon`、`entry`
  - `agents`：Agent 插槽
  - `permissions`：权限，最多 50 项
  - `tools`：最多 20 个，带 `effect`、`approval`、`ui`、`visibility`、`preview`
  - `network`：工具出网白名单，最多 20 个主机
  - `tables`：数据表声明
  - `ontology {use, actions, segments}`
  - **`backend` 只能是 null**（`:85`，`:101-102` 会硬拒）
- **发布前检查**：`undeclaredScopesInCode` 扫描构建产物里实际会加载的文件，发现用到了却没申请的权限就直接拒发（`manifest.ts:214-235`）。
- **预览**：在执行沙箱里起 dev server，经桥接 Worker 预览。用 `kpv1.` HMAC 预览凭据换 15 分钟预览令牌，与发布后走同一条能力管线；预览数据用 `preview:<hash>`，与线上隔离（`APPS.md:121-137`）。

#### 1.1.2 运行形态

- **前端**
  - 每个应用是 dispatch namespace 里的一个用户 Worker，只含静态资源。脚本名是 `a-<工作空间短哈希>-<名>`，商店快照是 `s-<12hex>`（`KUMI/sandbox/cloudflare-dispatch/worker.js:16-20`）。
  - 上传用 WfP 的 assets-upload-session 三步走（`KUMI/server/engine/cloudflare-publish.ts:189-257`）。
  - 子域形式下一个应用一个源；路径形式下所有应用共用一个源（`APPS.md:256`）。
- **「后端」**：没有应用自己的后端。所有能力都在 Kumi 进程里，经 `POST /api/apps/:ref/invoke` 进能力管线（`KUMI/server/engine/apps/capabilities.ts`，`registerCapability` 在 `:54`）。
- **工具代码（唯一的服务端代码）**
  - `tools.js` 和 Kumi 的包装器作为同一个 WfP 脚本的两个模块上传（`cloudflare-publish.ts:247-255`）。
  - 调用链：Kumi 用 HMAC 签名（`KUMI/server/engine/apps/tool-sign.ts`，覆盖时间戳、脚本名、路径、白名单、正文哈希，时间窗 5 分钟）→ 分发 Worker 验签（`worker.js:45-67,91-98`）→ 按次把白名单交给 outbound Worker（`KUMI/sandbox/cloudflare-dispatch/outbound.js`，精确主机名，不跟随重定向）。
  - 工具回调 Kumi 时用一次性应用令牌：`app_…`，库里只存 sha256，TTL = 超时 + 30 秒，调用结束即作废（`KUMI/server/engine/apps/tokens.ts`；`app-tools.ts:9,43`）。
- **数据存储**
  - 应用数据：`asset_tables` + `table_rows`（数据表与键值），每个应用每个工作空间 20 MB，每表 5 万行（`APPS.md:168-182`）。
  - 构建产物与源码快照：按 sha 存在统一对象存储（`KUMI/server/blobs/store.ts:1-6`，fs 或 S3/R2）。
  - 元数据：`asset_apps`（`id, nameKey, scriptName, data`），见 `KUMI/server/db/entities.ts:893-896`。
  - 安装：`app_installs`（`entities.ts:484-501,1998-2018`）。
  - 商店：`store_listings`（`:503-520,2022-2045`）。
  - 令牌：`AppTokens`。

#### 1.1.3 宿主接口（应用能调什么）

- **协议**：MCP Apps（规范 2026-01-26，JSON-RPC over postMessage），宿主是 `KUMI/src/features/ui-host/host.ts`。Kumi 自己的能力走扩展方法 `kumi/invoke` 和 `kumi/notifications/chunk`，扩展名 `ai.kumi/app`（`KUMI/.../templates/vite-ts/src/kumi-sdk.js:2,33-34,304`；`APPS.md:66-70`）。
- **iframe sandbox**：`allow-scripts allow-same-origin allow-forms allow-popups allow-downloads`（`KUMI/src/components/AppFrame.tsx:112`）。
- **SDK 面**（`APPS.md:61-65`）：
  - `user.get`、`data.user/shared.*`（键值）
  - `tables.*`：insert / insertMany / get / update / delete / query / count / aggregate
  - `assets.list/search/read/query/file/save`
  - `ontology.describe/query/metric/resolve/action`
  - `integrations.call`
  - `agents.chat`（流式）、`invoke`
  - 会话相关：`toolInput / onToolResult / callTool / sendMessage / updateModelContext / requestDisplayMode / openLink / onTeardown`
  - 标准页头 `pageHeader`
- **权限**（`manifest.ts:13-17,175-202`；`APPS.md:76-91`）：
  - 固定权限：`user.read`、`data.user`、`data.shared`、`assets.read`、`assets.write`
  - 带参数的权限：`agents.chat:<插槽>`、`integrations.call:<集成>`、`ontology.read:<本体>`、`ontology.action:<动作>`
  - 应用权限永远 ⊆ 使用者本人的权限。新版本多申请的权限，在使用者确认之前不生效。
  - 写操作（本体动作、集成写动作、调本应用的写工具）必经确认卡（`APPS.md:95,164`）。
- **每次调用的检查链**：应用可用 → 已安装 → 授权 ∩ manifest → 速率 → 以使用者身份执行 → 审计 `app.invoke`（`APPS.md:91`）。速率是每应用每用户每分钟 120 次，计数在数据库里，跨节点共享（`capabilities.ts:60-66`）。
  - 注：`APPS.md:271` 还写着「按实例计数」，文档过时了。

#### 1.1.4 发布与分发

- **按地址标识发布与更新**：`planAppPublish`（`cloudflare-publish.ts:536`）。每次发布把构建产物 zip 和源码快照存起来，供回滚、商店和恢复源码用（`APPS.md:40-47`）。
- **版本与回滚**：回滚是把旧版重新发成新版本（`rollbackApp`，`cloudflare-publish.ts:739`）。停用就是换成墓碑脚本（`:260-276`）。
- **可见范围**：复用资产分享，可选私有、工作空间、指定的人（`APPS.md:113`）。每个人各自安装（`app_installs`）。
- **应用商店**（`KUMI/server/engine/apps/store.ts:1-29`）：
  - 平台管理员把某个版本上架成快照，重新发布成独立脚本 `s-…`。快照 zip 存在对象存储，工作空间是 `__store__`。
    - 注释里还写着 `DATA_DIR/artifacts/__store__`，但实际走 `storeAssetBytes`，也就是统一对象存储。
  - 任何工作空间都能安装商店应用。没有投稿和审核流程，只有管理员上架。

#### 1.1.5 安全模型

- **宿主侧**：只处理来自当前 iframe、origin 等于发布地址的消息，参数用 zod 校验，每视图每分钟 120 次（`APPS.md:70`）。应用自己拿不到任何凭据（`APPS.md:125`）。
- **工具代码出网**：精确白名单，由 outbound Worker 强制。浏览器访问应用时白名单为空（`outbound.js`；`APPS.md:239`）。
- **预览页**：加 `connect-src 'self'`（`APPS.md:131`）。
- **公开地址**：知道地址的人都能打开页面本身，但能力只在被 Kumi 嵌入时可用（`APPS.md:116,150`）。

#### 1.1.6 多租户与计费

- 隔离：数据按工作空间和使用者分，用户 Worker 按应用分。
- 容量：`APP_DATA_MAX_BYTES` 和 `APP_TABLE_MAX_ROWS`，套餐值更小时按套餐（`APPS.md:175`）。
- 发布：需要平台配了 WfP，并且工作空间打开了「应用发布」开关。
- 没有按应用单独计费。

#### 1.1.7 规模现状

本地 3008 库（`kumi_local`）有 21 个 `asset_apps`、1 个 `store_listings`、22 个 `app_installs`，都是走查和试用数据。系统还没上线。

---

### 1.2 Ptengine Custom App

#### 1.2.1 开发方式：开发者手写 + 打包上传；另有灰度中的 AI 生成（App Builder）

- **手写**
  - 从 `ptengine-app-starter` 的 `v3.*` tag 起步，目录是 `web/` + `backend/` + `shared/api.ts`（`SKILL:34-48`）。
  - CLI 是 `STARTER/scripts/ptx.mjs` 里的 `ptx`，命令有 `dev`（vite + wrangler dev + 本地签发真实的 Ed25519 令牌）、`build`、`package`、`deploy [--publish --stream]`、`doctor`（`STARTER/scripts/ptx.mjs:1-45`）。
  - `deploy` 用每个应用一个、可撤销的 deploy token：`PTENGINE_TOKEN`、`PTENGINE_APP_ID`、`PTENGINE_API_BASE`（`STARTER/scripts/ptx-deploy.mjs:11-25`）。
  - 打包规则：zip 根部放 `manifest.json` 和入口 HTML，后端代码放在 `_backend/`（`STARTER/scripts/ptx-package.mjs:4-14,150`）。
- **App Builder（AI 生成）**
  - 由 builder-service 经 AI Gateway 调 Claude。
  - 浏览器拿一个 1 小时的 `builder-client` HS256 令牌（`BE/builder/builder-token.ts`；`builder-token.controller.ts:18-52`）。
  - builder-service 回调 backend 的内部端点时带 HS256 服务断言：头 `x-pt-builder-assertion`，`iss` 是 `builder-service`，必带 `wid/userId/sessionId/jti`；jti 账本在进程内（`BE/builder/builder-assertion.guard.ts:1-40`）。
  - 内部端点（`BE/builder/builder-internal.controller.ts:42-58,77,99,160,198,225`）：
    - `apps`：在 iam 建占位应用
    - `publish`：交包成为草稿版本
    - `deploy`：把指定版本发布上线
    - `notify-channels` / `scheduled-jobs`：只读核对
    - `preview-token`
  - 准入是一份灰度名单 `CUSTOM_APP_BUILDER_PROFILE_IDS`，失败闭合；生产上是空的（`BE/builder/builder-entitlement.ts`）。
  - builder-service 的源码本地没有。

#### 1.2.2 运行形态

- **前端**
  - v2 每个应用一个子域：`https://<slug>.app.ptengine.ai/v/<versionId>/index.html`（`FB/views/apps/manage/appOrigin.ts`）。
  - v1 是共享的 `apps.ptengine.ai` 加 R2 key，2026-09-29 起所有上传都走 v2 平台通道（`FB/custom-app-frame/protocol.ts:92-96`）。
  - iframe sandbox 是 `allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals`，故意不给 `allow-top-navigation`（`FB/views/apps/host/AppHostPage.tsx:111-120`，已核对）。
  - 不设 CSP（`backend/src/config/custom-app.ts:28`）。
- **后端（可选，`schemaVersion: 2`）**
  - 是 WfP 的用户 Worker：namespace 是 `ptengine-tenant` 或 `ptengine-official`，脚本名 `app-<appId>`；outbound Worker 是 `pt-app-outbound`（`PROTO/edge-worker/wrangler.jsonc`；`PROTO/src/deploy.js:151-170`）。
  - 绑定（`PROTO/src/deploy.js:455-513`）：
    - `DB`（D1）、`KV`
    - `FILES`（R2，只给官方应用）
    - `PT_APP`
    - `PT_JWKS_URL / PT_TOKEN_ISS / PT_TOKEN_AUD`
    - 密钥
    - 服务绑定 `PT_GATEWAY`
  - 入口必须是 `@ptengine/app-backend` 的 `createApp({routes, publicRoutes})`，`ctx` 上有 `auth`、`workspaceId`、`db`、`kv`、`pt.query/asset/ai`、`fetch`、`secrets/vars`、`log`（`SKILL:127-140`）。
  - 不支持 Durable Objects、Queues、Cron Triggers、`connect()`（`SKILL:134-136`）。
- **数据存储**
  - 应用元数据在 iam：
    - `lpx_custom_app`（`IAM/src/v2/handlers/custom_app/custom-app-row.ts:4-49`）
    - `lpx_custom_app_version`
    - `lpx_custom_app_consent`，主键 `(app_id, profile_id)`
  - 应用同时是资产：`pacl_asset_type 'custom_app'`，用 ACL 分享。
  - 商店与预览表在 backend 里：
    - `custom_app_store_listing / tag / install / listing_audience`（`BE/store/store.entity.ts:13-315`）
    - `custom_app_store_submission`（`BE/store/submission.entity.ts:67-159`）
    - `custom_app_preview_link`（`BE/preview/preview-link.entity.ts:31-73`）
  - 包存 R2；应用自己的数据存 D1 / KV。

#### 1.2.3 宿主接口：`window.PtApp`

- **协议**
  - channel 是 `pt-app`，版本 1。子页面向 `parent` 发 `hello`（targetOrigin `*`）。
  - 宿主核对 `origin ∈ allowedOrigins` 且 `source === iframe.contentWindow`，然后回 `init {context, sdkUrl}`，并移交一个 MessagePort（`FB/views/apps/host/appBridge.ts:8-11,492-534`）。
  - 子页面只认 `ev.source === parent`，**不校验宿主的 origin**（`SDK/dist/app-sdk.iife.js:548-561,700`，已核对）。换句话说，任何页面只要实现这套握手，就能当 PtApp 的宿主。这是 §3 选项 a-lite 的技术前提。
  - SDK 加载器由平台在上传时注入 `<head>`（`BE/runtime/package-sdk-loader.ts`）。
- **方法**（`SDK/src/sdk.ts` 的类型；宿主实现见 `FB/views/apps/host/appBridge.ts:56-69` 和 `AppHostPage.tsx:909-1021`）：
  - `context {appId, sid, locale, theme, initialPath, user?}`
  - `ui.toast / ui.confirm / ui.overlay`
  - `nav.push / nav.syncRoute`
  - `data.query / data.describe`
  - `auth.getAppToken`
  - `asset.list / sharedWithMe / get`
  - `subscriptions.open`
  - `heatmap.open / createLink / capture / getCapture`
  - `ai.provideContext`，宿主反向调 `ai.snapshot`
  - `on('context' | 'route' | 'overlay.click')`
  - 宿主会剥掉调用里的身份字段，换成自己注入的（`appBridge.ts:326-393`）。未知方法按写操作处理，失败封闭（`appBridge.ts:72-76`，已核对）。
- **`data.query` 的路径**
  1. 前端 `POST /api/custom-app/data-query`（`FB/api/custom-app.ts:1084,1117`）。
  2. 后端（`BE/data-query/custom-app-data-query.controller.ts:53-260`）依次检查：
     - `(sid, appId)` 并发 ≤ 6，在进程内计数
     - iam 授权决定，缓存 30 秒
     - scope
  3. 然后 `assertProfileAuthorized` 把 profile 锁在会话的 sid 上，交给 AI 平台的 `DataQueryService` 场景内核执行；结果去掉 `sql`，最多 5000 行（`BE/data-query/custom-app-data-query.service.ts:16,172-260`）。
  - 查询类型就是 `SCENARIO_SPECS` 里 `exposeVia:'run-query'` 的那些，与 MCP 同一个契约（`BE/data-query/allowed-query-types.ts:19-23`）。
- **App Token**
  - `POST /api/custom-app/:appId/runtime/token`。只有带后端的应用能拿；需要已发布，或调用者有 WRITE 权限（预览）；授权过期时返回 409 `PT_CONSENT_REQUIRED`，宿主弹授权框（`BE/runtime/runtime.service.ts:620-732`）。
  - 格式是 EdDSA JWT：`aud='app:<appId>'`，claims 有 `sub, wid, sid, scopes, …`。用 JWKS 验签（生产地址 `https://jwks.app.ptengine.ai/.well-known/jwks.json`）。原型里 TTL 是 5 分钟（`BE/data-query/app-token-verify.ts:46-65`；`PROTO/src/token.js:81,95`）。
- **服务端取数**
  - 应用后端 `ctx.pt.query` 带着 App Token 调 `PT_GATEWAY`。网关签 HS256 断言后调 `POST /api/custom-app/internal/data-query`。backend 验 EdDSA 签名和 `aud`，校验 scope，以 `claims.sid` 为 profile 执行（`BE/data-query/internal-data-query.controller.ts:25-128`）。
- **出网**
  - 应用后端默认拒绝出网，只放 https，拦内网 IPv4。
  - **拦掉 `ptengine.com/.io/.ai` 与 `ptmind.com/.net` 后缀**。通配只匹配一级（`PROTO/outbound-worker/src/index.ts:33-222`）。
  - 所以 Kumi 的公网地址如果挂在这几个域下面，应用后端是调不到 Kumi 的（见 §4.6 Q7）。

#### 1.2.4 发布与分发

- **上传与发布**
  - 上传：`POST :appId/runtime/versions`（multipart，≤ 100 MiB；同样的包重复上传是幂等的，返回 200）。
  - 发布：`POST versions/:id/publish`，用 SSE 推进度，九步走：资源 → 迁移 → 密钥 → 推 Worker → 健康探测 → 切指针。缺密钥或配置时停在第 5 步（`BE/runtime/runtime.controller.ts:44-46,237`；`BE/runtime/runtime-config.ts:34`）。
  - 另有回滚、重新部署、暂停、删除运行时、密钥 / 配置、审计、定时任务、通知目标等接口。
- **分发**
  - 自有应用属于一个 profile，用资产 ACL 分享。
  - **商店**：官方上架，或第三方投稿 → 平台快照 + 密钥扫描 → 管理员审核（`requireSuper`，`BE/store/store-admin.controller.ts:49-71`）。安装可选 `personal` 或 `profile`，也可以 fork。`limited` 状态的上架只对指定的 profile 可见。

#### 1.2.5 权限与安全

- **iam ACL**：写操作要 WRITE，失败封闭（`BE/runtime/runtime.service.ts:247,993-1004`）。
- **工作区管理员按 (app, profile) 授权 scope**：
  - 10 个 scope：`analytics:read, profile:read, user:read, ui:notify, openapi:read, asset:write, ai:invoke, asset:read, jobs:run, notify:send`（`SDK/schema/manifest.schema.json`，已核对）。
  - 写类 scope 即使是自建应用也不豁免（`BE/data-query/scope-map.ts:16-77,117-131`）。

#### 1.2.6 多租户与计费

- D1 / KV 按应用分。租户应用和官方应用用不同的 namespace。所有查询锁在一个 profile 上，**没有跨 profile**（多站点要另走 MCP OAuth，见技能 `ptengine-mcp-multi-profile`）。
- 计费目前是灰度名单，失败闭合，生产上是空的：
  - `ai:invoke` 看 `CUSTOM_APP_AI_PROFILE_IDS`（`BE/runtime/ai-entitlement.ts:44-61`）
  - Builder 看 `CUSTOM_APP_BUILDER_PROFILE_IDS`
  - 终态是 np-package 的权益 `USE_CUSTOM_APP_AI`
- 「能建应用」的人目前是邮箱白名单 `VITE_CUSTOM_APP_EMAILS`（`@ptmind.com` 和 EcoFlow），而且只是界面上的拦截，不是安全闸（`FB/hooks/useFeatureFlag.ts:41`；`FB/views/apps/shared/CustomAppGate.tsx:17-21`）。

#### 1.2.7 管理界面

- 管理与商店界面在独立的第一方 iframe `https://custom-app.ptengine.ai`，走另一套 `pt-custom-app-ui` 协议（`FB/router/customAppRoutes.tsx:19-35`；`FB/custom-app-frame/protocol.ts:36-170`）。
- 应用页路由是 `/:sid/apps/:appId/*`（`FB/router/index.tsx:776-783`）。

#### 1.2.8 本地未读到

- `custom-app-platform`：正式的部署平台。§1.2.2 的 Worker 细节来自原型和 backend 注释。
- `custom-app-frontend`：管理与商店界面。
- `builder-service`：App Builder 的服务端。

#### 1.2.9 SKILL 与源码不一致

- SKILL 列了 8 个 scope，源码是 10 个，SKILL 少了 `jobs:run` 和 `notify:send`；也没写 `backend.jobs/notify`。
- SKILL 的桥接方法清单里没有 `heatmap.*` 和 `subscriptions.open`。
- SKILL 说「沙箱源被所有应用共用」（`SKILL:120-123`），这只对 v1 成立；v2 是一个应用一个子域。

---

## 2. 逐项差异表

| 维度 | Kumi 自定义应用 | Ptengine Custom App | 谁更强 / 说明 |
|---|---|---|---|
| **谁写** | Kumi 的 Agent 在执行沙箱里写，用户只说话（`APPS.md:30-38`） | 开发者用 starter 和 `ptx`，App Builder 在灰度中 | Kumi 的 AI 生成更成熟：有预览同权、发布前查权限、恢复源码、「接着改」 |
| **包格式** | 构建目录 + `kumi-app.json`（manifestVersion 2）+ 可选 `tools.js` | zip：`manifest.json`（schemaVersion 1/2）+ 入口 HTML + `_backend/` | Ptengine 的是正式的包规范，有 JSON Schema |
| **前端宿主协议** | MCP Apps（开放规范）+ `kumi/invoke` 扩展 | 私有 `pt-app` 协议 + MessagePort | Kumi 的协议能和外部 MCP 界面通用；PtApp 的更简单 |
| **前端能力** | 用户、键值、数据表、资产读写、**本体读与动作**、**系统集成**、**调 Agent（流式）**、会话交互 | 取数（Ptengine 场景）、资产读、热图、订阅、确认/提示、导航、AI 页面上下文 | 方向不同：Kumi 面向「口径 + 动作 + Agent」，Ptengine 面向「Ptengine 数据 + 平台功能」 |
| **应用后端** | 没有（`backend: null` 硬拒）。只有工具代码 `tools.js`，要由 Agent 调起 | Worker 承载 `/api/*`，有 D1、KV、密钥、变量、出网白名单、定时任务、通知 | **Ptengine 明显更强** |
| **应用数据** | Kumi 数据表：有结构、有迁移检查，在资产库里可见，Agent 能 `query_table`（`APPS.md:168-182`） | D1 / KV，应用私有，平台看不到 | Kumi 的数据能回流成 AI 上下文；Ptengine 的更自由 |
| **给 Agent 用** | 应用工具（`tools`），会话里内联界面（`APPS.md:184-192,210-216`） | 没有。反过来是平台右侧 AI 助手读应用页面（`ai.snapshot`） | Kumi 独有 |
| **授权** | 使用者本人授权；权限永远 ⊆ 本人权限；写操作必经确认卡 | 工作区管理员按 profile 授权；写类 scope 不豁免 | Ptengine 是管理员模型，Kumi 是个人模型 |
| **出网** | 只有工具代码能出网，白名单是精确主机名；浏览器侧白名单为空 | 后端默认拒绝，支持一级通配，拦内网和 Ptengine 自家域 | 差不多；Ptengine 的规则更细 |
| **隔离** | 子域一个应用一个源；路径形式共用一个源 | v2 子域一个应用一个源 | 相同 |
| **发布** | 一步发布；按地址标识新建或更新；回滚 = 重新发布成新版本 | 上传草稿 → 九步流水线（SSE），可回滚、重新部署、暂停 | Ptengine 运维更完整 |
| **分发** | 资产分享 + 个人安装；商店只有平台管理员上架快照 | ACL 分享 + 商店：投稿、审核、密钥扫描、灰度可见范围、个人/profile 安装、fork | **Ptengine 明显更强** |
| **计费** | 工作空间开关 + 容量上限 | 灰度名单（终态是套餐权益） | 两边都还没真正计费 |
| **多节点** | 速率在库里，构建产物在对象存储（已经合规） | 并发 6、jti 账本在进程内（`BE/builder/builder-assertion.guard.ts` 头注释自己承认了） | Kumi 更合规；Ptengine 有已知缺口 |
| **运维** | 要自己维护 WfP 账号、dispatch/outbound Worker、`CF_DISPATCH_SECRET`、本地云（`APPS.md:218-274`） | 由 Ptengine 平台团队维护 | 采用 Ptengine 后 Kumi 少运维一整套 |
| **开发体验** | 只能经 Agent 开发，没有 CLI；本地云能端到端模拟 | starter + `ptx dev`（本地签真实令牌）+ `doctor` + deploy token | Ptengine 对人类开发者更好 |
| **AI 生成友好度** | 高：技能、模板、预览同权、按代码查权限、源码快照、会话内迭代 | 中：有 `AGENTS.md` / llms.txt / JSON Schema，但规则多、静默失败多（`SKILL:84-94`）；Builder 在灰度 | Kumi 的 Agent 流程可以复用来生成 PtApp 包 |

---

## 3. 「改成 Ptengine 版本」的含义与选项

### 选项 (a)：Kumi 完全成为 PtApp 的另一个宿主 + 平台（同一个包两边都能跑，Kumi 自己托管）

**做法**
- Kumi 前端实现 `pt-app` 宿主。
- Kumi 后端实现 PtApp 的整个平台契约：
  - 包上传与校验
  - 九步发布、D1 / KV 资源、迁移
  - App Token 签发（Ed25519 + JWKS）、`PT_GATEWAY`
  - 出网 Worker、密钥 / 配置
- `data.query` 要么转给 Ptengine，要么映射到本体。

**优点**
- 同一个包两边都能跑。
- Kumi 不依赖 Ptengine 平台的可用性。

**缺点**
- 等于把 Ptengine 的 custom-app-platform 重做一遍，而那个仓库本地都没有（§1.2.8），契约只能从原型和注释里拼。
- 两套平台要长期同步 SDK 版本：本地 SDK 仓库已经从 2.5 落后到 2.11，变化很快。
- 违反「复用已有、不变复杂」。

**工作量**：8–12 周。**风险**：高，主要是契约漂移和双倍运维。

**对 Kumi 现有能力的影响**：全部要在新平台上重做。→ **不推荐**。

### 选项 (a-lite)：Kumi 只做 PtApp 的「前端宿主」，应用的托管、后端、授权全在 Ptengine

**做法**
- Kumi 前端加一个 `PtAppHost`：iframe 加载 v2 绝对地址 `*.app.ptengine.ai`，实现握手和方法表。
- 每个方法都经 Kumi 的 Ptengine 代理转给 Ptengine backend 的同名接口：`data-query`、`runtime/token`、`asset-read`、`heatmap-*`。
- 技术上可行，因为 SDK 不校验宿主的 origin（§1.2.3）。

**优点**
- 用户可以留在 Kumi 里用 Ptengine 应用，打开就是同一个包。
- 工作量小：方法表约 15 个，实现参照 `FB/views/apps/host/appBridge.ts`。

**缺点**
- 依赖代理和账号打通：调用要带用户的 Ptengine 会话。
- 热图、订阅弹窗这类功能依赖 Ptengine 自己的界面，在 Kumi 里只能「在 Ptengine 打开」。

**工作量**：1–1.5 周（不含代理）。**风险**：中，主要在会话 / profile 的对应关系。

### 选项 (b)：Kumi 直接用 Ptengine 的 Custom App 后端（经代理），Kumi 的 Agent 生成 PtApp 包

**做法**
- `app-creator` 的模板换成 PtApp starter v3。Agent 在执行沙箱里按 `AGENTS.md` 写代码，跑 `doctor` / `build` / `package`。
- `publish_app` 改为经 Ptengine 发布：建应用 → 上传版本 → 发布（SSE）。三条可选通道：
  1. 以用户的 Ptengine 会话，经代理调 `:appId/runtime/versions` 和 `.../publish`。建应用走 iam GraphQL `lpxCreateCustomApp`（`FB/api/custom-app.ts:92-216`）。
  2. Kumi 扮演 builder-service，调 `internal/builder/{apps,publish,deploy}`，用共享密钥签 HS256 断言。
  3. 每个应用一个 deploy token，走 CLI 路由 `apps/:slug/versions`（`BE/runtime/cli.controller.ts:47-178`）。
- 应用列表、安装、授权、商店全用 Ptengine 的。

**优点**
- 立刻拿到 Ptengine 的后端能力（D1 / KV / 出网 / 密钥 / 定时任务）、管理员授权、商店审核和 Ptengine 数据。
- Kumi 可以删掉自己的应用运行时：WfP 的应用脚本、`kumi-sdk`、`app_installs`、`store_listings`、应用令牌、工具签名。

**缺点**
- 本体、Agent、集成这些 Kumi 能力，PtApp 接口里都没有，要另补（见 (c)）。
- 应用工具（给 Agent 用）、会话内联界面在 PtApp 里没有对应物。
- Ptengine 的「建应用」目前还是灰度（邮箱和 profile 白名单）。

**工作量**：2–3 周。**风险**：中，主要在发布通道的准入和 Ptengine 侧的灰度名单。

### 选项 (c)【推荐】：(b) + a-lite + 「Kumi 能力经 App Token 提供给应用」

在 (b) 上补两件事。

**1. Kumi 是能力提供方**
- 应用后端用 `ctx.fetch` 调 Kumi 的 headless 接口，例如 `POST /api/pt-apps/invoke { capability, args }`，带上 `auth.getAppToken()` 拿到的 App Token。
- Kumi 用 Ptengine 的 JWKS 验 EdDSA 签名，取 `sub` / `sid` / `wid` / `scopes` 和 `aud=app:<appId>`，映射到 Kumi 的用户和工作空间，然后复用现有能力管线 `invokeLoaded`：参数校验 → 速率 → 授权 → 以使用者身份执行 → 审计。
- Kumi 能力自己的授权，用 Kumi 侧的「应用 × 用户」授权表承接，或者请 Ptengine 增加 `kumi:*` scope。这一点见 §4.6 Q8。
- 写操作照旧必经确认。没有 Kumi 页面时怎么确认，见下面的影响表。

**2. Kumi 是前端宿主**：即 a-lite，并且宿主额外给一个 `kumi.*` 前端方法。只在 Kumi 宿主里有，在 Ptengine 里调用返回 `PT_METHOD_NOT_ALLOWED`。这样不带后端的应用也能用本体和 Agent，不必为此都配一个后端。
- 也可以不做这一项：一律要求用 Kumi 能力的应用带后端。这样更简单，但「纯前端 + 本体看板」这种最常见的形态就做不了。建议做，见 §4.1 第 4 步。

**对 Kumi 现有能力的影响（(c) 下）**

| 现有能力 | 去向 | 说明 |
|---|---|---|
| Agent 生成应用（`app-creator`、`publish_app`、`preview_app`、`open_app_project`、「接着改」） | **保留，换模板和发布目标** | 技能改写成「生成 PtApp 包」，规则对齐 `AGENTS.md`。预览改用 Ptengine 预览链接（`custom_app_preview_link`），或 Kumi 宿主加草稿版本，见 Q5。「发布前查权限」改成按 PtApp 的 scope 和 Kumi 能力查 |
| 应用调本体 / Agent / 集成 / 资产 | **保留，接口换形** | 前端走 `kumi.*`（只在 Kumi 宿主里有），后端走 App Token 调 Kumi headless。能力实现不动（`ontology-capability.ts`、`agents-capability.ts`、`assets-capability.ts`）。`agents.chat` 的流式在后端路径上需要 SSE 透传 |
| 数据表（`kumi.tables` / `kumi.data`） | **替换为 D1 / KV，或保留为 Kumi 能力** | 按「数据要不要回流成 AI 上下文」分：应用私有状态 → D1 / KV；业务记录要给 Agent 看、要在资产库可见 → 继续用 Kumi 数据表，作为 `kumi.tables.*` 能力暴露。表结构迁移检查（`schema_change_refused`）原样保留 |
| 应用商店快照（`store.ts`、`s-*` 脚本） | **替换为 Ptengine 商店** | 投稿、审核、灰度、fork 都更完整。Kumi 删掉 `store_listings` 和商店页 |
| WfP 发布（`cloudflare-publish.ts`、dispatch / outbound Worker） | **应用部分删除，基础设施保留** | 落地页仍用 `publishStaticSite` 发 `lp-*` 脚本（`KUMI/server/landing-pages/publish.ts:6,45`）。分发 Worker 去掉 `a-` / `s-` 和 `/__kumi/` 工具验签分支 |
| 应用工具给 Agent（`tools.js`、签名、outbound） | **替换为「Agent 调应用的 `/api/*` 路由」，或暂缓** | PtApp 没有这个概念。可行做法：manifest 里声明给 Agent 用的路由（需要 Ptengine 接受一个扩展字段，或由 Kumi 侧登记），Kumi 以使用者身份拿 App Token 调用。定位上应用生成已经「放一放」（2026-10-27），建议先不做，列进 Q9 |
| 会话内联应用界面（MCP Apps，`InlineAppView`） | **自定义应用这一路删除，外部 MCP 界面保留** | PtApp 不是 MCP Apps。外部 MCP 界面（`mcp_ui`）不受影响 |
| 个人安装 / 固定 / 插槽绑定（`app_installs`） | **固定保留，其余替换** | 安装与授权由 Ptengine 负责。侧栏固定改成 `ui-config` 里存 `{kind:"app", ref:"pt:<appId>"}`。插槽绑定改为在 Kumi 授权表里记「这个应用以谁的 Agent 回答」 |
| 应用设置页（图标、名称、谁能用、版本、停用） | **改成读写 Ptengine** | 经代理调 iam GraphQL 和 runtime 接口。权限块显示 PtApp scope（管理员授权）和 Kumi 能力授权两组 |

---

## 4. 推荐方案：选项 (c)

### 4.0 为什么选 (c)

- **Ptengine 是自家产品，Kumi 要做 Ptengine 背后的 AI 能力**（2026-10-27 定位）。应用的运行和分发放在 Ptengine，Kumi 专心做 AI 搭建和口径 / 动作，方向一致。
- **不变复杂、复用已有**。删掉 Kumi 一整套应用运行时：应用脚本、SDK、安装、商店、令牌、工具签名、本地云里应用这一块。新增的只有三样：
  - App Token 验签（JWKS）
  - 一个宿主适配层，对照 Ptengine 的实现写
  - 发布通道客户端
- **系统没上线，不做兼容**。现有 21 个应用直接退役，见 §4.3。
- **多节点和对象存储**。新增部分只有 JWKS 缓存（不可变，可以缓存）和授权表（进库），没有本地状态。Ptengine 侧的进程内限流是对方的事，列为问题。
- **不选 (a)**：重做平台，违反「不变复杂」。**只选 (b)**：会丢掉本体和 Agent 能力，违反「Kumi 设置与 Agent 对等、不砍能力」。

### 4.1 迁移步骤

**第 0 步（前置，不在本方案内但阻塞）：Ptengine 代理与账号打通**
- Kumi 现在没有 Ptengine 代理的代码。`grep -ri ptengine KUMI/server` 只命中数据包、表单 / 落地页的追踪代码和计划模块，没有代理。
- 先做出这些：
  - Kumi 用户 ↔ Ptengine 用户，Kumi 工作空间 ↔ Ptengine profile（sid）的对应
  - 会话凭据的安全存放
  - 代理的基址配置，默认 `devxbackend.ptengine.cn`
- 估计 1–1.5 周（另行立项）。

**第 1 步：发布通道（3–4 天）**
- 实现 `ptengine-apps` 客户端：
  - 建应用：`lpxCreateCustomApp`
  - 上传版本：`POST :appId/runtime/versions`
  - 发布：`POST versions/:id/publish`，读 SSE 并把进度转成工具进度
  - 回滚、暂停
- 先用通道 1（用户会话经代理），不需要共享密钥，身份就是使用者本人。
- 包（zip）在 Kumi 侧只按 sha 存进对象存储（`storeAssetBytes`），供「接着改」恢复源码。构建产物不再长期保存，由 Ptengine 管版本。

**第 2 步：改 `app-creator` 技能和模板（3–4 天）**
- 模板换成 PtApp starter v3，固定一个 tag 并随 Kumi 版本升级。
- 技能正文按 `AGENTS.md` 和 SKILL 里的「硬边界」写：`base:'./'`、hash 路由、`schemaVersion` 与 `backend` 的关系、按 `ctx.workspaceId` 与 `ctx.auth.sid` 分区、不碰 `env`。
- `publish_app` 前跑 `npm run doctor` 和 `package`。
- 「发布前查权限」改成扫 `PtApp.*` / `ctx.pt.*` / `kumi.*` 的用法，对照 manifest 的 `scopes` 和 Kumi 能力声明。

**第 3 步：Kumi 能力的服务端入口（4–5 天）**
- 新增 `POST /api/pt-apps/invoke`，以及流式版本，用于 `agents.chat`。
- 验签：JWKS 来自 `PT_JWKS_URL`，在进程内缓存；要核对 `iss`、`exp`，`aud` 以 `app:` 开头。
- 身份映射：`sub` → Kumi 用户，`sid` → Kumi 工作空间，用第 0 步的对应表；找不到对应就 403。
- 授权：Kumi 能力声明放在 manifest 的扩展字段里，例如 `kumi: { ontology: {...}, agents: {...}, tables: [...] }`。前提是 Ptengine 的 schema 允许未知字段，否则用旁路文件 `kumi.json`，见 Q6。首次使用时由使用者在 Kumi 侧确认。
- 授权表复用现有的 `grantedScopes` 语义，可以改造 `app_installs`：`appRef` 改成 `pt:<appId>`，去掉 `pinned/position/toolAgents/toolsDigest`。
- 写操作必经确认，在没有 Kumi 页面的路径上：
  - 返回 `{ confirm: … }`，加一个「在 Kumi 里确认」的链接，接入「等你处理」；
  - 或者要求 Ptengine 宿主透传确认，见 Q10。
- 能力实现全部复用 `capabilities.ts` 的注册表，只换外层的身份来源。

**第 4 步：Kumi 里的 PtApp 宿主 + `kumi.*` 前端方法（5–6 天）**
- `src/features/apps/PtAppHost.tsx`：握手和方法表对照 `FB/views/apps/host/appBridge.ts` 来写，必须有：
  - 剥掉调用里的身份字段
  - 未知方法按写操作处理
  - `allowedOrigins` 只放 `*.app.ptengine.ai` 和预览域
- Ptengine 方法全部经代理转发。
- `kumi.*` 调的是 Kumi 自己的 `/api/pt-apps/:appId/invoke`，凭 Kumi 会话；确认卡复用 `invokeWithConfirm`。
- Kumi 的主页面 CSP 的 `frame-src` 要加 Ptengine 的应用域。

**第 5 步：界面改造（4–5 天）**
- 「全部应用」：列表来自 `lpxGetCustomApps` 加 Ptengine 商店。
- 应用设置页改为读写 Ptengine。
- 「新建应用」的前置条件改为「已连接 Ptengine、这个 profile 能建应用」。
- 删掉 Kumi 商店管理页（`#/store`）。

**第 6 步：删除旧实现（2–3 天）**
- 删除：
  - `server/engine/apps/{store,tokens,tool-sign,tool-wrapper,app-tools,builds,preview-app,preview-source,publish-preview,icon-image}.ts` 中与自定义应用运行时相关的部分
  - `kumi-sdk.js`
  - `src/features/ui-host` 里自定义应用那一路，保留外部 MCP 界面
  - `store_listings`、`AppTokens`
  - 分发 Worker 的 `a-` / `s-` 和 `/__kumi/` 分支
  - 本地云里应用工具那一块
- 新增一个迁移，删掉这些表。不做向前兼容。
- 同步更新文档：`APPS.md` 重写，`ARCHITECTURE.md`、`DEPLOY.md`、`.env.example` 去掉 `CF_DISPATCH_SECRET` 等应用专用变量，落地页仍需要的保留。

**合计**：约 4–5 周（1 人）；含第 0 步约 5.5–6.5 周。可以先交付「第 1、2 步 + 在 Ptengine 打开」作为最小闭环（约 1.5 周）。

### 4.2 关键设计点

- **数据在哪**：应用私有状态 → D1 / KV。会进本体、要让 Agent 读的业务记录 → Kumi 数据表（`kumi.tables.*`）。这样保持「资产回流成 AI 上下文」。理由：D1 对 Kumi 不可见，回流不了。
- **身份**：App Token 是唯一的服务到服务凭据，Kumi 不签发自己的应用令牌。
- **确认闸**：Kumi 的「写操作必经人确认」不放松。Ptengine 宿主里调 Kumi 的写操作，至少要能落进「等你处理」。
- **一个应用 = 一个 Ptengine 应用**：Kumi 的 `asset_apps` 不再存应用本体，最多存「这个 Ptengine 应用由哪次 Kumi 会话搭建、源码快照 sha 是什么」，供「接着改」用。

### 4.3 数据迁移（现有应用怎么办）

- **不做自动迁移**：系统没上线，现有的都是走查和试用数据（本地 21 个应用、1 个商店上架、22 个安装）。
- 自动转换不划算。MCP Apps 协议、`kumi-sdk`、`kumi.tables` 和 PtApp 的形状差别大，`tools.js` 没有对应物。
- 做法：
  1. 上线新实现前，把要留的应用（看哪些正在被用，例如周报类）列成清单。对每个，在新的搭建会话里让 Kumi 以旧源码快照（`open_app_project` 能恢复）为参考，重新生成 PtApp 版本。
  2. 迁移脚本删除 `asset_apps`、`app_installs`、`store_listings`、`AppTokens`、应用数据表（`asset_tables` 里应用归属的）和对应的 blob 引用（由保留期回收清理）；用 WfP API 删掉 `a-*` / `s-*` 脚本。
  3. 留一份一次性的导出（应用名、manifest、源码快照 sha），放进对象存储，30 天后删。
- 演示数据：3008 上走查用的应用在第 6 步执行前清理掉。之前已经提醒过要清理走查数据。

### 4.4 测试与验收标准

按真实首次使用旅程，用真实模型 + devxbackend 测试环境 + 真实 profile 数据验收：

1. **搭建**
   - 在 Kumi 说「做一个看 UTM 来源转化的看板」→ Agent 生成 PtApp 包 → `doctor` 通过 → 发布到 Ptengine → 返回可打开的地址。
   - 成功率：5 次里 ≥ 4 次一次通过；对照基线是现有 Kumi 应用的首发成功率，修前修后同一矩阵。
2. **两边都能打开**：同一个版本在 Ptengine 的 `/:sid/apps/:appId` 和 Kumi 的应用页里都能打开、取到数。主题和语言跟随宿主，深链接能恢复。
3. **授权**
   - 声明了 `user:read` 的带后端应用，首次打开时弹管理员授权，批准后不刷新也能用。
   - 新版本多申请的 scope 会再次弹授权。
4. **Kumi 能力**
   - 应用后端带着 App Token 调 `ontology.metric`，数字和出处文字与 Agent 卡片逐字相同。
   - 伪造、过期、`aud` 不对的令牌都返回 401；没有对应 Kumi 工作空间的返回 403。
   - `ontology.action` 走确认卡，拒绝后返回 `rejected`。
5. **数据**
   - D1 读写按 `workspaceId` + `sid` 分区，切到另一个 profile 看不到。
   - `kumi.tables` 写入后，资产库可见，Agent 能 `query_table`。
6. **迭代**：「接着改」恢复源码 → 改 → 发布 v2 → 回滚到 v1。
7. **出网**：后端调用没声明的主机被拒（403）。
8. **多节点**：两个 Kumi 实例轮流处理验签和 invoke，结果一致；JWKS 换钥后自动刷新。
9. **删除干净**：库里没有旧表；分发 Worker 只认 `lp-*`；`npm run build` 后 3008 立刻重启并能正常用。

交互验收按「顶级交互」标准：全状态（未连接 Ptengine、没有建应用权限、等待授权、发布中 / 失败、应用打不开），两种宽度量几何，键盘焦点。

### 4.5 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| Ptengine 的「建应用」仍是灰度（邮箱 / profile 白名单） | Kumi 用户发布不了 | Q1、Q2：申请把 Kumi 的试点 profile 加进名单，或给 Kumi 一条服务通道 |
| PtApp SDK / manifest 变化快（2.5 → 2.11 只用了约两个月） | 生成的包过时 | 模板固定 tag 并随版本升级；技能里写明以 `@ptengine/app-sdk` 内置文件为准 |
| 出网拦了 `ptengine.*` 后缀，Kumi 的域名如果在这几个后缀下 | 应用后端调不到 Kumi | Q7：Kumi 用独立域名，或请 Ptengine 给 Kumi 主机开白名单或服务绑定 |
| Ptengine 侧的进程内限流和 jti 账本 | 多副本时上限会被放大 | 是对方的已知缺口，列为 Q12 |
| 应用工具 / 会话内联界面暂时没有了 | Agent 少一类工具来源 | 定位上已「放一放」，Q9 问清楚后再补 |

### 4.6 需要问 Ptengine 团队的问题

1. **发布通道**：Kumi 生成的应用走哪条通道最合适？
   - 用户会话经代理（`:appId/runtime/versions`）
   - builder 内部契约（共享 `BUILDER_SERVICE_SECRET`，Kumi 当 builder-service）
   - 每个应用一个 deploy token

   如果走 builder 契约，`wid/userId/sessionId` 的来源和 jti 账本多副本的问题怎么处理？
2. **准入**：Kumi 的试点 profile 能不能加进 `VITE_CUSTOM_APP_EMAILS` 和 `CUSTOM_APP_BUILDER_PROFILE_IDS`？终态的套餐权益 `USE_CUSTOM_APP_AI` 什么时候有？
3. **身份对应**：Kumi 工作空间 ↔ Ptengine profile（sid）、用户 ↔ 用户怎么对应？一个 Kumi 工作空间能不能对多个 profile？（PtApp 是单 profile 的。）
4. **App Token 给第三方验**：Kumi 用 `jwks.app.ptengine.ai` 验 App Token 是不是被允许的用法？`aud='app:<appId>'` 能不能加 Kumi 作为受众，或者签一个专给 Kumi 的令牌？
5. **预览**：预览链接（`custom_app_preview_link`、`sbx.app.ptengine.ai`）能不能给 Kumi 的搭建会话用？草稿版本在非 Ptengine 宿主里怎么预览？
6. **manifest 扩展**：`manifest.schema.json` 允不允许 `kumi` 之类的扩展字段？还是 Kumi 用旁路文件？
7. **出网**：Kumi 的公网主机如果在 `ptengine.ai` 下，会被后缀拦截。能不能给 Kumi 开白名单，或者提供服务绑定（类似 `PT_GATEWAY`）？
8. **scope**：能不能在 PtApp 里新增 `kumi:read` / `kumi:act` 之类的 scope，让管理员授权框一起显示 Kumi 能力？
9. **给 AI 用的应用路由**：PtApp 有没有计划让平台 AI（或 Kumi 的 Agent）调应用的 `/api/*` 作为工具（类似 `backend.jobs` 的声明方式）？
10. **写操作确认**：Ptengine 宿主能不能透传一个「需要人确认」的回应（如 `PT_CONFIRM_REQUIRED` + 确认链接），而不是由应用自己处理？
11. **`ai:invoke` 的走向**：现在经 AI Gateway 直连模型。长期是不是要改成经 Kumi（Kumi 作为 Ptengine 背后的 AI 能力）？
12. **多副本**：`data-query` 并发 6、builder jti 账本都在进程内，有没有改进计划？
13. **正式仓库访问**：`custom-app-platform`、`custom-app-frontend`、`builder-service` 本地没有源码，能否开权限，用来核对部署和预览的契约？
14. **App Builder 与 Kumi 的关系**：Ptengine 自己的 App Builder 继续做，还是由 Kumi 的搭建取代或接入？避免两套 AI 生成器并存。

---

## 5. 附：Kumi 文档与代码不一致（顺带发现）

- `KUMI/docs/APPS.md:271` 写速率「按实例计数」，代码已经改成库内跨节点计数（`KUMI/server/engine/apps/capabilities.ts:60-66`）。
- `KUMI/server/engine/apps/store.ts:5` 的注释写快照存 `DATA_DIR/artifacts/__store__`，实际走统一对象存储（`storeAssetBytes`，`KUMI/server/blobs/store.ts:1-6`）。`APPS.md:206` 也是同样的旧说法。
