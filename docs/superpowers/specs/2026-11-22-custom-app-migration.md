# Kumi 自定义应用改用 Ptengine Custom App：修订后的迁移方案（2026-11-22）

> 本文修订 `2026-11-21-custom-app-vs-ptengine.md`（下称「原调研」）中推荐的方案 (c)。修订依据是用户 11-21 的四条裁定，见设计 `2026-11-19-plan-and-assets-design.md` §15：
> - 第 1 条：不走灰度名单，导入档案就完成初始化。
> - 第 5 条：**Ptengine 应用后端不能调用 Kumi**。
> - §15.1：档案模型。
> - §15.2：权限全在 Kumi，Ptengine 只当 API 后端，统一用档案连接凭证调用。
>
> 本文只做调研和方案，没有改代码，也没有向 Ptengine 发过任何请求。结论都附出处，行号以 2026-11-22 本地 checkout 为准。
>
> **出处简写**
>
> | 简写 | 路径 | 版本 |
> |---|---|---|
> | `K/` | `/Users/nathan/Downloads/kumi-native/`（feat/ptengine-native，基于 main `91d478b5`） | |
> | `BE/` | `~/Documents/Ptmind/Ptengine/backend/src/components/` | `1c3238a54`，11-21 |
> | `IAM/` | `~/Documents/Ptmind/Ptengine/iam-service/src/` | `9a1db283`，11-20 |
> | `FB/` | `~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src/` | `97d5b969`，11-21 |
> | `SDK/` | `frontend-base/node_modules/.pnpm/@ptengine+app-sdk@2.11.0/node_modules/@ptengine/app-sdk/` | 宿主依赖 `~2.11.0`（`FB/../package.json:43`） |
> | `STARTER/` | `~/Documents/Ptmind/Ptengine/app-starter/` | `37f01e5`，09-21 |
> | `PROTO/` | `~/Documents/Ptmind/research/platform-service/` | `0de723e`，09-14；部署平台的原型 |
>
> 本地仍然没有以下三个仓库：`custom-app-platform`（正式部署器）、`custom-app-frontend`、`builder-service`。凡是涉及平台内部行为的结论（App Token 的 TTL、生产 Edge 的响应头），本文都标「未核实」。

---

## 0. 结论速览

### 0.1 和原方案 (c) 相比改了什么

| | 原方案 (c) | 修订后 |
|---|---|---|
| Kumi 能力怎么到应用 | 应用后端带 App Token 调 Kumi headless 接口，同时 Kumi 宿主提供 `kumi.*` | **只走前端宿主桥**：应用在 Kumi 里打开时，Kumi 作为 PtApp 宿主，另开一条 `kumi` 通道（复用现有 `kumi/invoke` 管线），以当前 Kumi 用户身份调用，写操作照旧过确认卡。删掉 headless 入口、JWKS 验签和身份映射 |
| 应用后端 | 可以调 Kumi | 只能用 Ptengine 自己的能力：D1、KV、`ctx.pt.query`、出网白名单、密钥和配置、定时任务 |
| 发布身份 | 用户本人的 Ptengine 会话 | **档案连接凭证**（导入人的 Ptengine 令牌）。由服务端内部客户端调用，不经浏览器能访问的 HTTP 代理 |
| 灰度名单 | 申请把 Kumi 加进名单 | 不需要。源码核实：服务端对建应用、上传、发布**都没有**名单或套餐闸，邮箱白名单只在前端生效（§2.3） |
| 前置工作 | 要先做「第 0 步：代理与账号打通」，1–1.5 周 | 已经在 main 上：`K/server/integrations/ptengine/*`，含档案凭证、续期、只读代理 |
| 工作量 | 4–5 周，加上第 0 步共 5.5–6.5 周 | **约 4–4.5 周**（1 人）。最小闭环约 2.5 周：只做纯前端应用，在 Kumi 里搭建、发布、打开 |

### 0.2 只经前端宿主桥够不够

够用，而且正好覆盖本地 21 个试用应用的实际用法：

- 本地 21 个应用申请的权限：10 个用 `agents.chat`，4 个用 `ontology.read`，8 个声明了数据表，2 个用 `integrations.call:ptengine`，2 个带工具；没有一个需要后端（查询见 §4.3）。
- 这些能力都发生在「人打开页面」的时候，宿主桥都能接住。

宿主桥接不住的是**无人值守**的场景，例如应用后端的定时任务要读本体，或者要调 Agent。修订后的处理：

- 这类场景交给 Kumi 自己的定时任务和自动化去做，不放进应用。
- 如果以后确实需要，可以由 Kumi 方向主动调应用，即 Kumi 拿 App Token 调应用的 `/api/*`。这一条要先请用户确认是否在「后端不能调 Kumi」的裁定范围之外，列为 §5.2 U1。

### 0.3 能力去留

| 去向 | 能力 |
|---|---|
| **保留** | 本体读与动作（含确认卡）、调 Agent（流式）、资产读写、数据表（**仅 Kumi 宿主内**）、系统集成（仅 Kumi 宿主内）、Agent 生成与「接着改」 |
| **改造** | 预览、权限声明与发布前检查、应用设置、可见范围、侧栏固定、Agent 插槽绑定、`integrations.call:ptengine` 换成原生 `data.query` |
| **放弃（本期）** | 应用工具给 Agent 用（`tools.js`）、会话内联应用界面、Kumi 应用商店、Kumi 自己的应用运行时（WfP 应用脚本、`kumi-sdk` 的 MCP Apps 握手部分、应用令牌、工具签名） |

### 0.4 发布通道

- **身份**：Kumi 服务端用档案连接凭证调 Ptengine 接口。
- **要加的写接口**：
  - GraphQL：`lpxCreateCustomApp`、`lpxUpdateCustomApp`、`lpxDeleteCustomApp`、`lpxSetCustomAppStatus`
  - REST：`runtime/versions`（multipart 上传）、`versions/:id/publish`（SSE）、`runtime/rollback`、`runtime/status`、`DELETE runtime`
  - 宿主运行时：`data-query`、`data-query/schema`、`runtime/token`、`asset-read`、`heatmap-capture`
- **校验现状**：Ptengine 只校验「账号是该 sid 的有效成员」和「对应用有 WRITE」，权限一律算在导入人身上。
- **Kumi 侧要补的**：只在服务端内部调用；只认 Kumi 自己登记过的 appId；sid 只能是档案自己的；写操作要求编辑权限并审计；上传包走单独的大小和格式通道。

