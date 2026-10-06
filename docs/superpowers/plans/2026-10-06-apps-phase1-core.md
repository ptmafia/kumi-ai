# 应用即扩展 · 阶段 1（应用核心）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 应用成为一等能力：Agent 用内置技能 `app-creator` 做出带 manifest 的应用并发布，创建者自动安装并固定到菜单；应用在 Studio 内的 AppFrame 里运行，经宿主转发以当前用户身份调用能力清单（Agent 对话、应用数据、资产、用户信息）；空间内分享与「探索应用」。

**Architecture:** 服务端新增 `server/studio/apps/`（manifest、安装、能力清单、应用数据、路由），HTTP 入口 `/api/apps/*` 由 `api.ts` 委托；应用资产仍是 `artifact/format:"app"`，加 manifest/ownerId/visibility/version，可见性在 `store.ts` 的 `resource()/resources()` 里统一过滤。前端新增 `src/features/apps/`（纯函数模型 + 宿主桥 + 页面）与 `src/components/AppFrame.tsx`。SDK 是零依赖 ESM（`studio-sdk.js`），随内置技能模板打包进应用；传输层抽象，v1 为 postMessage。

**Tech Stack:** TypeScript、node:test、TypeORM（sqlite/pg/mysql 三方言迁移）、zod、React、playwright-core（真实 Chrome）、Cloudflare Workers for Platforms。

**Spec:** `docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md`（§2–§6）

## Global Constraints

- 用户授权：直接执行、只验收最终交付；系统未上线，不做向前兼容（旧数据 / 旧字段不写兼容分支）。
- 提交只用精确路径：`git commit -m "…" -- <paths>`；提交信息结尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 凭据（.env 里的 CF_*、E2B key）不得写进任何被跟踪的文件。
- 上限（spec §2.3 / §4.2）：`app_data` 单值 ≤ 256 KB、每 `(appRef, workspaceId)` 总量 `APP_DATA_MAX_BYTES` 默认 20 MB；key ≤ 200 字符；`APP_INVOKE_PER_MINUTE` 默认 120；`assets.read` 单次 ≤ 10 MB。
- 权限名只能取能力清单注册过的：`user.read`、`agents.chat:<插槽>`、`data.user`、`data.shared`、`assets.read`、`assets.write`。
- `manifest.backend` 非 null → 发布报错「暂不支持应用后端」。
- 审批只在 Studio 里由用户确认，应用没有批准接口。
- 设计规范规则 5：iframe 只在 `AssetFrame.tsx`（`sandbox="allow-scripts"`）与新增的 `AppFrame.tsx`（固定的 sandbox 串）里。
- 全量 `npm test` 与 `npm run build` 必须通过；内置技能改动后 `npm run gen:skills`。

## Review Focus

1. 伪造来源的 postMessage（别的 frame、或 origin 不等于应用发布地址）→ 宿主一律忽略，不发任何请求（Task 12 真实 Chrome 测试）。
2. 查看者（viewer）安装了带 `agents.chat` / `assets.write` 的应用 → 调用被拒「当前成员只有查看权限」（Task 5/6 测试）。
3. 同一空间两个用户发布同名应用 → 后者被拒，不覆盖别人的应用（Task 3 测试）。
4. 应用更新后多申请了权限 → 新权限在确认前被拒、旧权限照常（Task 4 测试）。
5. 取消分享后非作者打开 / 调用 → 403 说明「应用已不再分享」，数据保留，重新分享即恢复（Task 4/7 测试）。

---

### Task 1: 数据库——`app_installs`、`app_data`、`sessions.appRef`

**Files:**
- Create: `server/db/migrations/1758000009000-Apps.ts`
- Modify: `server/db/entities.ts`（新增 `AppInstalls`、`AppData` 实体与行类型；`SessionRow` 加 `appRef: string | null`）
- Modify: `server/db/data-source.ts`（注册迁移）
- Modify: `tests/helpers/db.ts`（`TABLE_ENTITY` 加 `app_installs`、`app_data`）
- Test: `tests/db-migration-apps.test.ts`

