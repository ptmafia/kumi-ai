# M 外部 AI 目录就绪 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Kumi MCP 服务达到 Claude 连接器目录与 ChatGPT 目录的提交要求，并备好提交材料包（不提交）。

**Architecture:** 只在现有 `server/oauth-server/`、`server/mcp-server/` 上补差距（客户端身份、scope 挑战、注解 / 输出结构 / securitySchemes、确认卡域名、域名验证端点）；审核账号用一个独立脚本在任意部署上建演示空间（团队维护的类型，不连外部平台）；隐私政策与条款是落地页 `site/` 的静态页；提交材料放仓库外。

**Tech Stack:** Node 24 + tsx、`@modelcontextprotocol/server` 2.3.1、node:test、Playwright（走查）。

**Spec:** `docs/superpowers/specs/2026-10-25-m-design.md`

## Global Constraints

- 不提交、不注册、不对外发布；不碰 3008；不读 .env；不装依赖；不在真实平台写。
- 不改工具描述与 `instructions`（模型可见内容不变）；不改 Kumi 站内卡片与首页。
- 文案中英日三语、不露供应商名、不用「一键」。
- 提交：`git commit -m "..." -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- ChatGPT 身份文档只写 `private_key_jwt`、没列 `none` → 仍要拒（不能放宽成什么都收）。→ Task 1 测试。
- 令牌请求带了 `client_assertion` 但 PKCE 错 → 仍拒（不能因为带断言就跳过 PKCE）。→ Task 1 测试。
- 查看者从 Claude 连接（客户端现在要三项 scope）→ 只拿到只读。→ Task 2 测试。
- 非 ChatGPT 客户端读确认卡 → 不能带 `ui.domain`（Claude 填错会坏）。→ Task 4 测试。
- 审核脚本在已有同名账号的库上重跑 → 不重复建、不报错（幂等）。→ Task 6 测试。

---

### Task 1: 接受 ChatGPT 的客户端身份文档（G1）

**Files:** Modify `server/oauth-server/clients.ts`（`fetchCimd`）· Test `tests/mcp-directory-ready.test.ts`

- [ ] Step 1 写失败测试 `ChatGPT 的身份文档（private_key_jwt + 支持 none）能授权并换到令牌`：`_setCimdFetcherForTests` 返回 2026-10-25 实取的 `https://chatgpt.com/oauth/client.json`（redirect 换成测试回调）；`GET /oauth/authorize` → 302 到 `/oauth/consent`；同意后 `/oauth/token` 带 `client_id=<文档地址>`、PKCE、额外 `client_assertion_type` + `client_assertion=junk` → 200；同一流程 verifier 错 → 400 `invalid_grant`。另一测试：文档 `token_endpoint_auth_method: "private_key_jwt"` 且没有 `token_endpoint_auth_methods_supported` → 授权页 400。
- [ ] Step 2 跑 `node --import tsx --test tests/mcp-directory-ready.test.ts` → 第一个 FAIL（授权页 400 Only public clients）。
- [ ] Step 3 `fetchCimd`：`auth === "none"` 或 `doc.token_endpoint_auth_methods_supported` 是数组且含 `"none"` 才收。
- [ ] Step 4 再跑 → PASS；`tests/oauth-server.test.ts` 不回归。
- [ ] Step 5 提交。

### Task 2: 401 挑战要全部 scope、元数据带 offline_access（G2、G6）

**Files:** Modify `server/oauth-server/metadata.ts`（`bearerChallenge` 默认 scope、`authorizationServerMetadata.scopes_supported`）· Test 同上

- [ ] Step 1 失败测试：无令牌 `POST /mcp` 的 `WWW-Authenticate` 含 `scope="kumi:read kumi:run kumi:write"`；`/.well-known/oauth-authorization-server` 的 `scopes_supported` 是 `["kumi:read","kumi:run","kumi:write","offline_access"]`；受保护资源元数据仍是三项；查看者按挑战 scope 走完授权 → 令牌 `scope` 只有 `kumi:read`。
- [ ] Step 2 跑 → FAIL。
- [ ] Step 3 `bearerChallenge` 的默认 scope 改为 `SCOPES.join(" ")`；授权服务元数据 `scopes_supported: [...SCOPES, "offline_access"]`。改既有断言（`oauth-server.test.ts` 元数据、`mcp-server.test.ts` 里断言挑战 scope 的地方）。
- [ ] Step 4 跑新旧测试 → PASS。
- [ ] Step 5 提交。