### 0.5 最关键的问题

- **P1**：服务端「建应用」硬闸什么时候上？上了之后 Kumi 的档案凭证怎么准入？
- **P2**：测试环境 devxbackend 上 v2 平台是否已经配置？
- **P3**：Ptengine 能不能接受「Kumi 用户全部以导入人身份出现在 Ptengine 审计里」？
- **P4**：App Token 的 TTL，以及第三方宿主是否被允许（生产 Edge 以后会不会加 `frame-ancestors`）。

完整问题清单见 §5。

---

## 1. 「应用后端不能调 Kumi」约束下，Kumi 能力怎么给 PtApp 应用

### 1.1 前端宿主桥在技术上可行（源码核实）

**Kumi 能当 PtApp 宿主**
- SDK 收 `init` 时只看 `ev.source === parent`，**不校验宿主 origin**（`SDK/dist/app-sdk.iife.js:548-561`）。
- 握手过程：子页面以 targetOrigin `*` 发 `hello`（`:700`），宿主回 `init {context, sdkUrl}`，并移交 MessagePort（`FB/views/apps/host/appBridge.ts:504-534`）。
- 原型 Edge 没有设置 `frame-ancestors` 或 `X-Frame-Options`（`PROTO/edge-worker/src/index.ts:170-171`）；backend 明确不设 CSP（`BE/../config/custom-app.ts:29`）。
- Kumi 主页面的 `frame-src https:` 已经允许嵌入（`K/index.html:6`）。
- 未核实：生产 Edge 的实际响应头（Q P4）。

**`kumi.*` 不能挂在 `window.PtApp` 上**
- SDK 的 `call()` 是闭包里的私有函数，`window.PtApp` 只暴露固定的、带类型的方法，port 也在闭包里，应用拿不到（`SDK/dist/app-sdk.iife.js:433, 562-693`）。
- Ptengine 宿主对未知方法回 `PT_METHOD_NOT_ALLOWED`（`FB/views/apps/host/appBridge.ts:397-402, 465-469`）。
- SDK 没有能力发现机制：没有 `has()`，init 里也没有 capabilities 字段。

**所以 Kumi 能力走一条独立的 postMessage 通道**
- 直接复用现有的 `kumi/invoke` JSON-RPC 扩展：宿主侧是 `K/src/features/ui-host/host.ts:9,21,44`，后端是 `POST /api/apps/:ref/invoke`（`K/server/engine/apps/routes.ts:290-296`），能力管线是 `invokeLoaded`（`K/server/engine/apps/capabilities.ts:94-140`）。
- Kumi 模板里保留一个瘦身后的 `kumi.js`：只留 `invoke`、流式片段和取消，去掉 MCP Apps 的 `ui/initialize` 握手。

**怎么判断「在 Kumi 里」**
- SDK 不校验 context，会把整个 payload 原样赋给 `PtApp.context`（`SDK/dist/app-sdk.iife.js:517, 532`）。
- Kumi 宿主在 context 里加 `host: "kumi"` 和 `kumi: { capabilities: [...] }`，应用可以同步判断，不需要等超时。
- 这是非官方约定，要请 Ptengine 认可，或者正式加一个 `host` 字段（Q P5）。

**Kumi 推给应用的事件**可以复用 SDK 的 `event` 帧。SDK 对任意 method 名都会 `emit`，应用用 `PtApp.on('kumi.xxx')` 接收（`SDK/dist/app-sdk.iife.js:515-522`）。

### 1.2 Kumi 宿主桥的身份与权限

**Ptengine 方法**
- 宿主把这些方法经代理转给 Ptengine：`data.query`、`data.describe`、`auth.getAppToken`、`asset.*`、`heatmap.capture/getCapture`。
- 用的是**档案连接凭证**，与 §15.2 一致。
- 能不能调由 Kumi 判断：调用者必须能看到这个应用资产，也必须能看到它绑定的档案。

**`kumi.*` 方法**
- 以**当前 Kumi 用户**身份执行，复用现有管线：参数 → 速率 → 授权 ∩ manifest → 以使用者身份执行 → 审计（`K/server/engine/apps/capabilities.ts:94-140`）。
- 写操作照旧抛 `confirmation_required`，由 Kumi 页面弹确认卡（`:144-146`）。`confirmed` 只能由 Kumi 页面带上，iframe 碰不到（`K/server/engine/apps/routes.ts:291`）。

**身份分裂（必须写进技能和文档）**
- 在 Kumi 里打开时，应用后端从 App Token 看到的 `sub` 是**导入人的 Ptengine 账号**，不是当前 Kumi 用户。
- 原因：令牌由档案凭证签发，claims 里的 `userId` 就是凭证主人（`BE/custom-app/runtime/runtime.service.ts:721-729`）。

后果和对策：

| 后果 | 对策 |
|---|---|
| 应用后端按 `ctx.auth.sub` 分区的「个人数据」，对所有 Kumi 用户来说都是同一份 | Kumi 生成的应用，**个人数据一律放 `kumi.tables` / `kumi.data`**（按 Kumi 用户分）；D1 / KV 只放「这个应用在这个档案下共享的数据」 |
| Kumi 宿主注入的 `context.user` 可以写 Kumi 用户，但后端无法验证 | 技能里写明：`context.user` 只能用于界面显示，不能用于后端授权 |

### 1.3 应用在 Ptengine 里打开时怎么处理

先看「谁会在 Ptengine 里看到」：

- Kumi 建出来的应用，在 Ptengine 侧 owner 是导入人，`profileId` 是档案 sid，默认**不分享到团队**（`IAM/services/custom-app.service.ts:527-539, 608-624`）。
- `lpxGetCustomApps` 按 sid 和 READ_METADATA 过滤（`:1151-1160`）。
- 所以在 Ptengine 里只有导入人本人能看到。Kumi **不调** `lpxShareCustomAppToTeam`，谁能用完全由 Kumi 的资产可见范围决定（§15.2）。

处理按应用形态分三类：

