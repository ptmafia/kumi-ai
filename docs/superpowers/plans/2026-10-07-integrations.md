# 系统集成 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development。每个任务一个实现者，任务之间由主会话检查。

**Goal:** 新资产类型「系统集成」（integration）：用对话让 AI 逐步创建到任意平台（Google、Meta……）的自定义集成，Agent 绑定后每个动作是一个工具，应用通过 `integrations.call` 调用。

**Architecture:** 集成是配置类资产（明细表 asset_integrations，config JSON + 加密密钥列 = 全空间凭据）；每个人的凭据在新表 integration_credentials；通用调用引擎 server/integrations/engine.ts（safeFetch、认证注入、OAuth 刷新）；通用 OAuth2（PKCE）复用 oauth_states（新增 data 列）；内置技能 integration-creator 与三个工具；Agent 新增 integrationIds、integrationCreator；应用能力 integrations.call:<slug>；「连接与能力」新增「系统集成」页签。

**Tech Stack:** TypeScript、TypeORM（sqlite / pg / mysql 三库）、zod、React、node:test、playwright 走查。

**Spec:** docs/superpowers/specs/2026-10-07-integrations-design.md

## Global Constraints
- 系统未上线，不做向前兼容；pnpm 管依赖（本计划不加依赖）。
- 文案中文是键，所有用户可见文案经 `t()` / `msg()` / `fail()` / `translate()`，en / ja 都要有（tests/i18n.test.ts）；src 里模板字符串与裸字符串不能有中文。
- 密钥绝不进对话、日志、审计、错误信息、版本历史的 data；集成定义（config）里不能有密钥（含 Authorization / Cookie / *token* / *secret* / *key* / *password* 一类请求头与查询参数默认值）。
- 出站请求一律 `safeFetch`（server/network.ts，私网保护、不跟随重定向）+ `validateUrl(baseUrl)`；动作的 path 必须以 `/` 开头、不能含 `//`、`..`、协议或主机。
- 每次提交：`git commit -m "…" -- <精确路径>`，末尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 测试：`node --import tsx --test tests/<file>.test.ts`；最后三库全量 `npm test` / `npm run test:pg` / `npm run test:mysql`。

## Review Focus
1. 每个人凭据（credentialScope=user）隔离：A 的 token 绝不会被 B 的运行 / 应用调用用到；B 没连接时得到「需要连接」而不是用全空间凭据兜底。
2. 集成定义被编辑者改成指向别的主机（改 baseUrl）后，已存的全空间凭据不能被带去新主机：baseUrl 的主机变化时清除全空间凭据（与 MCP 改 url 后状态回到未验证同一思路）、每个人凭据同样失效。
3. OAuth 回调：state 一次性、绑定发起浏览器（cookie）、绑定发起人与范围（workspace 只能所有者发起）；token 端点出错不泄露 client secret。
4. 平台返回超大 / 非 JSON / 4xx-5xx：结果截断、错误里带状态与脱敏后的信息，不让 Agent 运行卡住（30 秒超时）。
5. 删除集成时被 Agent 绑定：拒绝（与工具相同的引用检查）；应用声明了 integrations.call:<slug> 但集成被删 / 改名 slug：调用返回明确错误。

---