**Interfaces:**
- Produces: `AppInstallRow = { id, workspaceId, userId, appRef, pinned: boolean, position: number, grantedScopes: string, grantedVersion: number, agentBindings: string, toolAgents: string, createdAt, updatedAt }`；`AppDataRow = { appRef, workspaceId, userId, key, value: string, size: number, updatedAt }`；导出 `AppInstalls`、`AppData`。

- [ ] Step 1：写测试：插入 / 读回 `app_installs`（唯一约束 `(workspaceId,userId,appRef)` 重复插入抛错）、`app_data`（复合主键）、`sessions.appRef` 可写可空；迁移再跑一次 `up` 幂等。
- [ ] Step 2：`node --import tsx --test tests/db-migration-apps.test.ts` → FAIL（表不存在）。
- [ ] Step 3：按 `1758000006000-RunCommands.ts` 的三方言写法建表：`app_installs`（id 主键，唯一索引 `uq_app_installs_user_app (workspaceId,userId,appRef)`），`app_data`（主键 `(appRef,workspaceId,userId,key)`，`value` 用 BIG 类型，`size` INTEGER），`sessions` 加 `appRef` KEY 可空（按 1758000008000 的 `has` 判断写法）。实体同步加列。
- [ ] Step 4：测试 PASS；`npm test` 中 db 相关全绿。
- [ ] Step 5：提交。

### Task 2: AppManifest

**Files:**
- Create: `server/studio/apps/manifest.ts`
- Test: `tests/apps-manifest.test.ts`

**Interfaces:**
- Produces:
  - `type AppManifest = { manifestVersion: 1; name: string; description: string; icon?: string; entry: string; agents: Record<string, { description: string }>; permissions: string[]; tools: unknown[]; network: string[]; backend: null }`
  - `parseManifest(raw: unknown): AppManifest`（非法抛 `fail(400, 原因)`）
  - `defaultManifest(name: string, description?: string): AppManifest`
  - `KNOWN_SCOPES = ["user.read","data.user","data.shared","assets.read","assets.write"]`，`agentSlotOf(scope): string | undefined`（`agents.chat:writer` → `writer`）
  - `scopeLabel(scope, manifest): string`（中文说明，供授权页与审计）

- [ ] Step 1：测试：合法示例（spec §2.4）通过；未知字段、未知权限、`agents.chat:x` 未声明插槽、插槽名非 `[a-z][a-z0-9_-]{0,31}`、`backend` 非 null（「暂不支持应用后端」）、`entry` 非 `/` 开头均被拒；`defaultManifest` 无权限；`agentSlotOf` 解析；权限去重。
- [ ] Step 2：运行 → FAIL。
- [ ] Step 3：zod `strict()` 实现；`tools` 阶段 1 只允许空数组（「应用工具在后续版本开放」）、`network` 同理。
- [ ] Step 4：PASS。Step 5：提交。

### Task 3: 应用资产的所有者、可见性、版本

**Files:**
- Modify: `server/store.ts`（`artifactSchema` 的 app 分支加 `manifest`、`ownerId`、`visibility`、`version`；`resource()` / `resources()` 按 spec §2.1 过滤不可见的应用）
- Modify: `server/studio/cloudflare-publish.ts`（`AppAssetData` 加字段；`publishFilesAsApp` 写 `ownerId`、`visibility`（新建 private，更新保留）、`version`（新建 1，更新 +1）、`manifest`（参数传入，缺省 `defaultManifest`）；同空间同 scriptName 已存在且 `ownerId !== ctx.userId` → `fail(409, "这个应用名已被同空间的其他成员使用，换个名字")`）
- Test: `tests/apps-visibility.test.ts`；更新 `tests/studio-cloudflare-publish.test.ts`、`tests/assets.test.ts` 的 app 资产夹具