| 应用形态 | 在 Ptengine 里 | 做法 |
|---|---|---|
| 只用 Ptengine 能力（`data.query`、`asset.*`、热图、自己的后端） | 完全可用 | 不处理。这类应用两边都能跑，是「Ptengine 背后的 AI 搭建」最直接的价值 |
| 部分用 Kumi 能力（例如看板主体是 `data.query`，旁边有一个「问 Agent」按钮） | **降级** | 模板提供 `kumiAvailable()`（读 `PtApp.context.host`）。不可用时隐藏或禁用相关控件，旁边写一行「在 Kumi 里打开可以用 Agent 解读」，链接用 `window.open` 打开 Kumi 深链接（Ptengine iframe 有 `allow-popups-to-escape-sandbox`，`FB/views/apps/host/AppHostPage.tsx:111-120`）|
| 主要依赖 Kumi 能力（本体看板、表单收集到 `kumi.tables`、周报类） | **只在 Kumi 打开** | 模板里的 `<KumiOnly>` 整页兜底：应用名 +「这个应用要在 Kumi 里打开」+「在 Kumi 中打开」按钮。manifest 扩展字段写 `kumi.requires: true`，Kumi 发布时据此提示「在 Ptengine 里只显示引导页」 |

- 发布前检查（§4.1 步骤 3）按代码里实际的 `kumi.*` 用法，自动判断属于上面哪一类，不让 Agent 自己声明。
- manifest 顶层允许扩展字段：`additionalProperties: true`（`SDK/schema/manifest.schema.json:297`），backend 用 Ajv 编译同一份 schema 做校验（`BE/custom-app/helpers/bundle-validator.ts:102-108`）。所以 `kumi` 字段可以直接放进 `manifest.json`，不需要旁路文件。

### 1.4 应用后端只能用 Ptengine 的能力

- 能用的：`createApp({routes})` 的 `ctx` 上有 `db`（D1）、`kv`、`pt.query/asset/ai`、`fetch`（出网白名单）、`secrets/vars`；另有 `backend.jobs`（`SKILL:127-140`；scope `jobs:run`、`notify:send` 见 `SDK/schema/manifest.schema.json:37`）。
- 拿不到 Kumi 的任何东西。出网 Worker 还会拦掉 `ptengine.*` 和 `ptmind.*` 后缀（`PROTO/outbound-worker/src/index.ts:33-222`）。即使 Kumi 部署在独立域名上可以连通，按裁定也**不允许**；技能里明确禁止，发布前检查会扫描后端代码里的 Kumi 域名，命中就拒发。
- 结论：Kumi 生成的应用**默认不带后端**。只有在需要定时任务、调第三方 API（密钥）、或者应用内共享状态时，Agent 才加 `_backend/`。

带后端的副作用：

- 只有带后端的应用才能签 App Token（`BE/custom-app/runtime/runtime.service.ts:622-624`）。
- 发布要走九步流水线；缺密钥时会停在第 5 步。
- D1 里的数据 Kumi 看不到，不能回流成 AI 上下文。

### 1.5 Kumi 现有应用能力逐项评估

| # | 现有能力（出处） | 新模型下 | 怎么做 / 理由 |
|---|---|---|---|
| 1 | **数据表**：`tables.*`、`data.*` 键值（`K/server/engine/apps/tables-capability.ts:34-113`，`capabilities.ts:23-47`） | **保留，仅 Kumi 宿主** | 经 `kumi.tables` / `kumi.data` 调用。数据仍是资产，Agent 能 `query_table`，资产回流不变。表结构迁移检查保留。归属键从 `res:<资产>` 换成新的应用资产 id。在 Ptengine 里打开时不可用，按 §1.3 第三类处理 |
| 2 | **资产读写** `assets.list/search/read/query/file/save`（`assets-capability.ts:22-69`，`capabilities.ts:59-79`） | **保留，仅 Kumi 宿主** | 和 PtApp 的 `asset.*`（Ptengine Studio 资产）是两回事，命名上用 `kumi.assets.*` 区分 |
| 3 | **本体读** `ontology.describe/query/metric/resolve`（`ontology-capability.ts:224-269`） | **保留，仅 Kumi 宿主** | 应用最大的差异化能力。跨档案也能用：本体可以同时以英国站、日本站为数据源，补上 PtApp「没有跨 profile」的短板 |
| 4 | **本体动作 + 确认卡** `ontology.action`（`:294`） | **保留，仅 Kumi 宿主** | 确认卡由 Kumi 页面弹出，审计记 Kumi 用户。Ptengine 宿主里不可用，所以不存在「没有页面时怎么确认」的问题，原方案的 Q10 取消 |
| 5 | **系统集成** `integrations.call:<集成>` | **保留，仅 Kumi 宿主；`integrations.call:ptengine` 改造** | 调 Ptengine 数据改用原生 `PtApp.data.query`，两边都能跑。其它集成（Shopify、Google 等）继续走 `kumi.integrations` |
| 6 | **调 Agent** `agents.chat:<插槽>` 流式（`agents-capability.ts:23`） | **保留，仅 Kumi 宿主** | 流式片段沿用 `kumi/notifications/chunk`。插槽绑定（「以哪个 Agent 回答」）存在 Kumi 的安装记录里。PtApp 自己的 `ai:invoke` 不用：它绕过 Kumi，还要过 `CUSTOM_APP_AI_PROFILE_IDS` 名单（`runtime.service.ts:672-674`），技能里禁止申请 |
| 7 | **应用工具给 Agent 用**（`tools.js`、`tool-sign.ts`、`app-tools.ts`、outbound） | **放弃（本期）** | PtApp 没有对应概念。21 个应用里只有 2 个带工具（`weekly-report` 3 个、`custom-form` 4 个）。日后要做，有一条不违反裁定的路：Kumi 用档案凭证签 App Token，以服务端身份调应用后端声明的路由，方向是 Kumi → 应用。是否允许待用户确认（U1）|
| 8 | **会话内联应用界面**（MCP Apps，`K/src/features/ui-host/InlineAppView.tsx`） | **放弃（自定义应用这一路）** | 依附于第 7 项的工具 `ui.entry`。外部 MCP 界面（`mcp_ui`）不受影响。会话里改为发一张「打开应用」卡片，点开后在侧栏或应用页里用 Kumi 宿主打开 |
| 9 | **应用商店快照**（`K/server/engine/apps/store.ts`、`s-*` 脚本、`store_listings`） | **放弃** | Kumi 不再做商店。Ptengine 商店的投稿和审核要超级管理员（`BE/custom-app/store/store-admin.controller.ts:49-71`），本期不接，进 §5 P9 |
| 10 | **Agent 生成与「接着改」**（`app-creator` 技能；`publish_app` / `preview_app` / `open_app_project`，见 `K/server/engine/tools.ts:2708,2791,2902`） | **保留，换模板和发布目标** | 模板换成 PtApp starter v3 加 `kumi.js`。源码快照仍按 sha 存进对象存储，供「接着改」使用 |
| 11 | **预览**（执行沙箱 dev server，加 `kpv1.` 预览令牌） | **改造** | 纯前端应用：沙箱里的 dev server 由 Kumi 宿主桥直接嵌入，`data.query` 带已创建的 appId 经代理调用（所以先建应用、后预览）。带后端的应用：上传草稿版本但不发布，在 `/v/<versionId>/` 打开；未发布版本的 App Token 只签给有 WRITE 的人，导入人就是 owner，可以拿到（`runtime.service.ts:620-625`）。Ptengine 的预览链接只能由 builder 内部契约创建（`BE/custom-app/preview/preview-link-internal.controller.ts:27-50`），Kumi 用不了 |
| 12 | **权限与发布前检查**（`K/server/engine/apps/manifest.ts:214-235`） | **改造** | 两组权限：PtApp `scopes`（只允许读类，详见 §2.4）和 `manifest.kumi.permissions`（沿用 Kumi 的写法 `agents.chat:<插槽>` 等）。扫描 `PtApp.*`、`kumi.*` 用法和后端代码，对照声明 |
| 13 | **安装、固定、授权**（`app_installs`） | **改造** | 「安装」只剩 Kumi 侧：每人一条记录，存已授权的 Kumi 权限、插槽绑定、固定与排序。字段 `toolAgents` / `toolsDigest` 删除 |
| 14 | **应用设置**（图标、名称、谁能用、版本、停用、地址） | **改造** | 名称、图标经 `lpxUpdateCustomApp` 同步到 Ptengine；谁能用只看 Kumi 可见范围；版本列表读 `GET runtime/versions`；停用调 `PUT runtime/status paused`；地址是 Ptengine 的 slug，本期不允许改 |
| 15 | **HTML 资产「发布为应用」**（`APPS.md:30`） | **保留，换目标** | 打成无后端、无权限的 PtApp 包后发布 |

