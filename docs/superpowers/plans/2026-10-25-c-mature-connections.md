# C 成熟连接 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Google Ads、GA4、Shopify 与 Meta 一样由代码内置模板接入（不等模型写定义、不出确认卡），接好就有第一个数；几个会算错或卡人的长尾（Shopify 200 + errors、平台错误说不到修法、GA4 接好不发布也填不了媒体资源）补齐。

**Architecture:** 模板与免确认判断集中在 `shared/connect-first.ts`；平台错误的修法集中在 `shared/ontology/platform-errors.ts platformFix`，实时取数、填编号验证、自动发布共用；界面在现有集成抽屉与对话集成卡片上加按平台的步骤、店铺地址、第一个数。

**Tech Stack:** TypeScript、node:test、React、TypeORM（sqlite / pg）。

**Spec:** `docs/superpowers/specs/2026-10-25-c-design.md`

## Global Constraints

- 不改模型可见的接入技能 / 系统提示；不装依赖；不碰 3008；不读 .env；不在真实平台写操作。
- 用户可见文案：`msg()` 源文案中文，英日译文进 `shared/i18n/locales/{en,ja}/*`；不露供应商名以外的技术码（平台名 Google / Meta / Shopify 是数据来源名，可以出现）。
- 版本号唯一出处：`STANDARD_PLATFORMS[p].apiVersion`（meta `v26.0`、google_ads `v25`、shopify `2026-10`、ga4 `v1beta`），数据包 `apiVersion` 必须相等。
- Shopify 占位店铺 `your-store`；店铺名格式 `^[a-z0-9][a-z0-9-]{0,59}$`。
- 提交：`git commit -m "…" -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- Shopify 部分字段没权限（例如订单 `email` 受保护）：有记录时照常取、不整页失败——Task 4 测「有 nodes + errors」仍出数。
- 有人手改了模板（加写动作、换地址、加请求头）再保存：必须照旧出确认卡——Task 1 测。
- 店铺地址填成自定义域名 / 后台网址 / 带 https：前两者分别报错与识别——Task 3 测。
- Google Ads 客户编号带「-」：自动去掉——Task 5 测。
- 授权失效后重新连接的复用草稿路径：收尾话按平台写——Task 2 测 `connectReuseText`。

---

### Task 1: 内置模板与免确认判断

**Files:** Modify `shared/ontology/standard-actions.ts`（`STANDARD_PLATFORMS` 加 `apiVersion`）、`shared/connect-first.ts`；Test `tests/c-templates.test.ts`

**Interfaces:**
- Produces: `standardIntegration(platform: StandardPlatform, o?: { shop?: string }): StandardIntegrationDef | null`（ptengine → null）；`StandardIntegrationDef.auth` 放宽为 `Record<string, unknown>`、新增 `secretHeaders?`；`SHOPIFY_PLACEHOLDER_SHOP = "your-store"`；`shopifyShopOf(baseUrl: string): string | null`；`standardTemplateOf(args)` 认四个平台。

- [ ] Step 1 测试：四平台模板都能过 `integrationSchema`（zod parse）；`standardReadOnlyPlatform(def.actions)` 等于平台；baseUrl 版本 = `STANDARD_PLATFORMS[p].apiVersion` 且 = `packOf(p).apiVersion`；`isStandardTemplateSave(def)` 为真；改 Client ID 仍为真；加一个写动作 / 加固定请求头 / 少 `developer-token` / Shopify baseUrl 与 tokenUrl 店铺不一致 → 假；`standardIntegration("shopify", { shop: "acme" }).baseUrl === "https://acme.myshopify.com/admin/api/2026-10"`。
- [ ] Step 2 跑测试看失败：`node --import tsx --test tests/c-templates.test.ts`
- [ ] Step 3 实现：Google 模板照 `references/google.md` / `ga4.md`，Shopify 照 `references/shopify.md`；动作文本放进 `ACTION_TEXT`；`canonicalTemplateSave` 换动作时保留 Client ID。
- [ ] Step 4 跑测试通过；`tests/r15-connect.test.ts`、`tests/r14-connect-meta.test.ts` 仍通过。
- [ ] Step 5 提交。

### Task 2: 三个入口走内置模板，收尾话按平台

**Files:** Modify `server/engine/connect-first.ts`、`shared/platform-names.ts`（如需）；Test `tests/c-connect-flow.test.ts`

**Interfaces:**
- Consumes: Task 1 `standardIntegration`。
- Produces: `connectFinalText(plan, approved, name)` / `connectReuseText(plan, reuse)` 按 `plan.platform` 写；`shopFromText(text: string): string | null`（在 `shared/connect-first.ts`）。

- [ ] Step 1 测试（脚本化模型 + 假意图）：说「接上 Google Ads」→ 一轮里没有模型调用写定义（`save_integration` 由代答发出、无确认卡）、建出的集成动作 = 模板、收尾话含「developer token」、不含「系统用户令牌」；「接上 Shopify，店铺是 acme.myshopify.com」→ baseUrl 店铺 acme；`POST /sessions/:id/connect {platform:"ga4"}` 不再 fallback；上手 `startStandardConnect(ctx,sid,"shopify")` 返回集成。
- [ ] Step 2 跑看失败。
- [ ] Step 3 实现：`decide` 里 Shopify 带 `shopFromText`；收尾文案按平台（Meta 原文不变）。
- [ ] Step 4 通过；`tests/connect-first-run.test.ts`、`tests/r15-connect.test.ts` 通过。
- [ ] Step 5 提交。

### Task 3: Shopify 店铺地址

**Files:** Create `shared/shopify-shop.ts`；Modify `server/api.ts`（`PUT /integrations/:id/shop`）、`src/features/connections/integrations/IntegrationOAuthSetup.tsx`、`src/features/connections/integrations/api.ts`；Test `tests/c-shopify-shop.test.ts`

**Interfaces:**
- Produces: `normalizeShop(input: string): { shop: string } | { error: "custom_domain" | "format" }`；`PUT /integrations/:id/shop { shop }` → 更新后的集成（要编辑权限 + 登录用户；只认 Shopify 内置模板；改 baseUrl 与 tokenUrl，版本保留）。

- [ ] Step 1 测试：`normalizeShop` 对 `acme`、`ACME.myshopify.com`、`https://acme.myshopify.com/admin/orders`、`https://admin.shopify.com/store/acme/orders` → acme；`www.acme.com` → custom_domain；`a b` → format。接口：编辑者改成功、店铺被替换两处；查看者 403；非 Shopify 模板 400。
- [ ] Step 2 失败。
- [ ] Step 3 实现接口与 UI 第 0 步「店铺地址」（客户端凭据步骤前；占位时后两步不可操作）。
- [ ] Step 4 通过。
- [ ] Step 5 提交。