**Interfaces:**
- Consumes: Task 2 `AppManifest`、`defaultManifest`。
- Produces: `AppAssetData` 新增 `manifest: AppManifest; ownerId: string; visibility: "private" | "workspace"; version: number`；`publishFilesAsApp(ctx, cfg, name, files, meta & { manifest?: AppManifest })`；`isAppVisible(ctx, data): boolean`（store.ts 导出）。

- [ ] Step 1：测试（两个成员 A、B 同空间）：A 发布 → A 的 `resources()` 有、B 没有、B `resource(id)` 404；改 `visibility: "workspace"` 后 B 可见；B 发布同名 → 409；A 重新发布 → version 2、visibility 保持。
- [ ] Step 2：FAIL。Step 3：实现。Step 4：PASS + 相关旧测试改夹具后全绿。Step 5：提交。

### Task 4: 安装、授权、插槽、目录

**Files:**
- Create: `server/studio/apps/installs.ts`
- Test: `tests/apps-installs.test.ts`

**Interfaces:**
- Consumes: Task 1 实体，Task 3 可见性。
- Produces:
  - `type AppRef = \`res:${string}\``；`parseAppRef(s): AppRef`（非法 400）
  - `type LoadedApp = { ref: AppRef; asset: Resource<AppAssetData>; manifest: AppManifest; url: string; version: number; ownerId: string; visibility; available: boolean; unavailableReason?: string }`
  - `loadApp(ctx, ref): Promise<LoadedApp>`（不可见 404；已下线 / 取消分享对非作者 → `available:false` + 原因）
  - `getInstall(ctx, ref)`、`install(ctx, ref, { agentBindings?: Record<string,string> }): Promise<AppInstallState>`（授权 = manifest 全部权限，记录 `grantedVersion`；插槽绑定必须是本空间存在的 Agent）、`uninstall(ctx, ref)`、`updateInstall(ctx, ref, { pinned?, position?, revoke?: string[] })`
  - `type AppInstallState = { installed: boolean; pinned: boolean; position: number; grantedScopes: string[]; pendingScopes: string[]; agentBindings: Record<string,string>; unboundSlots: string[] }`
  - `effectiveScopes(app, install): string[]`（granted ∩ manifest.permissions）
  - `catalog(ctx): Promise<AppSummary[]>`，`type AppSummary = { ref; name; description; iconUrl?: string; url; ownerId; ownerName; version; visibility; installs: number; installed: boolean; pinned: boolean; mine: boolean; available: boolean }`
  - `pinnedApps(ctx): Promise<{ ref; name; iconUrl?: string; position }[]>`
  - `setVisibility(ctx, ref, v)`（只有作者或空间所有者）
  - `autoInstallForCreator(ctx, ref, agentBindings)`
  - `removeAppEverywhere(ctx, assetId)`（删安装与数据）

- [ ] Step 1：测试：作者发布后 `autoInstallForCreator` → installed/pinned、无 pending；B 在分享前 `install` 404、分享后可装且需绑定插槽（未绑定 → `unboundSlots`）；更新版本多一个权限 → `pendingScopes` 有它，`effectiveScopes` 不含；再 `install` 确认后 pending 清空；取消分享 → B `loadApp` `available:false`；`catalog` 的 mine / installed / installs 计数；`pinnedApps` 按 position；`removeAppEverywhere` 清干净。
- [ ] Step 2–5：FAIL → 实现 → PASS → 提交。

### Task 5: 能力清单与调用管线（user / data / assets）

**Files:**
- Create: `server/studio/apps/capabilities.ts`（注册表 + `invokeCapability`）、`server/studio/apps/app-data.ts`
- Test: `tests/apps-capabilities.test.ts`

