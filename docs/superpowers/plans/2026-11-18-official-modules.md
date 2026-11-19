# 官方模块（表单、落地页、AI 编辑层）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Kumi 里做出「官方模块」这一类和两个完整、可上生产的模块——表单（搬 survey-form）与落地页（lp-editor v4 核心 + Kumi 宿主），以及两者共用的 AI 编辑层（绑定资产的 Kumi 会话 + 读 / 改 / 撤回 / 发布 / 看数工具）。

**Architecture:** 方案 C：编辑、数据、AI、本体都在 Kumi 主程序（`server/`、`src/`、`shared/`）；表单填写页由 Kumi 直接提供；落地页成品开通了应用发布时走 `publishStaticSite` 到边缘，否则 Kumi 托管。服务端草稿是唯一真相，`draftRev` 做乐观锁，AI 改动经 `module_edit` 校验后写草稿并推 `module_edited` 事件给打开着的编辑器。

**Tech Stack:** Node 22 + `node:http`、typeorm（sqlite + pg）、typebox 工具定义、React 19 + Vite + Tailwind 设计 token、`@ptengine/lp-editor@1.0.1` / `@ptengine/lp-editor-core@1.0.1` + `jsdom`、esbuild（填写端 runtime）。

**Spec:** `docs/superpowers/specs/2026-11-18-official-modules-design.md`（第 14 节的补定优先于前文）。

**参考源码（只读，搬代码时以它们为准）：**
- 表单：`~/Documents/Ptmind/custom-app/survey-form`（`shared/`、`runtime/src/`、`backend/src/`、`web/src/`）
- 落地页宿主：`~/Documents/Ptmind/Ptengine/frontend-base/apps/x/src/components/landing-page-editor-v4/`、`.../src/views/landing-pages/v4/`、`.../src/components/landing-pages/editor/`；包类型 `.../apps/x/node_modules/@ptengine/lp-editor{,-core}/dist/index.d.ts`
- LP 生成策略：`~/Downloads/ptx-lp-generation/`
- 静态稿：`~/Downloads/kumi-mockups/official-modules/*.html`（布局与文案以它为准）

## Global Constraints

- 工作树：`~/Downloads/kumi-om`，分支 `feat/official-modules`。提交一律 `git commit -m "…" -- <精确文件路径…>`（新文件先 `git add <路径>` 写在同一条命令链里），不用目录做 pathspec，不用裸 commit。提交信息结尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 数据库只有 sqlite 与 pg；新表一次迁移 `server/db/migrations/1758000080000-OfficialModules.ts`，照 `1758000079000-DecisionReceipts.ts` 的双库写法，登记到 `server/db/data-source.ts` 两处；`tests/db-entities.test.ts` 的表数同步。
- 界面文案全部 `t("中文原文")`，在 `shared/i18n/locales/{en,ja}/<模块>.ts` 补英日译文并在 `shared/i18n/locales/index.ts` 汇总；`npm test` 里的 `tests/i18n.test.ts`、`tests/design-lint.test.ts` 必须通过；正则 / 提示词按 `scripts/lint-i18n-ignore.mjs` 加 `i18n-ignore` 注释，`npm run lint` 通过。
- 设计：只用设计 token 与 `src/components/ui/*`；`<h1>` 只经 `PageHeader`；iframe 只能用 `AssetFrame` / `AppFrame`（lp-editor 包内部自建的帧除外）；带危险按钮的文件用 `ConfirmDialog`。
- 用户可见处不写供应商名（Cloudflare 等）；不写 Ptengine 内部系统名（mastra 等）。
- `@ptengine/lp-editor`、`@ptengine/lp-editor-core`、`jsdom` 在 `package.json` 里钉精确版本，`pnpm-lock.yaml` 同步；依赖树里 lp-editor-core 只能一份。
- 每个任务结束前：`npm run check`（tsc）通过，`node --import tsx --test <本任务新增/改动的测试文件>` 通过。全量 `npm test` 与 `npm run test:pg` 在 Task 13 统一跑。
- 不做向前兼容（系统未上线）；不加做不到的控件；改功能同步改文档（Task 13 汇总，但各任务新增的接口要在 `docs/API.md` 或对应文档里写一行）。

## Review Focus

1. **公开提交跨域与 CSRF**：发布在别的域名上的页面向 `POST /api/public/forms/:code/responses` 提交，必须 200 且带 CORS 头，不能被 `ensureOrigin` 403；同一路由带 Cookie 也不能读到登录身份。→ Task 4 测试 `cross-origin submit passes without csrf and ignores cookies`。
2. **编辑器打开时 AI 改动与手改的竞态**：用户在 AI 一轮之前有未保存改动、或 AI 用旧 `baseRev` 提交 → 必须拒收并让 Agent 重读，绝不覆盖人的改动。→ Task 2 测试 `stale baseRev is rejected with current rev`、Task 10 测试 `send flushes pending draft before run`。
3. **老题字段名被 AI 改掉**：AI 编辑返回的表单里已有题的 `key`、选项 `value` 变了 → 修复回原值，已收答卷统计不断。→ Task 3 测试 `ai edit keeps existing keys and option values`。
4. **落地页 AI 片段带脚本 / 事件属性 / 缺 id / 重复 id** → 整笔拒绝或补齐，草稿一个字节不变。→ Task 8 测试 `insert without ids gets ids`、`script fragment rejected atomically`。
5. **表单暂停 / 截止 / 收满 / 来源域名不在白名单时提交** → 明确的错误码，答卷不入库，填写页显示对应状态。→ Task 4 测试 `submit rejected when paused/closed/full/origin`。

---

## 文件地图