### Task 4: 长尾——200 + errors 不算空、平台错误给修法

**Files:** Modify `shared/ontology/platform-errors.ts`（新增 `platformFix`、`graphqlErrorOf`）、`server/ontology/live.ts`（`errorOfStatus` 接 `platformFix`；200 + errors 无记录按错误）、`tests/helpers/fake-ad-platforms.ts`（无需改：用 `fail.body` 注入）；Test `tests/c-platform-errors.test.ts`

**Interfaces:**
- Produces: `platformFix(platform: string, status: number, body: unknown): (PlatformErrorView & { kind: "auth" | "setup" | "rate" | "version" | "not_found" }) | null`；`graphqlErrorOf(body): { status: number; body: unknown } | null`（THROTTLED → 429，ACCESS_DENIED → 403，其余 400）。`accountCheckError` 先问 `platformFix`。

- [ ] Step 1 测试：Google Ads `DEVELOPER_TOKEN_NOT_APPROVED` / `USER_PERMISSION_DENIED` / `REQUESTED_METRICS_FOR_MANAGER` / `SERVICE_DISABLED`、GA4 权限与未启用、Shopify `Access denied … read_orders`（读出 scope）/ 402 / 404、Meta 190 / 2635 各给出对应 msg 键；实时取数（假平台）Shopify 返回 `{errors:[{extensions:{code:"THROTTLED"}}]}` 一次后恢复 → 数对、不是 0；`ACCESS_DENIED` 一直 → 错误码 `auth_failed`、文案含 read_orders；有 nodes 又有 errors → 照常出数；Meta 190（400）→ `auth_failed`。
- [ ] Step 2 失败。
- [ ] Step 3 实现。
- [ ] Step 4 通过；`tests/ontology-live*.test.ts` 通过。
- [ ] Step 5 提交。