---

## 2. 发布通道

### 2.1 用哪个身份

| 通道 | 可行性 | 结论 |
|---|---|---|
| **档案连接凭证**（导入人的 Ptengine 用户 JWT，服务端调用） | 可行。见 §2.2 | **采用**。与 §15.2「之后所有经代理的调用都用这份档案凭证」一致 |
| 每个应用一个 deploy token（`ptx_…`） | 可行。持有 WRITE 的会话可以签发（`BE/custom-app/runtime/runtime.controller.ts:242-270`）；CLI 路由用 slug，字段名是 `package`（`BE/custom-app/runtime/cli.controller.ts:47-61, 239-276`） | 不采用。多一种要保管的密钥，而档案凭证已经有续期。等服务间 key 到位后再评估 |
| builder 内部契约（`internal/builder/*`） | 不可行。需要共享密钥 `BUILDER_SERVICE_SECRET` 和 HS256 断言，还要过 `CUSTOM_APP_BUILDER_PROFILE_IDS` 名单（`BE/custom-app/builder/builder-assertion.guard.ts:22-25, 59-109`；`builder-internal.controller.ts:59-97`） | 不采用 |

### 2.2 用档案凭证调用时，Ptengine 侧做哪些校验（源码核实）

**建应用：GraphQL `lpxCreateCustomApp`**
- 路径：打 backend `/graphql`，按 operationName 白名单原样转发给 iam，白名单只做分流、不做鉴权（`BE/acl-gateway/acl-graphql-proxy.ts:47-58`；`acl-proxy-operations.ts:153-172`）。
- iam 侧挂的是 `AuthTokenGuard + TenantContextGuard`（`IAM/components/page/custom-app.resolver.ts:68-69`）：
  - 必须带 `sid` 头。
  - 如果带了 `uid` 头，必须等于令牌里的账号 UUID（`IAM/common/auth/frontend-identity.service.ts:56-60`）。Kumi 发的 `uid` 是 `newPtengineLogin` 返回的 `id`，也就是账号 UUID（`K/server/integrations/ptengine/client.ts:166`；代理补头见 `proxy.ts:326`），所以一致。
  - 账号必须是这个 sid 的有效成员（`account_profile`，`frontend-identity.service.ts:74-85`）。
- create 本身**不判 ACL、不判管理员、不查套餐、不看任何开关**（`IAM/services/custom-app.service.ts:540-654`）。

**运行时路由（类级 `AuthenticationGuard`）**
- 身份取 `req.user.id`，再加 `sid` 头（`BE/custom-app/runtime/runtime.controller.ts:24-25, 497-503`）。
- 写操作经 iam 判 `Perm.WRITE`；没有权限时折成 404（`runtime.service.ts:247-251`；`runtime.controller.ts:535-541`）。
- 平台未配置时返回 503（`runtime-config.ts:22-24`）。

**全局 `Profile2FAGuard`**
- Kumi 带了 `ptengine-page-path: /<sid>/kumi`，所以会被检查（`BE/app.module.ts:263-267`；`profile-2fa.guard.ts:61-64`）。
- 档案开了二次验证时，处理方式与 LAUNCH-CHECKLIST 第 97 行相同。

**审计**
- 所有操作人都记成导入人的账号（`runtime.service.ts:152-153`）。Ptengine 侧看不出是 Kumi 代发的，也看不出是哪个 Kumi 用户（Q P3）。

### 2.3 灰度名单：「导入档案即初始化」对应用平台成立吗

**成立，但有条件。**

| 闸 | 在哪 | 对 Kumi 的影响 |
|---|---|---|
| `VITE_CUSTOM_APP_EMAILS` 邮箱白名单 | **只在前端**。注释里写明「服务端硬校验尚未实施」（`FB/hooks/useFeatureFlag.ts:32-41`；`FB/views/apps/shared/CustomAppGate.tsx:18-22`） | 不影响服务端调用 |
| `CUSTOM_APP_BUILDER_PROFILE_IDS` | 只挡 builder 令牌和 `internal/builder/*`（`BE/custom-app/builder/builder-entitlement.ts:28, 54-57`） | Kumi 不走这条路，不影响 |
| `CUSTOM_APP_AI_PROFILE_IDS` | 只决定 App Token 里要不要放 `ai:invoke`（`runtime.service.ts:672-674, 717-719`） | Kumi 不申请 `ai:invoke`，不影响 |
| 套餐 / np-package | custom-app 里只用于热图配额（`BE/custom-app/heatmap/heatmap-link-bridge.controller.ts:139`） | 不影响建应用和发布 |
| v2 平台配置 | 环境级配置：`CUSTOM_APP_PLATFORM_URL`、`ACTOR_ASSERTION_SECRET`（`runtime-config.ts:22-24`），没有按 profile 的名单 | 要确认 devxbackend 和正式环境都已配置（P2） |
| 写类 scope 的同意 | 只有 profile 管理员能授予（`IAM/common/perm/profile-admin.ts:27-33`；`custom-app-consent.service.ts:375-377`）。本工作区自建应用的读类 scope 免同意（`:98-106`） | Kumi 生成的应用只申请读类 scope，就不需要同意 |