| 位置 | 职责 | 任务 |
|---|---|---|
| `shared/modules/registry.ts` | `OFFICIAL_MODULES`、`ModuleId`、`moduleOf(assetKind)` | 1 |
| `server/modules/settings.ts` | 工作空间模块开关读写 | 1 |
| `server/engine/complete.ts` | `completeOnce(ctx, {system,user}, {source, sourceRef, maxTokens?, timeoutMs?})` | 1 |
| `server/modules/revisions.ts`、`server/modules/tools.ts`、`server/modules/adapter.ts` | 编辑层：修订、通用工具、模块适配器接口 | 2 |
| `shared/forms/*` | 表单定义与逻辑（搬 survey-form `shared/`） | 3 |
| `server/forms/service.ts`、`server/forms/api.ts`、`server/forms/adapter.ts` | 表单数据、REST、编辑层适配 | 3 |
| `server/forms/runtime/src/*`、`scripts/build-form-runtime.mjs`、`server/forms/runtime.generated.ts` | 填写端 | 4 |
| `server/modules/public-router.ts`、`server/forms/public.ts`、`server/forms/ontology.ts` | 匿名端、本体写入 | 4 |
| `server/forms/analytics.ts`、`server/forms/ai.ts`、`server/forms/report.ts`、`server/forms/translate.ts`、`server/forms/import.ts`、`server/engine/builtin-skills/form-designer/` | 统计、AI、导入、技能 | 5 |
| `src/features/modules/*` | 入口、模块列表外壳、AI 面板、`useModuleDraft` | 6 |
| `src/features/forms/*` | 表单界面 | 7、8 |
| `server/landing-pages/*`、`shared/landing-pages/*` | 落地页服务、core、发布、托管、信标、本体 | 9 |
| `server/engine/builtin-skills/lp-generation/`、`lp-figma/`、`server/landing-pages/figma.ts` | 生成技能、Figma | 10 |
| `src/features/landing-pages/editor/*` | lp-editor 宿主 | 11 |
| `src/features/landing-pages/*`（列表、新建、发布、数据） | 落地页其余页面 | 12 |
| 文档、帮助站、走查、真实模型复测 | | 13 |

---

### Task 1: 地基——依赖、模块注册、两种资产类型、数据表、模块开关、一次性模型调用

**Files:**
- Modify: `package.json`、`pnpm-lock.yaml`（加 `@ptengine/lp-editor@1.0.1`、`@ptengine/lp-editor-core@1.0.1`、`jsdom` 精确版本 + `@types/jsdom` dev）
- Create: `shared/modules/registry.ts`、`server/modules/settings.ts`、`server/engine/complete.ts`、`server/db/migrations/1758000080000-OfficialModules.ts`
- Modify: `shared/types.ts`（Kind / AssetKind 加 `form`、`landing_page`）、`server/assets/codecs.ts`、`server/assets/repo.ts`、`server/assets/api.ts`（TRASHABLE）、`server/assets/acl.ts`（如需）、`server/assets/hooks.ts`（purge 清业务表）、`server/db/entities.ts`、`server/db/data-source.ts`、`src/features/assets/assetIcon.ts`、`src/features/assets/library.ts`、`src/app/assetRoute.ts`、`server/decisions/review-reference.ts` 与 `server/onboarding/describe.ts`（改用 `completeOnce`）、`server/api.ts`（挂设置接口）
- Test: `tests/official-modules-foundation.test.ts`、`tests/db-entities.test.ts`

**Interfaces:**
- Produces:
  - `type ModuleId = "form" | "landing_page"`；`OFFICIAL_MODULES: readonly { id: ModuleId; assetKind: ModuleId; name: string /* 中文原文，界面经 t() */; description: string; icon: "form" | "landing_page"; listRoute: "forms" | "landingPages"; buildKind: ModuleId }[]`；`moduleOf(kind: string): ModuleId | null`
  - `getModuleSettings(workspaceId): Promise<Record<ModuleId, boolean>>`（默认全 true）；`setModuleEnabled(ctx, id: ModuleId, enabled: boolean)`（`requireOwner`）
  - REST：`GET /api/modules` → `{ modules: { id, enabled, count }[] }`（count = 当前用户可见的该类资产数）；`PUT /api/modules/:id { enabled }`
  - 实体（字段见设计 §5）：`Forms`、`FormVersions`、`FormResponses`、`FormReports`、`LandingPages`、`LandingPageVersions`、`LandingPageStats`、`ModuleMedia`、`ModuleRevisions`，表名 `forms`、`form_versions`、`form_responses`、`form_reports`、`landing_pages`、`landing_page_versions`、`landing_page_stats`、`module_media`、`module_revisions`
  - `completeOnce(ctx: Context, p: { system: string; user: string }, o: { source: string; sourceRef: string; maxTokens?: number; timeoutMs?: number; temperature?: number }): Promise<string>`；demo 模型抛 `{ skip: true }`；测试替身 `_setCompleteOnceForTests(fn | null)`
  - 资产：`form`、`landing_page` 两种 kind 明细为 null（照 automation），可进文件夹、可回收、彻底删除时删对应业务表全部行与 `module_media` 持有的 blob 登记；`defaultVisibility`：form → `workspace`，landing_page → `private`
- [ ] **Step 1: 写失败测试** `tests/official-modules-foundation.test.ts`：
  - `registry lists form and landing_page`：`OFFICIAL_MODULES.map(m=>m.id)` 等于 `["landing_page","form"]`（顺序即入口顺序，见静态稿 01）；`moduleOf("form")==="form"`，`moduleOf("page")===null`
  - `asset kinds create, trash and purge clean business rows`：`setupTestDb` 后用 `createAsset` 建 form 资产、插一行 `forms` 与一行 `form_responses`，`purgeAsset` 后两表计数为 0
  - `module settings default on and owner-only`：成员 `PUT /api/modules/form` 得 403；所有者关掉后 `GET /api/modules` 里 form `enabled:false`
  - `completeOnce uses test double`：替身返回 `"ok"`，调用得 `"ok"`