**Interfaces:**
- Consumes: Task 4 `loadApp`、`getInstall`、`effectiveScopes`。
- Produces:
  - `type Capability<A> = { name: string; scope(args: A, app: LoadedApp): string; schema: z.ZodType<A>; stream?: boolean; handler(c: InvokeContext, args: A, emit: (chunk: unknown) => void): Promise<unknown> }`
  - `type InvokeContext = { ctx: Context; app: LoadedApp; install: AppInstallState; signal?: AbortSignal }`
  - `registerCapability(c)`、`capabilityNames()`、`invokeCapability(ctx, ref, name, rawArgs, emit, signal): Promise<unknown>`——依次：未知能力 400；`loadApp` 可用；已安装；scope ∈ effectiveScopes 否则 403「应用没有获得「…」权限」；速率 429；执行；审计 `app.invoke`（{ref, capability, ok}）。
  - `app-data.ts`：`dataGet/dataSet/dataList/dataDelete(ref, workspaceId, userId|"", key…)`，单值 / 总量上限。
  - 能力：`user.get`（{user:{id,name}, workspace:{id,name}, role}）、`data.get/set/list/delete`（args.scope: "user"|"shared"）、`assets.list/read/save`（save 走 `requireEdit`）。

- [ ] Step 1：测试：未安装 403；缺权限 403；`data.user` 按用户隔离、`data.shared` 共享；超单值 / 总量 413；`assets.read` 看不到别人的私有应用；viewer `assets.save` 403；超速 429；审计写入。
- [ ] Step 2–5。

### Task 6: `agents.chat` 与运行事件跟随

**Files:**
- Create: `server/studio/run-follow.ts`（`followRunEvents(ctx, runId, onEvent, { after, signal }): Promise<void>`，从 `api.ts` 的 `streamRunEvents` 抽出轮询逻辑；`streamRunEvents` 改为调用它）
- Create: `server/studio/apps/agents-capability.ts`
- Modify: `server/api.ts`（导出 / 抽出 `createSession(ctx, agentId, name, { appRef? })` 到 `server/studio/sessions.ts` 已有模块或新函数；`streamRunEvents` 改用 `followRunEvents`）
- Test: `tests/apps-agents-chat.test.ts`

**Interfaces:**
- Produces: 能力 `agents.chat`（stream）：args `{ slot: string; input: string; sessionId?: string }`；scope `agents.chat:<slot>`；插槽解析为 `install.agentBindings[slot]`（未绑定 409）；`requireEdit`；新会话写 `appRef`；`sessionId` 只能续本应用的会话（`appRef` 相同，否则 403）。流式片段：`{kind:"delta", text}`、`{kind:"tool", name, status:"started"|"finished"}`、`{kind:"approval_pending", actionId, name}`、`{kind:"approval_decided", actionId, approved}`；返回 `{ sessionId, runId, status, text }`（text = 最后一条 assistant 消息）。

- [ ] Step 1：测试（demo provider 运行，参照现有 run 测试夹具）：调用返回最终文本与 sessionId；会话 `appRef` 正确；续聊别的会话 403；viewer 403；未绑定插槽 409；SSE 现有测试仍通过。
- [ ] Step 2–5。

### Task 7: HTTP 路由与 bootstrap

**Files:**
- Create: `server/studio/apps/routes.ts`（`handleAppsApi(req, res, ctx, parts, method, url): Promise<boolean>`）
- Modify: `server/api.ts`（`parts[0]==="apps"` 委托；bootstrap 加 `apps: { pinned }`；删除 app 资源时 `removeAppEverywhere`）
- Modify: `shared/types.ts`（`Bootstrap.apps`、`AppSummary`、`AppDetail`、`AppInstallState`、`AppManifest` 前端类型）
- Test: `tests/integration.test.ts` 新增用例