### Task 5: 接好就发布、能填编号、第一个数按平台

**Files:** Modify `server/integrations/auto-publish.ts`、`server/ontology/packs/ga4.ts`、`server/ontology/packs/google-ads.ts`、`server/ontology/packs/types.ts`、`server/ontology/default-core.ts`（`resolveSettings` 无 `from` 有 `manual`；`verifyManual` 用带日期的来源；`normalizeManual` 加 `digits`；`firstAnswer` 按平台挑指标）、`src/features/conversation/IntegrationCard.tsx`（显示第一个数）；Test `tests/c-first-number.test.ts`

**Interfaces:**
- Consumes: Task 1 模板。
- Produces: `answerFirst(ctx, locale, { ensure, picks, platform? })`；`POST /ontology/answer-first` 接受 `platform`；`firstAnswer(ctx, locale, platform?)`。

- [ ] Step 1 测试：GA4 模板草稿在接入模式里、OAuth 连上（直接写凭据信封）→ `autoPublishConnected` 发布；answer-first 对只接 GA4 的空间返回 choose（manual，pattern 数字）→ 填 `555000` 通过、算出 `sessions` 第一个数；填 `999` 验证不通过带原因；Google Ads 填 `123-456-7890` 规范成 `1234567890`。卡片渲染：给了 answer 时出现 `data-integration-first-answer`。
- [ ] Step 2 失败。
- [ ] Step 3 实现。
- [ ] Step 4 通过；`tests/answer-first*.test.ts`、`tests/onboarding*.test.ts` 通过。
- [ ] Step 5 提交。

### Task 6: 抽屉按平台给步骤

**Files:** Create `shared/platform-guides.ts`（四平台步骤 msg 与文档链接）；Modify `src/features/connections/integrations/IntegrationDrawer.tsx`（内置模板未连接时「认证与连接」置顶）、`IntegrationCredentials.tsx`（显示「在 X 上要做的事」）；i18n 三语；Test `tests/c-guides-ui.test.ts`（renderToStaticMarkup）

**Interfaces:**
- Produces: `platformGuide(platform): { title: string; steps: string[]; links: { label: string; url: string }[] } | null`（msg 源文案）；`templatePlatformOf(cfg): StandardPlatform | null`。

- [ ] Step 1 测试：Google Ads 模板集成渲染出 `data-platform-guide="google_ads"`、含 developer token 步骤；长尾集成不渲染；i18n 扫描通过（`tests/i18n*.test.ts`）。
- [ ] Step 2 失败。Step 3 实现。Step 4 通过。Step 5 提交。

### Task 7: 走查、复核、文档、验证、验收页

- [ ] 走查脚本 `scripts/c-connect-walkthrough.mjs`（随机端口、临时库、假平台、脚本化模型）：1440 / 390，中英日，键盘，减少动态效果；截图到 `~/Downloads/kumi-research/roadmap-shots/c/`。
- [ ] 两份 opus 复核，Critical / Important 修复各配先红后绿测试。
- [ ] README、docs/ARCHITECTURE.md、帮助站三语接入页按系统改写。
- [ ] `npm run check`、相关测试、`npm test`、相关 pg、帮助站 build。
- [ ] Meta 官方 MCP 评估文档、验收页 `~/Downloads/kumi-research/roadmap-acceptance/c.html`。