- [ ] **Step 2:** 跑 `node --import tsx --test tests/official-modules-foundation.test.ts`，确认因缺模块失败
- [ ] **Step 3:** 装依赖、写实体 + 迁移（毫秒列 bigint/INTEGER、JSON 列 text、`forms.code` 与 `landing_pages.slug` 唯一索引、`form_responses(formId, createdAt)`、`landing_page_stats` 唯一 `(pageId, day, kind, key)`、`module_revisions(assetId, rev)` 唯一）、资产类型各处 case、前端图标（lucide：表单 `ClipboardList`、落地页 `LayoutTemplate`）/ 标签（「表单」「落地页」）/ 打开去向（`{ name: "formEdit", id }`、`{ name: "landingPageEdit", id }`，路由本身在 Task 6 定义，这里先加到 Route 联合类型与 `toHash`/`parseHash`：`#/forms`、`#/forms/:id/:tab?/:section?`、`#/landing-pages`、`#/landing-pages/:id/:tab?`、`#/forms/new`、`#/landing-pages/new`）；提出 `completeOnce` 并让两处旧调用复用
- [ ] **Step 4:** 跑本任务测试 + `tests/db-entities.test.ts` + `tests/routes*.test.ts`（若有）+ `npm run check`，全部通过；另跑 `node node_modules/@ptengine/lp-editor-core/dist/golden/verify.mjs` 确认全部一致（结果写进提交说明）
- [ ] **Step 5:** 提交 `feat(modules): 官方模块地基——注册表、表单/落地页资产类型与数据表、模块开关、completeOnce`

### Task 2: AI 编辑层（服务端）

**Files:**
- Create: `server/modules/adapter.ts`、`server/modules/revisions.ts`、`server/modules/tools.ts`
- Modify: `shared/types.ts`（`SessionBuildKind` 加 `form`、`landing_page`）、`server/engine/build-modes.ts`（`BUILD_MODES`、`KIND_TITLES`、startParams）、`shared/build-tools.ts`、`shared/builtin-skills.ts`（flags `formEditor`、`landingPageEditor`）、`server/engine/tools.ts`（`compileTools` 挂 `compileModuleTools`）、`server/engine/agent-types.ts`（如需 flags 类型）、`src/features/conversation/runEvents.ts`（新事件 `module_edited`）、`src/features/conversation/labels.ts`（工具步骤名）
- Test: `tests/module-edit-layer.test.ts`

**Interfaces:**
- Consumes: Task 1 的 registry、`module_revisions` 实体、模块开关
- Produces:
  - `interface ModuleAdapter<Change> { id: ModuleId; create(ctx, input: { name: string; initial?: unknown }): Promise<{ id: string; rev: number }>; read(ctx, id: string, q?: { part?: string }): Promise<{ rev: number; content: unknown }>; applyChange(ctx, id: string, baseRev: number, change: Change, label: string): Promise<{ rev: number; summary: string[]; event: Record<string, unknown> /* 推给编辑器的载荷：落地页 { ops }，表单 { form } */ }>; snapshot(ctx, id): Promise<{ rev: number; snapshot: string }>; restore(ctx, id: string, snapshot: string, baseRev: number): Promise<{ rev: number; event: Record<string, unknown> }>; publish(ctx, id, action: "publish"|"pause"|"resume", note?: string): Promise<{ url?: string; version?: number; status: string }>; publishPreview(ctx, id, action): Promise<{ url?: string; summary: string[]; blocking: string[] }>; stats(ctx, id, period?: { from: string; to: string }): Promise<unknown> }`
  - `registerModuleAdapter(a: ModuleAdapter<any>)`、`adapterFor(id: ModuleId)`
  - `recordRevision(ctx, { assetId, rev, label, source: "user"|"ai", snapshot, sessionId? })`（保留最近 50）、`lastAiRevision(assetId, sessionId)`
  - 错误码（`fail` 字面量 + i18n）：`stale_rev`（带 `{ currentRev }`）、`module_disabled`、`not_found`、`publish_blocked`
  - 工具（typebox 参数）：`module_create { module, name, initial? }`、`module_read { id, part? }`、`module_edit { id, baseRev, label, change }`、`module_undo { id }`、`module_publish { id, action, note? }`（`approvalPolicy` 必须确认，`tc.previews` 用 `publishPreview` 生成确认卡内容）、`module_stats { id, period? }`。只在会话 `build.kind ∈ {form, landing_page}` 或工作空间模块开启且角色 ≥ 编辑者时挂载（日常会话也能用，模块关了就不挂）。`module_create` 成功后把会话 `build.target.id` 写成新资产 id
  - 事件：`emit(ctx, runId, "module_edited", { assetId, module, rev, baseRev, label, ...adapter.event })`
- [ ] **Step 1: 写失败测试**（用一个测试内注册的假适配器 `fake`，change = 字符串，内容 = 字符串）：
  - `stale baseRev is rejected with current rev`：rev=3 时用 baseRev=2 调 `module_edit` → 工具结果 isError、文本含 `stale_rev` 与 `3`，内容不变
  - `edit records revision and emits module_edited`：成功后 `module_revisions` 多一行 source=ai，`eventsOfRun` 含 `module_edited` 且 rev=4
  - `undo restores previous snapshot only when untouched`：AI 改后 `module_undo` 回到改前；若之后有 source=user 修订，undo 返回错误不改
  - `publish requires approval`：`toolNeedsApproval` 对 `module_publish` 为 true；对 `module_read` 为 false
  - `tools hidden when module disabled`：关掉 form 后 compileTools 结果里的 `module_create` 参数 `module` 枚举不含 form；两个都关时 6 个工具都不挂
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现；搭建模式 `form` → skill `form-designer`、`landing_page` → skill `lp-generation`，提示词（`i18n-ignore`）要点：先读后改、只用 module_edit 改、baseRev 冲突就重读、发布用 module_publish 且要用户确认、数字只转述 module_stats；技能目录在 Task 5 / 10 建，这里先在 `shared/builtin-skills.ts` 登记名字
- [ ] **Step 4:** 跑本任务测试 + `tests/build-tool-unavailable*.test.ts` + `npm run check`
- [ ] **Step 5:** 提交 `feat(modules): AI 编辑层——读/改/撤回/发布/看数工具与修订记录`

