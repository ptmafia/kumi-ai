# 学一下（L 流）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用户交一段讨论 / 文档 / 已接上的 Notion 页说「学一下」，Kumi 出一张「学到的 N 条」对比卡，确认后逐条写进策略与原则、决策记录、主推、团队记忆、个人记忆（口径走本体变更卡），可逐条撤回；成员的团队条目先对他本人生效并交给所有者（决策台 `learned` 来源）；回答来源行标「学到的」。

**Architecture:** 一个新的 Kumi 工具 `save_learnings`（要确认，预览组件 `learn`），服务端 `server/learn/` 负责读原文、核对原话、算写入目标（plan）、写入与撤回（apply / revert）、记录表 `learn_items`；决策台来源 `server/decisions/sources/learned.ts`；前端确认卡面板与结果卡 `src/features/learn/`，输入框「+ → 学一下」标签只是给消息加上「学一下：」。

**Tech Stack:** TypeScript、node:test（`node --import tsx --test`）、TypeORM（sqlite / pg）、React、typebox、fflate（已有依赖）。

**Spec:** `docs/superpowers/specs/2026-10-26-l-design.md`（契约：`docs/superpowers/specs/2026-10-26-decision-contract.md`）

## Global Constraints

- 系统提示词不改；`tests/kumi-ontology-scope.test.ts`：系统提示词 ≤ 8,100 tokens、首轮工具 ≤ 40。
- 迁移编号 `17580000792xx`（本流用 `1758000079200`）。
- 译文只放 `shared/i18n/locales/{en,ja}/learn.ts`（不改 `decisions.ts` 字典）；用户可见字三语；不露供应商名；不用「一键」。
- 不碰决策台页面（d 流）与缺口建议（g 流）；不新增通知。
- 每条出处必须是原文原话（`verifyQuote`），一张卡最多 8 条。
- 不装依赖、不读 .env、不碰 3008；提交 `git commit -m … -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

1. 原话核对：模型稍改原话（全角/半角、空白、大小写）仍应通过；真编的出处必须被退回 → Task 3 测试覆盖 fold 后匹配与不匹配。
2. 成员确认后又自己撤回，所有者那边那件事要消失 → Task 5 测试。
3. 所有者撤回（决策台）后成员的个人那份要恢复、这件事回到清单 → Task 5 测试。
4. 替换已有原则后撤回，旧原则的值要原样回来 → Task 4 测试。
5. 个人记忆关着时成员的团队条目不能「先对你生效」，卡上要写明，不能报错 → Task 3 测试。

---

### Task 1: 共用类型、纯函数与表

**Files:**
- Create: `shared/learn.ts`, `server/db/migrations/1758000079200-LearnItems.ts`
- Modify: `server/db/entities.ts`（`LearnItems` 实体）, `server/db/migrations/index`（按现有登记方式）
- Test: `tests/learn-shared.test.ts`

**Interfaces — Produces:**
- `LEARN_KINDS = ["strategy","decision","featured","note","definition","preference"] as const`；`type LearnKind`
- `LEARN_MAX_ITEMS = 8`
- `type LearnItemInput = { kind; title; after; before?; usage; quote; replaces?; start?; end?; products?: string[]; term? }`
- `type LearnStatus = "active"|"pending_owner"|"awaiting_check"|"declined"|"reverted"|"failed"`
- `type LearnCardItem`（预览一条：`index, kind, title, before, beforeAt?, after, usage, quote, paragraph, target: LearnTarget, scope: "team"|"personal", owner?: string, disabled?: DecisionText-like {m,p}, conflict?: boolean, newType?: boolean`）、`type LearnCardData = { source: string; same: number; unclear: string[]; items: LearnCardItem[]; member: boolean; owner?: string }`
- `type LearnBatchView = { batchId; source: { name; assetId? }; items: { id; kind; title; target; status; error?; decidedBy?; canRevert: boolean }[]; at: number; canRevertAll: boolean }`
- `paragraphOf(text: string, quote: string): number | null`（按空行 / 换行分段，fold 后找原话所在段，从 1 数）
- `learnTargetLabel(kind): string`（msg：策略与原则 / 决策记录 / 本月主推 / 团队记忆 / 本体口径 / 你的记忆）、`learnKindLabel(kind)`（新策略 / 决定 / 主推 / 要注意 / 新口径 / 只关于你）
- 表 `learn_items`：`id, workspaceId, batchId, userId, sessionId, runId, sourceName, sourceAssetId, kind, scope, status, title, before, after, usage, quote, paragraph, target(JSON), personalId, error, decidedBy, decidedAt, createdAt`，索引 `(workspaceId, batchId)`、`(workspaceId, status)`

- [ ] Step 1: 测试 `paragraphOf("A 段\n\n第二段 Meta 放到七成\n第三段", "meta 放到七成") === 2`、找不到返回 null；kind 标签三语有译文（i18n 测试会查）。
- [ ] Step 2: 跑 `node --import tsx --test tests/learn-shared.test.ts` → FAIL
- [ ] Step 3: 实现 shared/learn.ts、实体、迁移（照 `1758000079000-DecisionReceipts.ts` 写法，sqlite / pg 都建）
- [ ] Step 4: 测试通过；Commit

### Task 2: 读原文（含 .docx）

**Files:**
- Create: `server/engine/docx-text.ts`, `server/learn/source-text.ts`
- Modify: `server/engine/uploads.ts`（docx 内联）、`server/engine/references.ts`（docx 资产读正文）、`server/ontology/context/tools.ts`（导出 `documentText`）
- Test: `tests/learn-source.test.ts`

**Interfaces — Produces:**
- `docxText(bytes: Uint8Array): string | null`（fflate `unzipSync` 取 `word/document.xml`，`</w:p>` 断段，`<w:t>` 取字，`<w:tab/>` 空格，实体解码；失败 null）；`isDocx({name, mimeType})`
- `type LearnSource = { kind: "conversation" } | { kind: "attachment"; id: string } | { kind: "asset"; id: string } | { kind: "integration"; integration: string; action: string; input?: Record<string, unknown> }`
- `sourceTexts(tc: ToolContext, s: LearnSource): Promise<{ texts: string[]; full: string; assetId?: string }>`（conversation → `sessionUserTexts`；attachment → 上传文件文本 / docx；asset → `workspaceAsset` + `referenceContent`；integration → `callIntegration` 读动作 + `documentText`，写动作拒绝）

- [ ] Step 1: 测试：用 fflate `zipSync` 造一个最小 docx（两段），`docxText` 得到两段；`attachmentsBlock` 对 docx 附件内联正文（不再写「无法读取」）；`sourceTexts` 对 conversation / attachment / asset / integration 四种都拿到文字，integration 写动作被拒。
- [ ] Step 2: FAIL → Step 3 实现 → Step 4 PASS → Commit

### Task 3: plan——核对、目标、冲突、权限

**Files:**
- Create: `server/learn/plan.ts`
- Modify: `server/ontology/context/tools.ts`（导出 `ensureTemplateType(t, templateId)`：没有这一类时按模板建，复用 define_context_type 的 saveChangeSet + autoApply；导出 `runtimeOf`、`contextTypeOf` 需要的最小部分）
- Test: `tests/learn-plan.test.ts`

**Interfaces — Produces:**
- `type SaveArgs = { title: string; source: LearnSource; items: LearnItemInput[]; same?: number; unclear?: string[]; skip?: number[] }`
- `planLearning(tc: ToolContext, a: SaveArgs): Promise<LearnPlan>`；`LearnPlan = { card: LearnCardData; items: PlannedItem[]; source: {...texts, full, assetId?} }`，`PlannedItem = LearnCardItem & { input: LearnItemInput; typeName?: string; replaceOid?: string; replaceRow?: Record<string, unknown> }`
- 规则：条目数 1–8；每条 quote 用 `verifyQuote(quote, texts)`，不过 → `CallRefused`（「第 i 条的原话在原文里找不到：照抄原文里的一句」）；featured 要 products；definition 要 term。
- 范围：context 类（strategy/decision/featured）能编辑公共本体 → team，否则成员路径；note：owner/editor → team，否则成员路径；definition：owner/editor → team（对话里出变更卡），否则交给所有者；preference → personal。
- 成员路径：`scope: "team"`、`owner` = 所有者显示名；个人记忆关着时 `disabled` 不出现，改写 `personalOff: true`（只交给所有者）。
- 不能写的：没有公共本体 → context 类 `disabled`；preference 在个人记忆关着时 `disabled`。
- 冲突：`replaces`（这一类里的对象 id）或 `similarTo` 第一条 → `before` = 那条的标题、`beforeAt` = 记录日期、`conflict: true`。

- [ ] Step 1: 测试（DTC 模板公共本体 + 已记一条「Meta 花费占比不超过 60%」）：所有者 plan 出 5 条，strategy 条 before 来自库里那条；原话改全角 / 大小写仍通过；编的原话被退回；成员 plan 团队条目写 owner；成员 + 个人记忆关 → personalOff；没有公共本体的工作空间 context 条 disabled。
- [ ] Step 2: FAIL → Step 3 实现 → Step 4 PASS → Commit

### Task 4: apply / 结果 / 撤回

**Files:**
- Create: `server/learn/service.ts`, `server/learn/routes.ts`（挂到 `server/api.ts`）
- Test: `tests/learn-service.test.ts`

**Interfaces — Produces:**
- `applyLearning(tc: ToolContext, plan: LearnPlan, skip: Set<number>): Promise<{ batchId; written: {index; status; error?}[]; definitions: {term; after; quote}[]; assetId?: string }>`：先存原文页面资产（来源是 asset 时不复制；有团队条目时 visibility "view"）；按条写：context → 需要时 `ensureTemplateType`，insert 或 update（存 prev）；note → `addResource(memory, scope workspace)`；preference → `writeMemory`；definition → status awaiting_check（不写）；成员团队条目 → 个人那份 `writeMemory`（内容前缀「团队还没定（已交给 {owner}）：」）+ status pending_owner。
- `batchView(ctx, batchId): Promise<LearnBatchView>`（definition：公共本体已发布指标里有标题 / 同义词 = term 且发布时间晚于学的时间 → active）
- `revertItem(ctx, itemId)`, `revertBatch(ctx, batchId)`：只能学的人；所有者已定下的团队那份 403「团队的那份由 {owner} 定的，要撤回请找他」；context 新增 → delete，替换 → 还原 prev；memory → 删；personal → 删；pending_owner → 撤回个人那份 + status reverted。
- `acceptTeam(ctx, batchId, itemIds)`, `dismissTeam(ctx, batchId)`, `undoAccept(ctx, data)`（给决策来源用）
- HTTP：`GET /api/learnings/batches/:id`、`POST /api/learnings/items/:id/revert`、`POST /api/learnings/batches/:id/revert`

- [ ] Step 1: 测试：所有者 apply 后策略（带结束日期、旧的无结束日期 → 新增一行，旧行保留）、决策、主推（每商品一行）、团队记忆、个人记忆都在；原文页面资产存在；撤回替换型条目旧值复原；batch 撤回全部；别人不能撤；definition 未发布 awaiting_check、发布同名指标后 active。
- [ ] Step 2: FAIL → Step 3 → Step 4 PASS → Commit

### Task 5: 决策台来源 `learned`

**Files:**
- Create: `server/decisions/sources/learned.ts`, `shared/i18n/locales/{en,ja}/learn.ts`
- Modify: `server/decisions/sources/index.ts`（一行 import）、`shared/i18n/locales/index.ts`、`src/lib/locale-{en,ja}.ts`（登记 learn 模块）
- Test: `tests/learn-decisions.test.ts`

**Interfaces — Consumes:** Task 4 的 `acceptTeam / dismissTeam / undoAccept`。**Produces:** 契约里的来源（`learned:<batchId>`，later，score 50；actions `accept`(revert)、`dismiss`(none)、`deferAction()`）。含 definition 时 accept 另外为所有者新建 Kumi 会话并 `runWithHarness` 发一句「把…加进团队本体」，outcome.link 指向它。

- [ ] Step 1: 测试：成员 apply 后所有者 `listDecisions` 有这一件（标题、blocker、推荐理由三语有译文）、成员自己看不到；accept 后团队那份写进、成员个人那份删掉、不再列出；`revertDecision` 后团队那份拿掉、个人那份恢复、重新列出；dismiss 后成员个人那份还在、结果视图写 declined；成员撤回自己的批后所有者清单里消失。
- [ ] Step 2: FAIL → Step 3 → Step 4 PASS → Commit

### Task 6: 工具 `save_learnings`

**Files:**
- Create: `server/learn/tool.ts`
- Modify: `server/engine/tools.ts`（compileTools 里注册，和改界面工具同一处）、`shared/tool-names.ts`（如有登记表）
- Test: `tests/learn-tool.test.ts`、跑 `tests/kumi-ontology-scope.test.ts`

**Interfaces — Produces:** 工具名 `save_learnings`，标签「学一下」；`approvalPolicy` true、`forced`（每次确认）、`previews` → `{ component: "learn", data: LearnCardData, editable: ["/skip"], schema, fields: {} , impact: [], warnings: [] }`；execute 重新 plan → apply → 结果 details `{ kind: "learned", batchId }`，给模型的文字：写了几条、交给所有者几条、口径类下一步（接着在这个对话里改团队本体，出本体变更卡，发布后生效）。只给 Kumi 自己的顶层对话（非评估 / 自动化 / API Key）。说明文字常量（不按人变）。

- [ ] Step 1: 测试（脚本化模型）：Kumi 调 save_learnings → 确认卡 preview.component = learn；带 `args.skip=[1]` 确认 → 第 2 条没写；结果 details.kind = learned；评估会话没有这个工具；系统提示词预算测试照过。
- [ ] Step 2: FAIL → Step 3 → Step 4 PASS → Commit

### Task 7: 来源行「学到的」

**Files:**
- Modify: `shared/sources.ts`（kind `learned`，字段 `learn?: { target; source; assetId?; quote; at }`）、`server/ontology/context/tools.ts`（find_context 返回的条目 id 命中 active 的 learn_items → `noteSources`）、`src/features/conversation/SourcesLine.tsx`
- Test: `tests/learn-sources.test.ts`（服务端）+ SourcesLine 静态渲染断言

- [ ] Step 1: 测试：学完后另一轮 Kumi 调 find_context，运行出处里有 kind learned、name 是条目标题、learn.source 是原文名；撤回后不再出现；SourcesLine 渲染「学到的·…」与「打开原文」。
- [ ] Step 2–4 → Commit

### Task 8: 界面

**Files:**
- Create: `src/features/learn/LearnCard.tsx`（`LearnPreview`：勾选、四行、390 上下排；`LearnedCard`：结果卡，现取 batch、撤回 / 全部撤回）、`src/features/learn/model.ts`（纯函数：主按钮字、行状态）
- Modify: `src/features/cards/PreviewPanel.tsx`（component learn）、`src/features/conversation/ApprovalCard.tsx`（summary 增 `deny`、`confirmFor(args)`、`inlineEdit`）、`approvalSummary.ts`、`labels.ts`、`src/features/cards/registry.tsx`（TOOL_CARDS.save_learnings）、`Composer.tsx`（`learn` 属性：「+」项、蓝色标签、提示语）、`useConversation.ts` 与 `HomePage.tsx`（发送时加「学一下：」前缀）、`shared/cards/types.ts`（PreviewView component 加 `learn`）
- Test: `tests/learn-ui.test.tsx`（静态渲染：主按钮字随勾选变、成员文案、disabled 行、结果卡状态）

- [ ] Step 1–4 → Commit

### Task 9: 文档、走查、复核、验证、验收页

- README、`docs/ARCHITECTURE.md`、帮助站三语相关页（记忆 / 背景信息 / 等你处理附近新增或改写「学一下」）；`node scripts/build-mcp-app.mjs`（如受影响）。
- 走查脚本 `scripts/learn-walkthrough.mjs`（生产构建、临时库、随机端口、脚本化模型、假平台）：1440 / 390、中英日、键盘、减少动态效果；截图 `~/Downloads/kumi-research/roadmap-shots/l/`。
- 两位 opus 复核（代码 / 设计），修 Critical + Important，各配先失败后通过的测试；设计分 ≥ 80。
- 真实模型小对照（基线 main / 修后各 2 次）+ 一条普通问数对照。
- `npm run check`、`npm test`、pg（库 `kumi_l`）、帮助站 build。
- 验收页 `~/Downloads/kumi-research/roadmap-acceptance/l.html`。