**Interfaces:**
- 路由：`GET /apps` → `AppSummary[]`；`GET /apps/:ref` → `AppDetail = AppSummary & { manifest; install: AppInstallState; agents: {id,name}[]（本空间可绑定的 Agent）; unavailableReason? }`；`POST /apps/:ref/install {agentBindings?}`；`DELETE /apps/:ref/install`；`PATCH /apps/:ref/install {pinned?, position?, revoke?}`；`PATCH /apps/:ref {visibility}`；`POST /apps/:ref/invoke {capability,args}` → 非流式 `{value}`，流式 `text/event-stream`（`data: {"chunk":…}` / `data: {"done":true,"value":…}` / `data: {"error":{status,message}}`）。

- [ ] Step 1：集成测试：A 发布（直接 `publishFilesAsApp` + `autoInstallForCreator` 夹具或经 `/assets/:id/publish`）→ bootstrap pinned 有它；B 看不到 → 分享 → B `GET /apps` 推荐里有 → 安装 → invoke `data.set/get`；取消分享 → B invoke 403；删除应用 → 安装与数据清空；invoke 流式 `agents.chat` SSE 收到 done。
- [ ] Step 2–5。

### Task 8: 发布链路接入 manifest

**Files:**
- Modify: `server/studio/tools.ts`（`publish_app`：从发布目录及其上两级找 `studio-app.json` → `parseManifest`；新参数 `agents?: Record<string,string>`（缺省：每个插槽绑定当前 Agent）；发布后 `autoInstallForCreator`；返回加 `appUrl: "#/apps/res:<id>"`、`version`）
- Modify: `server/studio/cloudflare-publish.ts`（`publishAsset`：HTML 资产用 `defaultManifest(资产名)`）
- Modify: `src/features/conversation/model.ts`、`Transcript.tsx`（应用卡片「打开」→ `#/apps/…`）
- Test: `tests/studio-cloudflare-publish.test.ts` 新用例

- [ ] Step 1：测试：沙箱目录带 `studio-app.json`（含 `agents.chat:writer`）→ 资产 manifest 正确、创建者已安装且插槽绑定当前 Agent；manifest 非法 → 工具返回错误且未发布；`backend` 非 null 报「暂不支持应用后端」。
- [ ] Step 2–5。

### Task 9: SDK 与内置技能 `app-creator`

**Files:**
- Create: `server/studio/builtin-skills/app-creator/SKILL.md`
- Create: `server/studio/builtin-skills/app-creator/templates/vite-ts/{package.json,index.html,vite.config.ts,tsconfig.json,studio-app.json,public/icon.svg,src/main.ts,src/style.css,src/studio-sdk.js,src/studio-sdk.d.ts}`
- Modify: `server/studio/builtin-skills.ts`（`APP_CREATOR_NAME`）、`server/studio/wiring.ts`（沙箱工具 + 发布可用时带上 app-creator）、`server/studio/builtin-skills.generated.ts`（`npm run gen:skills`）
- Test: `tests/app-sdk.test.ts`（SDK 协议，用假 window 对）、`tests/studio-builtin-skills.test.ts`（或现有对应测试）新增 app-creator 用例

**Interfaces:**
- SDK（`studio-sdk.js`，零依赖 ESM）：`createStudio({ transport? }) → studio`；`studio.ready(): Promise<{protocol, appRef, version}>`；`studio.user.get()`；`studio.agents.chat(slot, input, { sessionId?, onDelta?, onEvent?, signal? })`；`studio.data.user.get/set/list/delete`、`studio.data.shared.*`；`studio.assets.list/read/save`；`studio.invoke(capability, args, { onChunk? })`；默认 `studio` 实例导出。`PostMessageTransport(target = window.parent)`。错误为 `StudioError {status, message}`。
- 协议常量：`PROTOCOL = 1`；消息：`studio:hello` / `studio:welcome` / `studio:request {id, capability, args}` / `studio:chunk {id, chunk}` / `studio:response {id, ok, value|error}` / `studio:cancel {id}`。