### Task 3: 表单核心（共享逻辑、服务、REST、编辑层适配）

**Files:**
- Create: `shared/forms/form.ts`、`shared/forms/lint.ts`、`shared/forms/ai.ts`、`shared/forms/aiEdit.ts`、`shared/forms/aiReport.ts`、`shared/forms/templates.ts`、`shared/forms/api.ts`（Kumi 路由契约）、`server/forms/service.ts`、`server/forms/api.ts`、`server/forms/adapter.ts`
- Modify: `server/api.ts`（挂 `handleFormsApi`）
- Test: `tests/forms-core.test.ts`

**Interfaces:**
- Consumes: Task 1 实体与资产，Task 2 `registerModuleAdapter`、`recordRevision`
- Produces:
  - `shared/forms/*`：照搬 survey-form 同名文件（`FormDef`、`normalizeForm`、`repairForm`、`editableOf`、`lintForm`、`TEMPLATES` 等名字不变），只改 import 路径与去掉宿主依赖
  - REST（全部登录 + 工作空间；写 = `requireEdit`）：`GET /api/forms`、`POST /api/forms { name, template?, def? }`、`GET /api/forms/:id`（含 draft、draftRev、status、code、publishedVersion、settings，不含 submitKeyHash）、`PUT /api/forms/:id/draft { baseRev, def }` → `{ rev }` / 409 `stale_rev`、`PUT /api/forms/:id/settings { settings }`、`POST /api/forms/:id/publish { note? }` → `{ version }`、`POST /api/forms/:id/status { status: "collecting"|"paused" }`、`GET /api/forms/:id/versions`、`GET /api/forms/:id/versions/:v/diff`、`POST /api/forms/:id/rollback { version }`（把该版设为草稿并发布）、`POST /api/forms/:id/preview-link` / `DELETE` 重置、`POST /api/forms/:id/submit-key`（返回一次明文）
  - `formAdapter: ModuleAdapter<EditableForm>`：`read` 返回 `{ rev, content: editableOf(draft) }`；`applyChange` 走 `repairForm` + lint，差异摘要用 `diffForms(before, after): string[]`（新写在 `shared/forms/diff.ts`，按题 / 步骤 / 结束页 / 语言列出增删改）；`event = { form: newDraft }`
  - 发布时 `code` 首次生成（10 位小写字母数字，不可变）
- [ ] **Step 1: 写失败测试**：
  - `create from template and publish v1`：从 `nps` 模板建，发布后 `publishedVersion===1`、`status==="collecting"`、`code` 匹配 `/^[a-z0-9]{10}$/`
  - `draft save conflict`：baseRev 旧 → 409，body `code==="stale_rev"`
  - `ai edit keeps existing keys and option values`：经 adapter.applyChange 提交把 Q1 的 key 改名、选项 value 改掉的 EditableForm → 新草稿里 key 与 value 保持原值，summary 含该题「已修改」
  - `viewer cannot edit`：查看者 PUT draft → 403
  - `rollback republishes old version`
- [ ] **Step 2–4:** 失败 → 实现 → 通过（+ `npm run check`）
- [ ] **Step 5:** 提交 `feat(forms): 表单定义、草稿/版本/发布服务与 REST，接入编辑层`

### Task 4: 表单公开端、填写端 runtime、本体写入

**Files:**
- Create: `server/forms/runtime/src/*`（搬 survey-form `runtime/src/`：index、standalone、embed、style、i18n、events、types）、`scripts/build-form-runtime.mjs`、`server/forms/runtime.generated.ts`（入库）、`server/modules/public-router.ts`、`server/forms/public.ts`、`server/forms/ontology.ts`
- Modify: `server/api.ts`（在 `ensureOrigin` 之前调用 `handlePublicModules`，照 webhook 写法）、`server/index.ts`（非 `/api` 路径 `/f/*`、`/s/*` 交给 public-router）、`package.json`（`build` 前跑 `build:form-runtime`）
- Test: `tests/forms-public.test.ts`

**Interfaces:**
- Consumes: Task 3 服务；`server/ontology/signals/service.ts` 的 `ensureEventType` 做法、`server/ontology/objects.ts` 的 `insertObject` / `updateObject`
- Produces:
  - `handlePublicModules(req, res, url): Promise<boolean>`（处理了返回 true）
  - 路由：`GET /f/:code`、`GET /f/p/:token`、`GET /f/embed.js`、`OPTIONS|POST /api/public/forms/:code/responses`（正文 `{ responseId?, answers, locale, stepIndex, complete, clientId, source, durationMs, meta }`；接口来源需 `x-submit-key`）
  - 错误码：`form_paused`、`form_closed`（截止）、`form_full`、`origin_not_allowed`、`rate_limited`、`invalid_answers`、`bad_submit_key`
  - 响应头：CORS（`Access-Control-Allow-Origin` = 请求 Origin 若在白名单或白名单为空时 `*`；永不 `Allow-Credentials`）、`X-Robots-Tag: noindex`、HTML 页 CSP（`default-src 'none'; script-src 'self' 'nonce-…'; style-src 'self' 'unsafe-inline'; img-src https: data:; connect-src 'self'; frame-ancestors *`）
  - `ensureFormOntologyTypes(ctx): Promise<{ published: boolean }>`（发布表单时调用；键 `form_response`、`lead`）；`writeResponseObjects(workspaceId, responseId)`（类型已发布才写；幂等）；`backfillFormObjects(workspaceId, formId, limit = 500)`
  - 填写端系统文案沿用 runtime 自带 6 语言表；自定义事件按设计 §14-3（`kumi-form:*` CustomEvent、`dataLayer`、有 `ptengine.track` 则调用）