成立的条件：

1. 导入人是该档案的有效成员。导入时已经保证（`K/server/integrations/ptengine/auth.ts:171-204`）。
2. 应用只申请读类 scope。
3. Ptengine 暂不加服务端硬闸。注释明说会加，加了之后 Kumi 发布就会失败。这是**最大的不确定性**，列为 P1。

### 2.4 代理白名单要加的接口

**为什么不能直接放开现有代理**
- 现有代理只收 JSON、正文上限 2MB、只允许 POST、GraphQL 只收 query（`K/server/integrations/ptengine/proxy.ts:274-288`、`:26`）。
- LAUNCH-CHECKLIST 第 99 行规定：写接口要逐项核对，要求编辑权限、确认和审计，按 id 写的接口先用 Kumi 资产记录认归属，multipart 要解析字段核对 sid。

**修订做法**
- 浏览器能访问的 `/api/ptengine/:id/*` 代理**仍然只读**。
- 新增服务端内部客户端 `server/integrations/ptengine/apps.ts`，只由 Kumi 自己的应用接口调用，复用 `forward` 的身份补头、限流和凭证失效处理（`proxy.ts:316-331, 335-360, 413`）。
- 宿主桥用到的运行时读接口，加进代理的读白名单。

**A. 写接口（只在服务端内部客户端里）**

| 接口 | 用途 | Ptengine 侧校验 | Kumi 侧要补 |
|---|---|---|---|
| GraphQL `lpxCreateCustomApp(name, description, icon, slugBase)`（`FB/api/custom-app.ts:116-120, 654-668`） | 建应用 | 成员身份（§2.2） | 应用资产的编辑权限 + 档案查看权限；记录返回的 appId 并绑定档案 |
| GraphQL `lpxUpdateCustomApp` | 名称 / 图标 / 描述 | WRITE | 只操作 Kumi 登记过的 appId |
| GraphQL `lpxDeleteCustomApp` | 彻底删除 | WRITE | 跟随 Kumi 资产的彻底删除 |
| GraphQL `lpxSetCustomAppStatus` | 停用 / 恢复（无后端） | WRITE | 同上 |
| `POST /api/custom-app/:appId/runtime/versions`（multipart 字段 `file`，≤ 100 MiB，同内容幂等返回 200）（`BE/custom-app/runtime/runtime.controller.ts:31-52`；`runtime-config.ts:37`） | 上传版本 | WRITE | **独立的上传通道**：包由 Kumi 自己打出来（不收调用方的 multipart），大小上限单独设，先解析 manifest 核对 `kumi` 扩展和 scope |
| `POST .../runtime/versions/:versionId/publish`（SSE，180 秒）（`:55-73`） | 发布 | WRITE | 把 SSE 进度转成工具进度；失败步骤按人话说明 |
| `POST .../runtime/rollback {versionId}`（`:75-87`） | 回到旧版本 | WRITE | 应用资产的编辑权限 |
| `PUT .../runtime/status {published\|paused}`（`:99-112`） | 停用 / 恢复（有后端） | WRITE | 只有作者 |
| `DELETE .../runtime`（`:114-117`） | 删除运行时 | WRITE，404 按幂等处理 | 跟随彻底删除 |
| （以后）`PUT/DELETE .../runtime/secrets|config`（`:146-224`） | 应用密钥 / 配置 | WRITE | 本期不开。Kumi 生成的应用暂不允许需要密钥的后端 |

**B. 宿主运行时读接口（加进读白名单，供 Kumi 宿主桥使用）**

| 接口 | 对应 PtApp 方法 | 说明 |
|---|---|---|
| `POST /api/custom-app/data-query`（必须带 `appId`）（`BE/custom-app/data-query/custom-app-data-query.controller.ts:53-243`） | `data.query` | 必须核对 appId 是 Kumi 登记在这个档案下的应用。注意：iam 里不存在的 appId 会被判成 `exempt`、跳过 scope 检查（`:22, 234`），这是 Ptengine 侧的漏洞，Kumi 不能依赖它 |
| `GET /api/custom-app/data-query/schema`（`FB/api/custom-app.ts:1318`） | `data.describe` | 现有代理只收 POST，需要单独放开这一个 GET |
| `POST /api/custom-app/:appId/runtime/token`（`runtime.service.ts:620-731`） | `auth.getAppToken` | 严格说是签发，没有业务副作用。409 `PT_CONSENT_REQUIRED` 由 Kumi 显示「需要档案管理者在 Ptengine 里授权」 |
| `POST /api/custom-app/asset-read`（`FB/api/custom-app.ts:1136-1138`） | `asset.list/sharedWithMe/get` | |
| `POST /api/custom-app/heatmap-capture`、`.../get`（`:1288, 1305`） | `heatmap.capture/getCapture` | 消耗热图配额，可放到第二批 |

`heatmap.open`、`subscriptions.open` 依赖 Ptengine 自己的界面（热图浮层、订阅抽屉，见 `FB/views/apps/host/hostHeatmap.ts:4`、`useSubscriptionsHost.tsx:18`）。Kumi 宿主对这两个方法返回 `PT_METHOD_NOT_ALLOWED`，或者打开 Ptengine 对应的页面。

**C. 风险**