### Task 3: 注解、输出结构、securitySchemes（G3、G4、G5）

**Files:** Modify `server/mcp-server/types.ts`（`annotations` 四项必填）、`tools/read.ts`、`tools/compat.ts`、`tools/run.ts`、`tools/write.ts`、`server.ts`（`toolDef`）· Test 同上

**Interfaces:** Produces `WRITE_OUTPUT_SCHEMA`（`tools/write.ts` 导出：`{ type: "object", properties: { status, actionId, confirmUrl, risk, data }, required: ["status"] }`，`status` 枚举 `awaiting_confirmation | approved | rejected | expired | executed | failed`）。

- [ ] Step 1 失败测试 `每个工具：title + 四个注解都是布尔值；注解与设计 §3 的表一致；有结构化结果的都有 outputSchema；securitySchemes = [{type:"oauth2",scopes:[scope]}] 且 _meta.securitySchemes 相同`：用 `ALL_TOOLS` 与经 `/mcp` 的 `tools/list`（全 scope 令牌）两处核对；表写成测试里的常量 `EXPECTED`（工具名 → [readOnly, destructive, openWorld, idempotent]）。另断言：真实调用 `kumi_record_context` 返回的 `structuredContent` 键都在 `WRITE_OUTPUT_SCHEMA.properties` 里。
- [ ] Step 2 跑 → FAIL。
- [ ] Step 3 按表改各工具注解（`writeTool` 改为接收每个工具自己的注解）；`McpTool.annotations` 改成四项必填让 tsc 兜底；写工具挂 `outputSchema: WRITE_OUTPUT_SCHEMA`，`kumi_cancel_run` 挂 `{ ok: boolean }`；`toolDef` 输出 `securitySchemes` 与 `_meta.securitySchemes`。
- [ ] Step 4 跑 → PASS；`npm run check`；`tests/mcp-*.test.ts` 不回归。
- [ ] Step 5 提交。

### Task 4: 确认卡对 ChatGPT 带 ui.domain（G7）

**Files:** Modify `server/mcp-server/resources.ts`（`readResource` 多一个 `o: { uiDomain?: string }`）、`server.ts`（`resources/read` 按 `clientOf(...).name` 判定）· Test 同上

- [ ] Step 1 失败测试：`clientName: "chatgpt"` + UI 能力读 `ui://kumi/confirm.html` → `_meta.ui.domain === base 的 origin`，`csp` 仍是空数组；`clientName: "claude-ai"` → 没有 `domain`。
- [ ] Step 2 FAIL → Step 3 实现：`isChatGptHost(name)`（`hosts.ts`，`chatgpt` / `openai-mcp`，大小写不敏感）→ Step 4 PASS → Step 5 提交。

### Task 5: ChatGPT 域名验证端点（G8）

**Files:** Modify `server/oauth-server/http.ts`（`PATHS` 加 `/.well-known/openai-apps-challenge`）、`.env.example` · Test 同上

- [ ] Step 1 失败测试：设 `process.env.KUMI_OPENAI_APPS_CHALLENGE="tok_walk_123"` → `GET` 200、`content-type` 以 `text/plain` 开头、正文正好 `tok_walk_123`；删掉变量 → 404。
- [ ] Step 2 FAIL → Step 3 实现（不需要 `KUMI_PUBLIC_URL` 也能返回；`Cache-Control: no-store`）→ Step 4 PASS → Step 5 提交。

### Task 6: 审核账号与演示空间脚本（G10）

**Files:** Create `scripts/directory-review-seed.ts`（导出 `seedReviewWorkspace(o: { email: string; password: string; name?: string; locale?: "en"|"zh"|"ja" }): Promise<{ userId: string; workspaceId: string; created: boolean }>`；直接运行时读 `REVIEW_EMAIL` / `REVIEW_PASSWORD`，打一行 JSON）、Create `scripts/directory-review/demo-ontology.json`（团队维护的类型：`campaign`（名称、平台、日预算、状态）、`campaign_daily`（日期、花费、转化、转化价值，外键到 campaign）；指标 `spend`、`conversion_value`、`roas`；动作 `set_daily_budget`（native update，确认）；背景类型用默认的）· Test `tests/mcp-review-seed.test.ts`