- [ ] **Step 1: 写失败测试**：
  - `cross-origin submit passes without csrf and ignores cookies`：Origin `https://shop.example.jp`（在白名单）、带登录 Cookie POST 提交 → 200、响应有 `access-control-allow-origin: https://shop.example.jp`、无 `allow-credentials`，答卷 `source` 为请求值
  - `submit rejected when paused/closed/full/origin`：四种情况分别得对应错误码且 `form_responses` 计数不变
  - `partial then complete updates same response`
  - `fill page renders published version not draft`：草稿改了题目、未发布，`GET /f/:code` HTML 里是已发布标题
  - `preview link does not store`
  - `response becomes ontology object when type published`；`backfill writes pending after publish`；`lead deduped by email`
  - `runtime generated file matches source`：重新跑 build 脚本的产物与入库文件逐字节相同
- [ ] **Step 2–4:** 失败 → 实现 → 通过
- [ ] **Step 5:** 提交 `feat(forms): 公开填写页、嵌入脚本、匿名提交与答卷进本体`

### Task 5: 表单统计、AI（新建 / 翻译 / 报告）、导入、内置技能

**Files:**
- Create: `server/forms/analytics.ts`（搬 survey-form `backend/src/analytics.ts`，数据源换成 `form_responses`）、`server/forms/report.ts`（搬 aiReport）、`server/forms/translate.ts`、`server/forms/import.ts`、`server/engine/builtin-skills/form-designer/SKILL.md`（+ `references/schema.md` = `FORM_SCHEMA_DOC` 的内容与题型说明）
- Modify: `server/forms/api.ts`、`server/forms/adapter.ts`（`stats`）、`builtin-skills.generated.ts`（`npm run gen:skills`）
- Test: `tests/forms-analytics.test.ts`

**Interfaces:**
- Consumes: Task 1 `completeOnce`、Task 3/4
- Produces:
  - REST：`GET /api/forms/:id/stats?from&to&filters` → `{ total, complete, completionRate, avgDurationMs, funnel: { label, count }[], questions: QuestionStat[] }`；`GET /api/forms/:id/responses?cursor&filters&q` / `GET …/responses/:rid` / `DELETE …/responses/:rid`；`GET /api/forms/:id/export?format=csv|xlsx`；`POST /api/forms/:id/translate { locales }`；`POST /api/forms/:id/reports { ask }` / `POST …/reports/:rid/followup { ask }` / `GET …/reports` / `DELETE …/reports/:rid` / `GET …/reports/:rid/html`；`POST /api/forms/import { json }`
  - 报告：AI 只出规格（`shared/forms/aiReport.ts` 的 spec）→ 程序计算 → AI 只写洞察；用 `completeOnce`（source `form_report`）
  - 新建表单的「先出题目再生成」由 Agent 在 `form` 搭建会话里完成（技能写清流程：`ask_user` 确认题目 → `module_create` → `module_edit`），不另做服务端 AI 新建接口
- [ ] **Step 1: 写失败测试**：`stats funnel and per-question`（造 5 份答卷：3 完整、2 停在第 1 步，漏斗 [5,3,3]，NPS 题分布正确）；`export csv has header by key`；`report numbers come from program`（替身模型返回规格与洞察，结果里的数字 = 程序算的）；`translate fills missing locales`（替身）；`import creates published form with responses`
- [ ] **Step 2–4:** 失败 → 实现 → 通过
- [ ] **Step 5:** 提交 `feat(forms): 统计、导出、AI 翻译与报告、导入与 form-designer 技能`

### Task 6: 官方模块界面外壳与 AI 面板

**Files:**
- Create: `src/features/modules/entries.ts`（菜单 / 探索 / 「+」/ ⌘K 共用的模型，纯函数）、`src/features/modules/ModuleListPage.tsx`（两模块共用的列表页骨架：PageHeader、新建按钮、搜索、表格行：名称、状态、更新时间、所有者）、`src/features/modules/AiPanel.tsx`（绑定资产的会话紧凑视图：消息流、输入框、停止、历史 / 新开）、`src/features/modules/useModuleSession.ts`、`src/features/modules/moduleEvents.ts`（订阅 `module_edited`）、`src/features/settings/ModulesSettings.tsx`
- Modify: `src/app/WorkspaceMenu.tsx`、`src/app/sidebarNav.ts`、`shared/ui-config.ts`（`UI_NAV_KEYS`）、`src/features/apps/ExplorePage.tsx` + `model.ts`（「Kumi 自带」一节）、`src/features/home/kumiBuild.ts` + `Composer.tsx`（「+」新建组加两项）、`src/app/search.ts`、`src/app/RouteView.tsx`、`src/app/pageTitle.ts`、工作空间设置页挂 ModulesSettings、服务端 `GET /api/modules/:id/session?assetId` → 最近的搭建会话 id 或新建（`POST /sessions` 带 build）
- Test: `tests/modules-entries.test.ts`