| 风险 | 说明 | 缓解 |
|---|---|---|
| 权限放大 | 档案凭证能写导入人在这个 profile 下有 WRITE 的**所有**应用，包括他在 Ptengine 里自己建的 | Kumi 只允许操作 `pt_apps` 表里登记过、`profileAssetId` 匹配的 appId；不提供「列出 Ptengine 全部应用」的接口 |
| 身份不可追溯 | Ptengine 审计里只有导入人（§2.2） | Kumi 审计记录「Kumi 用户 + 档案 + appId + 操作」；向 Ptengine 申请一个可以标注代发方的头（P3） |
| 导入人离职或被撤权 | 凭证失效后不能再发布，已发布的应用 owner 仍然是他 | 档案标「需要重新连接」（`K/server/integrations/ptengine/profiles.ts:96-114`）。换人重新连接后，新账号对旧应用**没有 WRITE**，这是新问题（P6：能否转移 owner，或分享 WRITE 给档案管理员组） |
| 服务端硬闸上线 | 发布全部失败 | P1。Kumi 侧把 403 / 新错误码翻译成「Ptengine 暂未给这个档案开通自定义应用」 |
| 2FA | 档案开了二次验证时，写操作被 `Profile2FAGuard` 拦下 | 沿用现有提示 |
| 包内容 | 包由 Agent 生成，可能夹带凭据 | 打包前做密钥扫描（复用落地页发布的检查）；包里禁止出现 Kumi 域名 |
| SSE 中断 | 多节点下请求断了，发布状态未知 | 发布结果以 `GET runtime/versions` 的状态为准；进度写库，可以恢复（符合「后台写可恢复」） |

---

## 3. 应用与档案的关系

- **Ptengine 侧**：应用属于一个 profile（`profileId = sid`），owner 是创建者（`IAM/services/custom-app.service.ts:608-624`）。运行时要求 `app.profileId === 当前 sid`，不能跨 profile（`~:791`）。claims 里的 `wid` 现在等于 `sid`（`runtime.service.ts:723-724`）。
- **Kumi 侧**：应用是一种资产，**必须且只绑定一个档案**，就像 §15.1 里的「域名属于且只属于一个档案」。

**档案怎么定（按 §15.1「只有一个档案时默认、无处需选」）**

| 情况 | 做法 |
|---|---|
| 工作空间只有一个可见档案 | 自动用它，不出现选择 |
| 有多个档案 | 按顺序推断：对话里 @ 了档案 → 当前本体设置的 Ptengine 站点（`ptengine_profile_id`）→ 都推不出，在**搭建会话里问一次**（单选卡片，列出档案名和域名）。这是 §15.1 交互规则新增的一个选择点，理由是应用的托管和取数都按档案划分 |
| 没有档案 | 新建应用的前置条件不满足，提示「先导入 Ptengine 档案」（§6） |

**其它规则**

- **换档案**：不支持迁移。在另一个档案下「复制并重新发布」，得到一个新的 Ptengine 应用。
- **跨站点看板**（例如英国站和日本站对比）：PtApp 的 `data.query` 只能取一个档案的数据，跨站点用 `kumi.ontology.metric`（本体同时挂两个档案作数据源），所以只能在 Kumi 里打开。
- **可见性** = Kumi 资产可见范围 ∩ 能看到绑定的档案。和 §15.1「Kumi 资产可见范围 ∩ 账号可访问的档案」一致；档案凭证本来就能访问。
- **回收站**：档案被应用绑定时不能直接进回收站。`profileDependents` 现在只查本体（`K/server/integrations/ptengine/profiles.ts:209-221`），要加上应用。
- **档案凭证失效**：应用页面本身仍然能加载（静态资源），但取数和发布不可用。页面上方显示「档案需要重新连接」横条，管理者可以点按钮重新连接。

---

## 4. 修订后的分步方案

### 4.1 步骤

| 步 | 内容 | 工作量 |
|---|---|---|
| 1 | **服务端应用写通道** `server/integrations/ptengine/apps.ts`：§2.4 A 表中的接口；只在服务端内部调用；appId 登记表 `pt_apps`（`id = 应用资产 id, profileAssetId, ptAppId, slug, currentVersionId, hasBackend, sourceSha`）；审计；凭证失效、2FA、平台未配置三类错误翻译成人话；上传与 SSE 进度写库、可以恢复 | 4 天 |
| 2 | **代理读白名单加运行时接口**（§2.4 B）+ appId 归属核对 + `data-query/schema` 的 GET 例外；越权失败用例 | 2 天 |
| 3 | **`app-creator` 技能与模板**：PtApp starter v3（固定 tag）+ `kumi.js`（瘦身的 `kumi/invoke` 通道、`kumiAvailable()`、`<KumiOnly>` 兜底）；默认不带后端；只允许读类 scope、禁止 `ai:invoke`、禁止 Kumi 域名；发布前检查扫描 `PtApp.*` / `kumi.*` / `_backend/`，并自动判断 §1.3 三类形态，写进 `manifest.kumi` | 4–5 天 |
| 4 | **Kumi PtApp 宿主** `src/features/apps/PtAppHost.tsx`：握手照抄 `appBridge.ts`（只认来自当前 iframe、origin 等于该应用 slug 子域的消息，剥掉调用里的身份字段，未知方法失败封闭）；Ptengine 方法经代理；`ui.toast/confirm` 用 Kumi 组件；`nav.syncRoute` 映射到 Kumi 路由；`kumi` 通道转 `/api/apps/:ref/invoke`，确认卡复用现有流程；context 注入 `host:"kumi"` | 5–6 天 |
| 5 | **能力管线换应用来源**：`LoadedApp` 的来源加 `pt`（`K/server/engine/apps/installs.ts:35-60`），manifest 从 `manifest.kumi` 读取；`invokeLoaded` 不变；删掉令牌路径（`token` 参数） | 2 天 |
| 6 | **预览**：纯前端应用在沙箱 dev server 里由 Kumi 宿主嵌入；带后端的应用上传草稿版本后打开 `/v/<id>/` | 3 天 |
| 7 | **界面**：全部应用、应用页、应用设置、新建应用的前置条件与档案选择、发布进度、在 Ptengine 打开的引导（§6） | 4–5 天 |
| 8 | **删除旧实现**：WfP 应用脚本发布（保留落地页的 `lp-*`，`K/server/landing-pages/publish.ts`）、分发 Worker 的 `a-` / `s-` 和 `/__kumi/` 分支、`store.ts`、`tokens.ts`、`tool-sign.ts`、`tool-wrapper.ts`、`app-tools.ts`、`store_listings`、`AppTokens`、本地云里的应用工具；迁移脚本删表；更新文档（`APPS.md` 重写，`ARCHITECTURE.md`、`DEPLOY.md`、`API.md`、`.env.example`、LAUNCH-CHECKLIST 第 99 行、帮助站「应用」相关文章三语） | 3–4 天 |

**合计**约 27–31 人日，即 4–4.5 周（1 人）。