### Task 1: 数据层——资产类型、表、校验、密钥与脱敏
**Files:** server/assets/codecs.ts、server/assets/repo.ts（hasSecretColumn、FOLDERABLE、detailRepo）、server/db/entities.ts（AssetIntegrations、IntegrationCredentials、OAuthStates.data）、server/db/migrations/1758000026000-Integrations.ts（三库，参照 1758000025000-AgentEval.ts 与 tests/db-migration-*.test.ts）、server/assets/secrets.ts（CONFIG_TABLES 加 integration；configRowsOf 默认 kinds 加 integration；新增 integrationCredentialSecrets(workspaceId) 收集每个人凭据供脱敏）、server/redact.ts（collectWorkspaceSecrets 带上集成凭据信封里的每个字符串）、server/integrations/schema.ts（新建：zod integrationSchema、IntegrationConfig 类型、credential 信封类型、assertNoSecretsInDefinition）、server/store.ts（validateResource 支持 integration；Kind 加 integration）、server/api.ts（/resources 的 kind 枚举加 integration；integration 新建 / 修改要编辑者以上、不是所有者；PUT 时 secret 字段只允许所有者设置；baseUrl 主机变化清凭据）、shared/types.ts（Kind、IntegrationConfig、AssetKind）、src/features/assets/library.ts（KIND_LABEL、FOLDERABLE 加 integration）、src/app/assetRoute.ts（integration → connections 的 integrations 页签，带 id）、删除时的引用检查（与 tool 一致：被 Agent 的 integrationIds 引用时拒绝——Agent 字段在 Task 4 加，这里先在 assertUnreferenced 的表里登记 integrationIds 键）。
**Interfaces（Produces）:**
- `IntegrationConfig = { slug: string; description: string; icon?: string; docsUrl?: string; baseUrl: string; auth: { type: "none"|"api_key"|"bearer"|"basic"|"oauth2"; in?: "header"|"query"; name?: string; oauth?: { authorizeUrl: string; tokenUrl: string; scopes: string[]; clientId: string; authParams?: Record<string,string>; tokenAuth: "body"|"basic" } }; credentialScope: "workspace"|"user"; headers: Record<string,string>; actions: IntegrationAction[]; status: "draft"|"ready" }`
- `IntegrationAction = { name: string /* ^[a-z][a-z0-9_]{0,39}$ 唯一 */; title: string; description: string; method: "GET"|"POST"|"PUT"|"PATCH"|"DELETE"; path: string; input: JSONSchema(object); effect: "read"|"write"; approval?: boolean }`（最多 50 个动作）
- `CredentialEnvelope = { apiKey?: string; token?: string; username?: string; password?: string; clientSecret?: string; oauth?: { accessToken: string; refreshToken?: string; expiresAt?: number; scope?: string } }`（全空间：资产密钥列存 JSON；每个人：integration_credentials.secret 存加密 JSON）
- `slug`：^[a-z][a-z0-9-]{1,39}$，工作空间内唯一（同名 409）。
- 默认可见性 view（同 tool）；在 CONFIG_KINDS、VERSIONED_KINDS 里（运行时 trusted 读取、版本历史）。
**Tests:** tests/integrations-data.test.ts——新建 / 读取 / 版本历史；定义里放 Authorization 头或 token 查询参数被拒；slug 重复 409；编辑者能建能改、查看者不能；只有所有者能设全空间密钥；baseUrl 主机变化后凭据清空；能放进目录；脱敏：凭据里的字符串出现在运行输出时被替换（参照 tests 里 collectWorkspaceSecrets 的用法）；迁移三库（参照 tests/db-migration-*.test.ts）。