**Interfaces:**
- Consumes: Task 1 `GET /api/modules`、Task 2 事件与 build kinds
- Produces:
  - `workspaceModuleItems(modules: { id; enabled; count }[]): { id; label; count; route }[]`（关掉的不出现）
  - `<AiPanel assetId module onBeforeSend={() => Promise<void>} onEdited={(e: ModuleEditedEvent) => void} onRunStateChange={(running: boolean) => void} />`
  - `type ModuleEditedEvent = { assetId: string; module: ModuleId; rev: number; baseRev: number; label: string; ops?: unknown[]; form?: unknown }`
  - `useModuleDraft<T>(load: () => Promise<{ rev: number; value: T }>, save: (baseRev: number, value: T) => Promise<{ rev: number }>, { debounceMs: 800 })` → `{ value, rev, setValue, flush(): Promise<void>, status: "saved"|"saving"|"dirty"|"conflict", reload() }`（放 `src/features/modules/useModuleDraft.ts`）
- [ ] **Step 1: 写失败测试**：`menu group hides disabled modules`；`composer build options include landing_page and form for editors not viewers`；`search fixed pages include module lists`；`useModuleDraft conflict status on 409`（纯逻辑抽成 `draftMachine.ts` 测试）
- [ ] **Step 2–4:** 失败 → 实现 → 通过；本地起服务用 Chrome 看菜单、探索页、「+」菜单两宽度截图无遮挡
- [ ] **Step 5:** 提交 `feat(modules): 入口（菜单/探索/「+」/⌘K）、模块开关设置、AI 面板与草稿同步`

### Task 7: 表单界面（一）——列表、新建、编辑器

**Files:**
- Create: `src/features/forms/FormsListPage.tsx`、`FormNewPage.tsx`、`editor/FormEditorPage.tsx`、`editor/QuestionTree.tsx`、`editor/QuestionProps.tsx`、`editor/LogicPanel.tsx`、`editor/ThemePanel.tsx`、`editor/LanguagesPanel.tsx`、`editor/FormPreview.tsx`（用 `AssetFrame` 渲染 runtime 预览 HTML，选中题目经 postMessage 回传）、`api.ts`
- Modify: `src/app/RouteView.tsx`
- Test: `tests/forms-ui.test.ts`

**Interfaces:**
- Consumes: Task 3 REST、Task 6 `ModuleListPage`、`AiPanel`、`useModuleDraft`、Task 4 runtime 的预览模式（`GET /api/forms/:id/preview-html` 返回草稿渲染 HTML，带 `data-kumi-select` 选中协议——本任务在服务端加这个只读接口）
- Produces: 编辑器在 `onEdited` 里用事件里的 `form` 替换草稿；发送前 `flush()`
- 参照 survey-form `web/src/` 的组件拆法与交互，静态稿 02、03 的布局
- [ ] **Step 1: 写失败测试**（纯函数）：`question tree groups by step with logic counts`；`add question picks unique key`；`languages panel lists missing translations`
- [ ] **Step 2–4:** 失败 → 实现 → 通过；Chrome 走一遍：新建（模板）→ 编辑题目 → 加逻辑 → 改外观 → 加语言并 AI 翻译 → 在 AI 面板让它加一题并看到画面即时变化 → ⌘Z 撤回；1440 与 1024 宽截图核对
- [ ] **Step 5:** 提交 `feat(forms): 表单列表、新建、编辑器（题目/逻辑/外观/语言/预览/AI 面板）`

### Task 7S: 同步 survey-form 1.8.3 → 1.21.2 的特性与修复

**Files:** `shared/forms/*`、`server/forms/*`（含 runtime 与 runtime.generated.ts）、`src/features/forms/*`、必要时新迁移（新文件，不改已有迁移）、`shared/i18n/locales/{en,ja}/officialModules.ts`
**Reference:** `/tmp/survey-form-latest`（`origin/release/nigma/1.21.2`）、其 `CHANGELOG.md` 1.9.0 – 1.21.2、`git -C /tmp/survey-form-latest diff 56a5923 HEAD -- shared runtime backend web/src`
**Spec:** 设计文档 §15（同步范围与不同步项）

- [ ] **Step 1:** 逐条读 CHANGELOG 1.9.0 – 1.21.2，在报告里列出「同步 / 不同步（理由）」清单，按 §15 取舍
- [ ] **Step 2:** 把 survey-form 对应测试（`tests/shared/*`、`tests/backend/*` 中与同步项相关的）改写成 Kumi 的 node:test 测试并先跑红：至少覆盖 answer piping 渲染与落空跳过、carry forward、`carryMayBeEmpty` 与发布前检查新口径、阿拉伯语 RTL、题号按实际路径、开始时间倒推、导出按文字、Shopify 推送（假 Shopify 服务：按邮箱找顾客、加标签、写字段、失败退避）
- [ ] **Step 3:** 合入 shared / runtime / server / 编辑器界面的改动（Kumi 的 i18n、组件与安全边界不退化；Shopify 用工作空间已有的 Shopify 集成调用）
- [ ] **Step 4:** 跑通新测试 + 已有表单测试（sqlite 与 pg）+ `npm run check` + `npm run lint`；浏览器走查 piping、carry forward、阿拉伯语画布与填写页，截图核对
- [ ] **Step 5:** 提交 `feat(forms): 同步 survey-form 1.21.2（引用答案、选项继承、阿拉伯语 RTL、AI 结构先行、Shopify 推送等）`

### Task 8: 表单界面（二）——发布与分析

**Files:**
- Create: `src/features/forms/publish/*`（链接与二维码、内嵌 / 弹窗 / 手动触发代码、收集规则、答卷去哪〔本体开关与状态〕、提交接口与密钥、转发、自定义事件、版本与差异、暂停）、`src/features/forms/analytics/*`（概览 KPI、漏斗、逐题、文本检索、答卷列表与详情、筛选、导出、AI 报告页签）
- Test: `tests/forms-publish-ui.test.ts`
- Consumes: Task 3–5 REST；二维码用 `qrcode-generator`（加依赖，精确版本）；图表按 `docs/design-system.md` 的数据色
- [ ] **Step 1: 写失败测试**（纯函数）：`embed snippet uses public url and code`；`popup config serializes trigger and frequency`；`ontology status text for unpublished types`
- [ ] **Step 2–4:** 失败 → 实现 → 通过；Chrome 走查：发布 → 用无登录的独立浏览器上下文打开链接填完 → 分析页看到答卷与漏斗 → AI 报告 → 本体里查到答卷对象
- [ ] **Step 5:** 提交 `feat(forms): 发布面（分享/规则/对接/版本）与分析（统计/答卷/导出/AI 报告）`