**最小闭环**：步骤 1、2、3（纯前端）、4、5 的主干，约 2.5 周。验收方式是「在 Kumi 里一句话做出一个看板，发布到 Ptengine，在 Kumi 和 Ptengine 里都能打开并取到数」。

不再需要原方案的这些部分：第 0 步（已完成）、第 3 步 headless 入口加 JWKS 验签（因裁定取消）、Ptengine 商店集成。

### 4.2 对现有 21 个试用应用的处理

本地库 `kumi_local` 现有 21 个 `asset_apps`、22 个 `app_installs`、1 个 `store_listings`（2026-11-22 只读查询）。系统还没上线，**不做自动迁移**。按权限分组如下：

| 组 | 应用（`nameKey`） | 新模型下 |
|---|---|---|
| 无权限 / 纯展示 | `traffic-dashboard`、`multi-step-survey-demo`、`cse-issue-report` | 可以重新生成为纯 PtApp，两边都能跑 |
| 用 Ptengine 数据 | `ptengine-customer-insight`、`vivaia-jp-weekly-report`（`integrations.call:ptengine` + `agents.chat`）、`ptengine-dashboard`、`vivaia-jp-dashboard` | `data.query` 原生取数，Agent 解读按「部分依赖 Kumi」降级。**适合作为迁移后的首批验收样例** |
| 本体看板 | `ontology-graph`、`walkthrough-spend-board-1/2/3` | 只在 Kumi 打开。走查数据（`walkthrough-*`）直接删除 |
| 表单 / 收集类（数据表） | `event-signup`、`event-signup-6`、`form-collector`、`form-builder`、`simple-form`、`custom-form`、`carousel-config` | 和官方模块「表单」重复（`APPS.md:5-17`），**不重建**，删除 |
| 带工具 | `weekly-report`（3 个工具 + `agents.chat`）、`custom-form`（4 个工具） | 工具能力本期放弃。`weekly-report` 改由 Kumi 的定时任务或自动化完成 |
| 其它 | `geo-monitor`、`ontology-studio`（6 张表 + Agent） | 按需在新会话里以旧源码快照为参考重新生成；不需要的删除 |

做法：

1. 上线新实现前，导出一份清单放进对象存储，30 天后删除。清单内容：应用名、manifest、源码快照 sha、数据表行数。
2. 迁移脚本删除 `asset_apps`、`app_installs`、`store_listings`、`AppTokens`，以及归属于应用的 `asset_tables` 和 `table_rows`；blob 交给保留期回收处理。
3. 用 WfP API 删掉 `a-*` / `s-*` 脚本。
4. 3008 上的走查数据在步骤 8 之前清理。删除属于不可逆操作，执行前先确认。

### 4.3 测试与验收标准

全部用真实模型 + devxbackend + 真实档案数据（测试账号见 `~/.kumi-ptengine-test.env`），按首次使用旅程验收。

1. **搭建**
   - 一句话「做一个看 UTM 来源转化的看板」，走完生成 → 发布前检查 → 建应用 → 上传 → 发布（看得到进度）→ 打开。
   - 5 次里至少 4 次一次通过。对照基线是现有应用的首发成功率，修前修后用同一矩阵。
2. **两边打开**
   - 同一个版本在 Kumi 应用页和 Ptengine `/:sid/apps/:appId` 都能打开并取到数，数字一致。
   - 主题和语言跟随宿主，深链接能恢复。
3. **Kumi 能力只在 Kumi 宿主里可用**
   - 在 Kumi 里，`kumi.ontology.metric` 的数字和出处与 Agent 卡片逐字相同。
   - `kumi.ontology.action` 弹确认卡，拒绝后返回 `rejected`，审计里记的是 Kumi 用户。
   - `kumi.agents.chat` 能流式输出、能取消。
   - 在 Ptengine 里：「部分依赖」的应用正确降级，并且有「在 Kumi 中打开」入口；「只在 Kumi」的应用显示整页引导，点了能新开 Kumi 并定位到这个应用。
4. **权限**
   - 看不到应用或看不到档案的 Kumi 成员：打开得到 404，宿主桥的所有方法都被拒。
   - 伪造 appId（别的档案的、Ptengine 侧非 Kumi 登记的）调 `data-query` / `runtime/token` 返回 403。
   - 请求里带别的 sid 返回 403。
   - 浏览器直接调 `/api/ptengine/:id/rest/api/custom-app/...` 的写接口返回 403。
5. **身份分裂**：两个 Kumi 用户各自写 `kumi.data` 互相看不到；技能生成的带后端应用不按 `sub` 存个人数据（抽查生成代码）。
6. **迭代**：「接着改」恢复源码 → 改 → 发布 v2 → 回到 v1 → 停用 → 恢复 → 彻底删除（Ptengine 侧运行时和应用都删掉）。
7. **档案状态**
   - 凭证失效：应用页出现「需要重新连接」横条，发布被拒，原因用人话说明。
   - 重新连接后恢复；换一个账号重新连接时，对旧应用没有 WRITE，要按 P6 的答复给出提示。
   - 档案被应用绑定时不能进回收站，提示里列出这些应用。
8. **多节点**：双实例轮流处理发布 SSE、宿主调用、续期，结果一致；发布中途杀掉一个节点，状态可以从 `runtime/versions` 恢复。
9. **删除干净**：库里没有旧表；分发 Worker 只认 `lp-*`；`npm run build` 后立即重启 3008，能正常使用。

交互按顶级交互标准验收：§6 的全部状态、两种宽度量几何、键盘焦点；由独立的人复核。

---

## 5. 要问的问题

### 5.1 问 Ptengine 团队