- [ ] Step 1：SDK 测试：握手、请求响应配对、流式 chunk → onDelta、错误转 StudioError、协议版本不符报错、cancel 发送；app-creator 在条件满足时随运行加载、模板文件齐全（含 SDK 与 manifest 合法——用 `parseManifest` 校验模板里的 studio-app.json）。
- [ ] Step 2–5（含 `npm run gen:skills`）。

### Task 10: 前端模型、路由、宿主桥（纯逻辑）

**Files:**
- Modify: `src/app/routes.ts`（`{name:"apps", tab:"discover"|"mine"|"installed"}`、`{name:"app", ref}`；hash `#/apps`、`#/apps/<tab>`、`#/apps/res:…`）
- Create: `src/features/apps/model.ts`（权限中文标签、目录分组、菜单排序）
- Create: `src/features/apps/bridge.ts`（`createHostBridge({ frame, appOrigin, appRef, invoke, onApproval })`：校验 source+origin、握手、转发、流、取消、拦截 `approval_pending`）
- Test: `tests/apps-frontend-model.test.ts`、`tests/apps-bridge.test.ts`（假 window / MessageEvent）、`tests/routes.test.ts` 补充

- [ ] Step 1–5：测试先行：伪造 source / origin 的消息被忽略；未握手前的请求被拒；流式片段按 id 转发；`approval_pending` 交给 onApproval 且仍转发给应用；路由往返。

### Task 11: 前端界面

**Files:**
- Create: `src/components/AppFrame.tsx`（`<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" src={url}>`；只接受 https）
- Modify: `tests/design-lint.test.ts`（规则 5：`AppFrame.tsx` 例外，要求每个 iframe 恰为上述 sandbox 串；`allow-same-origin` 只允许出现在 AppFrame）
- Create: `src/features/apps/{AppPage.tsx, AppBar.tsx, AppConsent.tsx, ExplorePage.tsx, AppCard.tsx, AppIcon.tsx}`
- Modify: `src/app/Sidebar.tsx`（「应用」分组：固定的应用 + 探索应用）、`src/app/RouteView.tsx`
- Modify: `src/features/assets/FileAsset.tsx`、`AssetDetailPage.tsx`、`AssetsPage.tsx`（「打开应用」、作者的分享开关）
- Modify: `src/app/SessionList.tsx`（来自应用的会话显示应用徽标）
- Test: `tests/apps-ui.test.ts`（静态渲染：侧边栏分组、探索页三个页签、授权页列权限与插槽选择、应用栏审批提示）

- [ ] Step 1–5。

### Task 12: 真实浏览器：SDK ↔ 宿主桥

**Files:**
- Test: `tests/apps-bridge-browser.test.ts`（playwright-core + 系统 Chrome；两个本地 HTTP 源模拟 Studio 与应用，应用页加载真实 `studio-sdk.js`，宿主页加载打包后的 `bridge.ts`（esbuild 即时打包））

- [ ] Step 1：用例：握手成功并完成一次 `data.get`（宿主侧 invoke 用假实现）；第三个源的 frame 发同样的消息 → 宿主不调用 invoke；应用改写 `location` 到别的源后发消息 → 被忽略；流式 chunk 到达。
- [ ] Step 2–5。

### Task 13: 文档、真实 Cloudflare 验收、合并

- [ ] `docs/APPS.md`：应用模型、manifest、SDK、能力清单、权限、分享。
- [ ] 真实环境（.env 的 CF 配置，E2B 或 Cloudflare 沙箱，demo 以外需要真实模型时用工作空间已配置的 provider；没有可用模型时用 SDK 直接驱动 publish + invoke 的进程内脚本）：做出一个调用插槽 Agent 并读写数据的应用 → 发布 → 菜单出现 → B 安装 → 调用；清理探测资源。
- [ ] 全量 `npm test`、`npm run build`；合并 main（`--no-ff`），main 上再跑一遍。