### Task 9: 落地页服务端

**Files:**
- Create: `shared/landing-pages/source.ts`（`BLANK_V4_HTML`、`freshPtId`、`mediaUrlFor(pageId, sha, ext)`、`rewriteMediaForPublish(html, pageId)`）、`server/landing-pages/core.ts`（jsdom + `createCore` 单例、启动时 golden 自检状态）、`server/landing-pages/service.ts`、`server/landing-pages/ops.ts`（补 id、护栏、apply）、`server/landing-pages/compile.ts`（`exportDocument` → 成品 + issues + 阻止项）、`server/landing-pages/publish.ts`、`server/landing-pages/hosting.ts`（`/s/:slug/*`）、`server/landing-pages/beacon.ts`、`server/landing-pages/ontology.ts`、`server/landing-pages/api.ts`、`server/landing-pages/adapter.ts`
- Modify: `server/api.ts`、`server/modules/public-router.ts`
- Test: `tests/landing-pages-server.test.ts`

**Interfaces:**
- Consumes: Task 1/2/4（public-router）
- Produces:
  - REST：`GET/POST /api/landing-pages`、`GET /api/landing-pages/:id`、`PUT …/:id/draft { baseRev, source }`（服务端 `normalize` + `validate`，不合规 400 `invalid_source`）、`POST …/:id/versions { note? }`、`GET …/:id/versions`、`GET …/:id/versions/:v/html`（预览成品）、`POST …/:id/versions/:v/restore`、`GET …/:id/check`（issues 与阻止项）、`POST …/:id/publish { version? }`、`POST …/:id/unpublish`、`POST …/:id/address { slug }`、`POST …/:id/media`（multipart 或 `{ dataUrl }`，≤ 10 MB，png/jpeg/webp/gif/svg→拒绝 svg 中的脚本）、`GET …/:id/media/:file`（登录）、`GET …/:id/zip`、`POST …/:id/copy-to-assets`、`GET …/:id/stats?from&to`
  - 公开：`GET /s/:slug/` 与 `/s/:slug/img/:file`（Kumi 托管）、`OPTIONS|POST /api/public/landing-pages/:id/events { kind: "view"|"click"|"submit", key? }`
  - `applyOps(source: string, ops: EditOp[]): { ok: true; source: string; ops: EditOp[] /* 补好 id */ ; inverse: EditOp[] } | { ok: false; code: string; index: number }`
  - `compilePage(source, pageId): Promise<{ html: string; files: Record<string, Uint8Array>; issues: Issue[]; blocking: string[] }>`（files 含 `/index.html` 与 `/img/*`，信标脚本注入在这里）
  - 托管选择：`platformPublishConfig()` 齐全且工作空间 `settings.publish.enabled` → edge（`publishStaticSite`，脚本名 `lp-<slug>`），否则 kumi（`<KUMI_PUBLIC_URL>/s/<slug>/`）
  - 本体：发布时 upsert 原生类型 `landing_page`（名称、地址、版本、发布时间）；信标按天写 `landing_page_stats`，并 upsert `landing_page_daily` 对象（类型同样按 §14-4 的方式确保）
- [ ] **Step 1: 写失败测试**：`insert without ids gets ids`；`script fragment rejected atomically`（含 `<script>` 或 `onclick` 的 insert → `ok:false`，草稿字节不变）；`stale draft save 409`；`publish to kumi hosting serves page and images`（未配平台 → `GET /s/<slug>/` 200，图片路径改写为 `img/<sha>.png` 且可取到）；`publish to edge uses publishStaticSite`（`startAppsPlatform` 假平台，files 含 `/index.html`）；`publish blocked by issues`；`beacon aggregates by day`（同日 3 次 view → count 3，跨域 CORS）；`address change unpublishes old`；`golden verify passes`
- [ ] **Step 2–4:** 失败 → 实现 → 通过
- [ ] **Step 5:** 提交 `feat(landing-pages): 服务端——草稿、操作校验、编译、版本、发布与托管、信标、本体`

### Task 10: 落地页生成技能与 Figma 还原

**Files:**
- Create: `server/engine/builtin-skills/lp-generation/`（搬 `~/Downloads/ptx-lp-generation` 全部 md/yaml，`SKILL.md` 改写：输出语言跟用户目标语言、Step3 改为「用 module_edit 逐块 insert 到 v4 页」，新增 `references/v4-format.md`：三层结构、叶子四类与 `data-pt-type` 写法、Tailwind 三槽、`@theme` token、禁止项、id 由平台补；带 2 个完整区块示例）、`server/engine/builtin-skills/lp-figma/SKILL.md`、`server/landing-pages/figma.ts`、`shared/platform-guides.ts` 加 Figma 模板（个人访问令牌，头 `X-Figma-Token`，接入步骤文案）
- Modify: `server/modules/tools.ts`（`figma_read`）、`index.html`（CSP：`img-src 'self' data: blob: https:`；字体 / 样式按 lp-editor 画布需要加 Google Fonts 源）、`builtin-skills.generated.ts`
- Test: `tests/landing-pages-figma.test.ts`
- Produces: `figma_read { url, nodeId? }` → `{ file, frames: { id, name, width, height, layout }[], images: { nodeId, url }[] }`（节点树裁剪：类型、名称、尺寸、自动布局、填充色、文字与字体、圆角；图片经 Figma images 接口导出为 png，存入 `module_media`，返回 Kumi 媒体地址）；无连接时返回 `figma_not_connected` 与接入指引
- [ ] **Step 1: 写失败测试**（假 Figma 服务）：`parses file key and node id from url`（`/design/` 与 `/file/` 两种、`node-id=1-2` → `1:2`）；`trims node tree`；`exports images into module media`；`not connected error`；`lp-generation skill references v4-format`（生成的技能清单里有该文件）
- [ ] **Step 2–4:** 失败 → 实现 → 通过
- [ ] **Step 5:** 提交 `feat(landing-pages): lp-generation 与 Figma 还原技能、Figma 读取工具、画布 CSP`