### Task 2: 调用引擎与凭据接口
**Files:** server/integrations/engine.ts、server/integrations/credentials.ts、server/api.ts（路由）、tests/integrations-engine.test.ts。
**Interfaces（Produces）:**
- `credentials.ts`：`getCredential(ctx, integration: Resource<IntegrationConfig>): Promise<CredentialEnvelope | null>`（credentialScope=user 按 ctx.userId 读 integration_credentials，绝不回落全空间）；`setCredential(ctx, id, scope: "workspace"|"user", env: CredentialEnvelope)`（workspace 要所有者；user 只写自己）；`clearCredential(ctx, id, scope)`；`connectionOf(ctx, integration): Promise<{ connected: boolean; scope: "workspace"|"user"; expiresAt?: number; needsReauth?: boolean }>`；`saveOAuthTokens(...)`。
- `engine.ts`：`callIntegration(ctx, integration: Resource<IntegrationConfig>, actionName: string, input: Record<string, unknown>, o?: { signal?: AbortSignal }): Promise<{ status: number; ok: boolean; data: unknown; truncated: boolean }>`；无凭据（auth 不是 none）抛 `fail(409, "需要先连接「{name}」", …)`，错误对象带 `code: "integration_not_connected"`。构造：path 里 `{x}` 用 encodeURIComponent(input.x) 替换并从剩余输入里去掉；GET/DELETE 其余进查询串，其他方法 JSON 请求体；auth 注入（api_key：header 名 / query 名；bearer：Authorization: Bearer；basic：Base64；oauth2：Bearer accessToken，过期前 60 秒先刷新，401 刷新一次再试，刷新失败 → needsReauth 并 409）；固定 headers；safeFetch，30 秒超时（并合 signal），响应 readLimited 256 KB（超出 truncated:true）；非 2xx：ok:false 返回 status 与截断后的平台错误（经 workspace redactor 脱敏）。
- 路由（都按资产权限：读集成要 view）：`GET /integrations/:id/connection`；`PUT /integrations/:id/credentials {scope, credentials}`；`DELETE /integrations/:id/credentials?scope=`；`POST /integrations/:id/test {action, input}`（写操作需要 body.confirm=true）。
- 审计：`integration.call`（不含输入输出正文，只有 action、status）、`integration.credentials.set/clear`。
**Tests:** 本地假平台（http.createServer）——注意 safeFetch 的私网保护：查 tests 里现有 HTTP 工具测试怎样放行本地地址并照做；参数替换与编码、查询 / 请求体、各认证方式、OAuth 过期自动刷新、401 刷新重试、刷新失败需要重新授权、跨主机 path 拒绝、超时、256KB 截断、错误脱敏、每个人凭据隔离（B 没连接 → 409，不用 A 的）。

### Task 3: 通用 OAuth2（PKCE）
**Files:** server/integrations/oauth.ts、server/oauth.ts（rememberPendingAuth / takePendingAuth 支持 data）、server/api.ts（`POST /integrations/:id/oauth/start {scope}` → `{ authorizeUrl }` + state cookie；`GET /integrations/oauth/callback`，公开路由，放在 mcp 回调旁边，同样校验 state cookie）、tests/integrations-oauth.test.ts。
**规则：** scope=workspace 只有所有者能发起；scope 必须与集成的 credentialScope 一致；redirect_uri = `${studioBaseUrl(req)}/api/integrations/oauth/callback`；state 一次性、10 分钟；code_verifier 存 oauth_states.data（`{ kind: "integration", scope, verifier }`）；token 请求按 tokenAuth（body：client_id + client_secret 表单；basic：Authorization Basic）；clientSecret 来自全空间信封；拿到 token 存到对应范围；回调页复用 oauthPage。
**Tests:** 假 OAuth 服务（authorize 只用来比对参数、token 端点返回 token / refresh）——PKCE challenge 正确、state 只能兑现一次、没有 cookie 拒绝、编辑者不能发起 workspace 授权、每个人授权只写自己的、token 端点错误时提示且不泄露 secret。

### Task 4: Agent 绑定与运行时工具
**Files:** shared/types.ts（AgentConfig.integrationIds: string[]，默认 []；integrationCreator: boolean 默认 false）、server/store.ts（agentSchema；AGENT_REF_LISTS 加 ["integrationIds","integration"]）、server/studio/tools.ts（compileTools：每个绑定的、status=ready 的集成，每个动作一个工具 `int_<集成 id 后 8 位>_<action>`；label = `集成名 · 动作标题`；description 带集成说明；parameters = action.input；approvalPolicy = action.approval ?? effect==="write"；只读 GET 标幂等；execute 前复查绑定与集成 updatedAt 未变（同 HTTP 工具）；用 toolContext.ctx（运行的用户）取凭据；未连接返回给模型的错误说明「请让用户在 连接与能力 → 系统集成 里连接」）、src/features/agents/model.ts（ID_LISTS、LIMITS integrationIds 10、FIELD_LABEL）、src/features/agents/editor/CapabilitySections.tsx（新增「系统集成」勾选组，标出未连接 / 草稿）、assertUnreferenced（integrationIds）。
**Tests:** tests/integrations-agent.test.ts——编译出工具与名字、写操作需要确认、草稿集成不编译、运行用户的每个人凭据、未连接时工具返回可读错误、集成被改（updatedAt）后拒绝执行、被 Agent 绑定时不能删。