| # | 问题 | 为什么要问 |
|---|---|---|
| **P1** | 「建应用」的服务端硬闸（`useFeatureFlag.ts:32-41` 注释里说的「尚未实施」）什么时候上？上了之后按什么准入：邮箱、profile 名单，还是套餐？Kumi 以档案凭证调用时，能否按 profile 放行，或者给 Kumi 一个服务身份？ | 「导入档案即初始化」能否长期成立，取决于这一条 |
| **P2** | devxbackend 测试环境的 v2 平台（`CUSTOM_APP_PLATFORM_URL` 等）配好了吗？正式环境呢？ | 没配就是 503，无法验收 |
| **P3** | Kumi 用一位导入人的令牌，代表多名 Kumi 用户建应用、发布，Ptengine 审计里都记成导入人。这能接受吗？能否加一个代发方标注头（例如 `x-pt-on-behalf-of: kumi:<user>`）写进审计？ | 合规和追溯 |
| **P4** | App Token 的 TTL 是多少（本地查不到，starter 的 mock 是 300 秒）？允许第三方宿主嵌入 `*.app.ptengine.ai` 吗？生产 Edge 以后会加 `frame-ancestors` 吗？ | 宿主桥能否长期使用 |
| **P5** | 能否在 SDK 的 context 里正式加一个 `host` 字段（或 capabilities），让应用判断运行在哪个宿主？目前靠 SDK 不校验 context 这个实现细节 | 降级逻辑的稳定性 |
| **P6** | 应用 owner 能否转移？或者建应用时自动把 WRITE 分享给 profile 管理员组？否则导入人离开后，换人重新连接，旧应用就再也改不了 | 凭证轮换后的可运维性 |
| **P7** | `manifest.json` 顶层的 `kumi` 扩展字段，平台（正式部署器）会原样保留吗？以后 schema 会改成 `additionalProperties: false` 吗？ | 发布前检查依赖它 |
| **P8** | `/api/custom-app/data-query` 对不存在的 appId 判成 `exempt`、跳过 scope 检查（`custom-app-data-query.controller.ts:22, 234`），这是有意的吗？ | Ptengine 侧的越权面，顺带转告 |
| **P9** | Kumi 搭建的应用以后想上 Ptengine 商店：投稿接口能否由档案凭证调用？Ptengine 自己的 App Builder 和 Kumi 搭建是什么关系（避免两套 AI 生成器并存）？ | 分发与定位 |
| **P10** | `data-query` 每 (sid, appId) 并发 6 个，计数在进程内（`custom-app-data-query.controller.ts:58-61, 113-122`）。Kumi 宿主下所有 Kumi 用户都落在同一个 (sid, appId) 上，多人同时打开很容易触发 429。上限能否按用户计，或者放宽？ | 身份合并带来的容量问题 |
| **P11** | 正式部署器 `custom-app-platform`、`custom-app-frontend` 的源码能否开权限？用来核对 TTL、Edge 响应头和发布流水线 | 现在有几处只能标「未核实」 |

### 5.2 问用户（Kumi 侧裁定）

| # | 问题 | 推荐 |
|---|---|---|
| **U1** | 「应用后端不能调 Kumi」是否也排除**反方向**，即 Kumi 服务端拿 App Token 主动调应用后端（Agent 把应用路由当工具用、Kumi 往应用里推数据）？ | 本期不做；裁定先按「只禁应用 → Kumi」理解，等有真实需求再定 |
| **U2** | Kumi 搭建的应用是否也在 Ptengine 里分享给团队（`lpxShareCustomAppToTeam`）？ | 不分享。谁能用只看 Kumi（§15.2）；在 Ptengine 里只有导入人能看到 |
| **U3** | 21 个试用应用按 §4.2 删除或重建，可以吗？（删除不可逆） | 按 §4.2 执行，先导出清单 |

---

## 6. 静态稿应包含的页面与状态

界面上一律说「应用」「档案」，不出现 PtApp、Workers 这类技术或供应商名词。「Ptengine」只在「在 Ptengine 中打开」这类必须说明位置的地方出现。

1. **全部应用（列表）**
   - 状态：有应用 / 空状态（一句话说明能做什么 +「新建应用」）/ 加载中。
   - 每行显示：名称、图标、绑定的档案（多档案时才显示）、在哪能用（「Kumi 与 Ptengine」或「仅 Kumi」）、最近发布时间、状态（已发布 / 已停用 / 发布失败 / 档案需要重新连接）。
   - 宽屏和窄屏各一版。
2. **新建应用入口（首页输入框「+」→ 做应用）**
   - 前置条件分支：没有导入档案 → 引导「导入 Ptengine 档案」（同一个对话里完成，不跳页）；档案需要重新连接 → 引导重新连接；执行服务没开 → 说明原因并给出处理方式。
   - 多档案时，在会话里出现档案单选卡片（档案名 + 域名，已推断出的预选）。
3. **搭建会话**
   - 生成中；发布前检查结果（申请了哪些数据权限，判定为「两边都能用 / 仅 Kumi / 部分降级」，用人话说明）。
   - 发布进度：上传 → 发布的各步。失败时显示失败在哪一步、原因、「重试」。
   - 发布成功卡片：打开 / 在 Ptengine 中打开 / 接着改。
4. **预览**：纯前端应用的实时预览；带后端应用的草稿版本预览；预览里调用 Kumi 能力时的确认卡；预览加载失败。
5. **应用页（Kumi 宿主）**
   - 正常；加载中；页面打不开（超时、发布被停用）。
   - 档案需要重新连接的横条（管理者看到按钮，其他人看到「请联系 X」）。
   - 档案开了二次验证的提示。
   - `kumi.*` 写操作的确认卡；权限未授予时的「授予」引导；首次使用 Kumi 能力时的授权说明。
   - Ptengine 侧需要管理员同意时（`PT_CONSENT_REQUIRED`），提示「需要档案管理者在 Ptengine 里同意」。
   - 宽屏和窄屏各一版。
6. **应用在 Ptengine 里打开（应用内的模板态，属于应用包的一部分）**
   - 部分降级：控件隐藏或禁用，旁边一行「在 Kumi 里打开可以…」并带链接。
   - 仅 Kumi：整页引导（应用名、一句说明、「在 Kumi 中打开」）。
7. **应用设置**
   - 基本信息（名称、图标、描述，同步到 Ptengine 时的保存状态和失败重试）。
   - 绑定档案（只读，附「在其他档案复制一份」）。
   - 谁能用（Kumi 可见范围）。
   - 权限两组：数据权限（Ptengine 读类）、Kumi 权限（Agent、本体、数据表）。
   - 版本列表与「回到这个版本」；停用 / 恢复；彻底删除确认（列出会一起删除的数据表）。
   - 非作者看到的只读态。
8. **档案详情**：新增「绑定的应用」一栏；移到回收站被阻止时的依赖列表（本体 + 应用）。
9. **会话里的「打开应用」卡片**：取代原来的内联界面；点开后在侧栏打开，或跳到应用页。
10. **侧栏固定**：已固定的应用、应用被停用或删除后的失效态。

每个页面都要覆盖全部状态（空 / 加载 / 错误 / 无权限 / 档案失效），并标出键盘焦点顺序。多窗口叠加的地方（确认卡叠在应用页上、侧栏应用和会话并排）要量几何，检查遮挡和显示不全。