### Task 11: 落地页编辑器宿主

**Files:**
- Create: `src/features/landing-pages/editor/LandingPageEditorPage.tsx`、`editorHost.ts`（`openEditor(container, source, callbacks)` 包 `createEditor`，frames PC 1920 / 手机 375，总线）、`TopBar.tsx`、`InsertMenu.tsx`、`left/LayersPanel.tsx`、`left/ComponentsPanel.tsx`、`left/FontsPanel.tsx`、`left/CodePanel.tsx`、`slots/Toolbar.tsx`、`slots/ContextMenu.tsx`、`slots/RteToolbar.tsx`、`slots/FrameBar.tsx`、`inspector/StylePanel.tsx`、`inspector/AnimationPanel.tsx`、`inspector/ActionPanel.tsx`、`inspector/SettingsPanel.tsx`、`PreviewFrames.tsx`、`PageCheck.tsx`、`VersionsDrawer.tsx`、`kumiFormComponent.ts`
- Test: `tests/landing-pages-editor.test.ts`
- Consumes: Task 6 `AiPanel`、`useModuleDraft`；Task 9 REST
- 要点：参照 frontend-base v4 宿主（`editor-host/`、`components/landing-page-editor-v4/`）实现同样的能力，界面用 Kumi 组件；`onBeforeSend` = `flush()` 再 `aiStartTurn()`，`onRunStateChange(false)` → `aiEndTurn()`；`onEdited` → `aiApplyBlock({ baseVersion: 本轮起点 version, ops })`，`applied=false` 或 rev 跳号 → `reload()`；工具条「AI 改文案」= 选中元素作为引用、在 AI 面板预填「给这段文字三个更好的版本」；页面检查用 `inspectPage` 三类 + CTA 高亮 + 「AI 命名埋点」（发给 AI 面板）；Kumi 表单库组件按设计 §8（退路在页面检查里说明）
- [ ] **Step 1: 写失败测试**（纯函数）：`send flushes pending draft before run`（编辑器控制器的状态机：dirty 时 send 先 flush）；`edited event with mismatched rev triggers reload`；`insert menu maps to InsertKind`；`style panel slot labels for split values`
- [ ] **Step 2–4:** 失败 → 实现 → 通过；Chrome 走查：空白页 → 插入区块 / 标题 / 按钮 / 图片（上传）→ 改样式两端分开 / 合并 → 动画 → 点击动作 → AI 面板改文案（即时变化，⌘Z 撤回）→ 存为版本；1440 / 1280 宽截图核对遮挡
- [ ] **Step 5:** 提交 `feat(landing-pages): 编辑器宿主（画布、图层、插入、工具条、检视面板、页面检查、AI 面板）`

### Task 12: 落地页其余页面

**Files:**
- Create: `src/features/landing-pages/LandingPagesListPage.tsx`、`LandingPageNewPage.tsx`（一句话 / 照 Figma 还原 / 空白页；前两者进 `landing_page` 搭建会话，生成中跳编辑器）、`publish/LandingPagePublishPage.tsx`（地址、检查、版本、这页在本体里、网站数据〔晚点〕虚线说明、其他出口）、`data/LandingPageDataPage.tsx`、`api.ts`
- Test: `tests/landing-pages-pages.test.ts`
- [ ] **Step 1: 写失败测试**（纯函数）：`hosting label edge vs kumi`；`stats series fills missing days with zero`；`ad match row hidden when no ad landing objects`
- [ ] **Step 2–4:** 失败 → 实现 → 通过；Chrome 走查：首页「+ → 落地页」一句话建页（真实模型）→ 编辑器里看页面逐块长出 → 发布 → 匿名打开地址、点 CTA → 数据页看到 view / click
- [ ] **Step 5:** 提交 `feat(landing-pages): 列表、新建（一句话/Figma/空白）、发布与数据页`

### Task 13: 文档、帮助站、全量测试、走查与真实模型复测

**Files:**
- Create: `docs/MODULES.md`（官方模块总览、编辑层契约、公开端、安全边界、运维变量）、`help/src/content/docs/<语言>/…` 下表单与落地页两篇用户视角文章（按帮助站现有结构，中英日）
- Modify: `README.md`、`docs/ARCHITECTURE.md`、`docs/API.md`、`docs/DATABASE.md`、`docs/APPS.md`（官方模块与自定义应用的区别一节）、`docs/LAUNCH-CHECKLIST.md`（自定义域名、套餐额度、Ptengine 原生源）、`.env.example`（如有新变量）、`scripts/ui-walkthrough.mjs` 或新增 `scripts/modules-walkthrough.mjs`
- [ ] **Step 1:** `npm run check`、`npm run lint`、`npm test`、`npm run test:pg` 全部通过（失败就修，修完重跑）
- [ ] **Step 2:** `npm run build` 通过；走查脚本跑通两个模块的首次使用旅程并输出截图
- [ ] **Step 3:** 用真实模型（3008 实例的模型配置）各跑一次：一句话建表单、一句话建落地页、编辑器里 AI 改表单、AI 改落地页、对话里「发布吧」走确认卡；有问题修了再跑，直到通过
- [ ] **Step 4:** 提交文档与走查脚本