### Task 5: 内置技能 integration-creator 与创建工具
**Files:** server/studio/builtin-skills/integration-creator/SKILL.md 与 references/（google.md、meta.md、slack.md、github.md、notion.md：授权地址、token 地址、常用 scope、基础地址、要点）、scripts/gen-builtin-skills.mjs 重新生成 builtin-skills.generated.ts、server/studio/builtin-skills.ts（INTEGRATION_CREATOR_NAME；cfg.integrationCreator 时提供）、保留名（RESERVED_SKILL_NAMES）、server/studio/tools.ts（integrationCreator 时提供 `save_integration`（新建 / 更新，参数 = 集成定义 + 可选 id；拒绝任何密钥；需要确认；返回 id、slug、连接链接 `#/connections/integrations?id=`）、`get_integration`（id 或 slug）、`test_integration`（id、action、input；写操作需要确认；未连接返回 needsConnection 与链接））、「集成构建助手」：参照应用构建助手（server/studio/apps/creation.ts 里自动建 Agent 的做法）提供 `POST /integrations/assistant` 返回（必要时新建）开了 integrationCreator 的 Agent id、src 里 Agent 编辑页的开关「允许创建系统集成」、会话里 save/test 结果的集成卡片（参照应用卡片）。
**Tests:** tests/integrations-creator.test.ts——没开开关不提供工具 / 技能；save 拒绝带密钥的定义；save 新建与更新（版本历史）；get；test 未连接返回 needsConnection；写操作 test 需要确认；助手 Agent 只建一次。

### Task 6: 应用能力 integrations.call
**Files:** server/studio/apps/manifest.ts（权限 `integrations.call:<slug>` 正则；scopeLabel「以你的身份调用系统集成（{name}）」）、server/studio/apps/capabilities.ts（registerCapability：name "integrations.call"，args `{ integration: slug, action, input }`，scope = `integrations.call:${slug}`，write = 动作是写操作（按集成定义判断：schema 先过、handler 里检查；只读令牌调写操作拒绝），以使用者 ctx 调 engine；集成按 slug 在本空间找，使用者要能看到它）、app-creator 技能文档里加一节 integrations.call 用法、SDK 类型（如有 d.ts）。
**Tests:** tests/integrations-app.test.ts——未声明权限 403、声明但未授权 403、授权后以使用者凭据调用、slug 不存在 404、写操作被只读令牌拒绝。

### Task 7: 界面
**Files:** src/features/connections/（新增 integrations 页签：列表——名称、状态草稿 / 可用、动作数、连接状态；详情抽屉——说明、认证与连接（全空间：所有者填凭据表单 / OAuth「授权」；每个人：「连接我的账号」；断开）、动作列表（读 / 写、参数）、试调用（选动作、参数 JSON、写操作确认、看结果）、版本历史（复用现有历史组件）、「让 AI 接着完善」（打开集成构建助手的新会话并带上提示））、「用 AI 新建集成」按钮、src/app/routes.ts（connections tab "integrations"）、资产库点开去集成详情、i18n en/ja。
**Tests:** 前端纯逻辑单测（列表状态、表单校验）+ tests/i18n.test.ts。

### Task 8: 走查、终审、合并
- scripts/integrations-walkthrough.mjs：临时数据目录启动生产构建 + 本地假平台（API key 与 OAuth 两种）：新建集成（经 API 模拟 AI 的 save_integration）、所有者填凭据、试调用读操作、每个人 OAuth 授权（假 OAuth 服务）、Agent 绑定后运行调用（demo 模型能否调工具——参照现有走查怎样驱动工具调用，不能就经 API 验证）、日文界面截图。
- 三库全量；独立评审（最强模型）；修复；合并 main、重启 :3008。