- [ ] Step 1 失败测试：在测试库上调 `seedReviewWorkspace` → 用该账号走 OAuth 拿全 scope 令牌 → `kumi_compute_metric { metric: "roas", period: "last_7_days", groupBy: ["campaign"], order: "asc", limit: 3 }` 返回 3 行数字；`kumi_run_action set_daily_budget` 返回 `awaiting_confirmation`，`/api/mcp/confirm/:id` 允许后对象日预算变了；`kumi_find_context` 有「本月主推」；再调一次 `seedReviewWorkspace` → `created: false`、对象数不变。
- [ ] Step 2 FAIL（脚本不存在）。
- [ ] Step 3 实现：复用 `/api/auth/setup` 或注册接口的同一服务函数建用户（看库里是否已有该邮箱）、`saveDraft` + `publish` 本体、`insertObject` 灌 4 个活动 × 35 天数据（数值固定、可复现，日期相对今天）、记一条主推、建一条每周复盘自动化。
- [ ] Step 4 PASS → Step 5 提交。

### Task 7: 确认页执行后的下一步（G11）

**Files:** Modify `src/features/mcp-confirm/ConfirmPage.tsx`（`Outcome`）、三语字典 · Test `tests/mcp-confirm-page-ui.test.ts`

- [ ] Step 1 失败测试：静态渲染 `ConfirmPageView`，`executed` 且 `outcome.message` 有值时仍出现「回到 Claude Code，说一句『好了』，它会查到结果。」（`data-confirm-next`）；`rejected` 出现「Claude Code 下次查的时候会知道你拒绝了。」；`expired` / `failed` 不出现「说一句」。
- [ ] Step 2 FAIL → Step 3 实现：`executed` / `rejected` 时 outcome 下方单独一行下一步（不再用「结果已经告诉 {client}」）；en / ja 字典 → Step 4 PASS → Step 5 提交。

### Task 8: 隐私政策与服务条款（G9）

**Files:** Create `site/privacy.html`、`site/privacy-en.html`、`site/privacy-ja.html`、`site/terms.html`、`site/terms-en.html`、`site/terms-ja.html`（用 `home.css` 的令牌，自包含、无脚本）；Modify `site/README.md`

- [ ] 内容覆盖：收集的数据类别（账号、工作空间内容、连接的平台数据、外部 AI 客户端的授权与调用记录）、用途、接收方（所选模型服务、用户授权的外部 AI 客户端）、保留期限（令牌 1 小时 / 30 天 / 授权 180 天、审计、删除工作空间）、用户控制（断开、删除、导出）、联系方式；运营主体与联系邮箱用 `{{运营主体}}` / `{{联系邮箱}}` 占位并在 README 写明发布前替换。
- [ ] 本地 `python3 -m http.server` 打开六页，1440 / 390 截图自查；提交。

### Task 9: 走查（授权页、确认页、已连接的外部应用、确认卡、首次旅程）

**Files:** Modify `scripts/mcp-ui-walkthrough.ts`（`WALK_WIDTHS`、`WALK_OUT` 环境变量；`reducedMotion: "reduce"`；新增「首次旅程」段：审核脚本建空间 → 授权页三项默认勾选 → 经 `/mcp` 算数 → 提交 `set_daily_budget` → 确认页允许 → 已连接的外部应用看到这条连接与最近使用）

- [ ] `npm run build:mcp-app`；`WALK_WIDTHS=1440,390 WALK_OUT=~/Downloads/kumi-research/roadmap-shots/m node --import tsx scripts/mcp-ui-walkthrough.ts`；report.json 无 problems；逐张看图；键盘 Tab 顺序检查写进 report；修发现的问题（每个修复先写失败测试）。

### Task 10: 文档与提交材料

- [ ] 帮助站三语（`dev/mcp-connect`、`dev/mcp-manage`、`dev/mcp-concepts`、`account/privacy-security`）整篇按新行为改写；`npm run gen:help-ref`；README、ARCHITECTURE、API、LAUNCH-CHECKLIST、`.env.example`；帮助站 build。
- [ ] 材料包 `~/Downloads/kumi-research/mcp-directory-submission/`（设计 §6 清单），字段逐个对字数上限；截图从走查取。

### Task 11: 复核与验证

- [ ] 派两份 opus 复核（代码、设计体验），Critical / Important 先写失败测试再修。
- [ ] `npm run check`、相关测试、`npm test`、相关测试在 pg（库 `kumi_m`）、帮助站 build。
- [ ] 验收页 `~/Downloads/kumi-research/roadmap-acceptance/m.html`。
