# 缺什么自己提（建议补上）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kumi 记下自己补得上的缺口（连接、平台动作、看板、定时报告、技能），过门槛后在所有者的「等你处理」里写成一条建议；所有者点「补上」后 Kumi 用现有搭建能力在后台建、核对、上线，并在当初答不了的会话里写「已补上 · 重新回答」。

**Architecture:** 新模块 `server/suggestions/`（记、门槛、开工、核对）+ 决策台来源 `server/decisions/sources/suggestion.ts`（契约 kind `suggestion`）。缺口来自三处：`report_ontology_gap` 新种类（模型声明）、`offerMissing`（没接的平台）、本体动作缺写动作被拦下。开工复用 `runWithHarness` + `startBuild` / 先接后答 / `startAppBuild` / `createAutomation`；搭建会话里对应的那一张创建确认卡免确认（所有者已在「补上」拍过板）。前端只加对话里那一行与个性化里的恢复列表。

**Tech Stack:** TypeScript、TypeORM EntitySchema（sqlite + pg）、node:test、React。

**Spec:** `docs/superpowers/specs/2026-10-26-g-design.md`（契约：`docs/superpowers/specs/2026-10-26-decision-contract.md`）

## Global Constraints

- 迁移编号 `1758000079400`；表 `suggestions`、`suggestion_hits`；只写 sqlite 与 pg。
- 门槛：最近 7 天 ≥ 2 次，或最近 30 天（`GAP_WINDOW_DAYS`）≥ 2 个人，或 `wishedBy` 有值；同时最多 3 条；先不 30 天（`GAP_UNDO_COOLDOWN_DAYS`）；不再提永久（个性化里能恢复）。
- 决策项：`id = "suggestion:<id>"`、`urgency: "later"`、`score = 40 + min(20, hits7d × users × 2)`；只给 `role === "owner"`。
- 积分默认估计：connection 5、action 15、dashboard 40、skill 15、report 10（同类最近 90 天平均优先）。
- 文案：源文案简体中文用 `msg()` / `t()`，英日译文放 `shared/i18n/locales/{en,ja}/suggestions.ts`；用户内容只进参数；界面不露供应商名；不写「一键」。
- 不碰决策台页面（d 流）、学一下（l 流）；不新增通知；系统提示词不动。
- 提交：`git commit -m "…" -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- 同一轮里模型调了 `report_ontology_gap(connection)` 且服务端 `offerMissing` 也记了同一个平台：只算 1 次（建议 + 运行唯一）。→ Task 2 测试。
- 成员的会话：所有者的「在会话里看」不能指向别人的私有会话。→ Task 4 测试 `link` 只在最近一次是所有者自己时给。
- 正在补的时候再碰到同一件事：不新开一条、不回到清单；对话里写「正在补上」。→ Task 2/6 测试。
- 搭建会话里免确认只放行那一张创建卡（publish_app / create_skill / save_integration），别的写操作照常问。→ Task 5 测试。
- 补上前所有者自己在对话里点了「连接 X」：建议自动记成补上，不再留在清单。→ Task 5 测试。

---

### Task 1: 数据与共用定义

**Files:**
- Create: `server/db/migrations/1758000079400-Suggestions.ts`, `shared/suggestions.ts`, `shared/i18n/locales/en/suggestions.ts`, `shared/i18n/locales/ja/suggestions.ts`
- Modify: `server/db/entities.ts`（`SuggestionRow`、`SuggestionHitRow`、`Suggestions`、`SuggestionHits`）, `server/db/data-source.ts`, `shared/i18n/locales/index.ts`
- Test: `tests/suggestions-shared.test.ts`

**Interfaces — Produces:**
- `SUGGESTION_KINDS = ["connection","action","dashboard","report","skill"]`、`type SuggestionKind`、`type SuggestionStatus = "open"|"building"|"done"|"failed"|"dismissed"|"muted"`
- `SUGGEST_WEEK_DAYS = 7`、`SUGGEST_MIN_WEEK = 2`、`SUGGEST_MIN_USERS = 2`、`SUGGEST_MAX_OPEN = 3`、`SUGGEST_COST_DEFAULT: Record<SuggestionKind, number>`
- `type SuggestionHitFacts = { userId: string; at: number }`；`suggestionFacts(hits, now, since): { week: number; users: number; total: number }`；`isEligible(s: { status; wishedBy; until }, facts, now): boolean`；`suggestionScore(facts): number`
- `type SuggestionLineView = { id; kind; state: "proposed"|"building"|"done"|"failed"; title: DecisionText; owners: string[]; by?: string; at?: number; week?: number; wishedBy?: string; fillSessionId?: string; canFill: boolean; itemId: string }`（`runs[].suggestions`）
- `suggestionTitle(kind, detail): DecisionText`（标题文案）

- [ ] Step 1: 测试 `suggestionFacts` 只数 `since` 之后、7 天内的次数与 30 天内的去重人数；`isEligible`：week 2 或 users 2 或 wishedBy 为真；dismissed 且 until > now、muted、building、done 一律 false；`suggestionScore` 夹在 40–60。
- [ ] Step 2: 跑 `node --import tsx --test tests/suggestions-shared.test.ts`，预期失败（模块不存在）。
- [ ] Step 3: 写迁移（照 1758000079000 的写法，唯一索引 `(workspaceId, kind, key)`、`(suggestionId, runId)`）、实体、共用定义与字典模块注册。
- [ ] Step 4: 测试通过。
- [ ] Step 5: 提交。

### Task 2: 记与门槛（`server/suggestions/service.ts`）

**Files:** Create `server/suggestions/service.ts`; Test `tests/suggestions-record.test.ts`

**Interfaces — Produces:**
- `recordSuggestion(where: { workspaceId; userId; sessionId; runId }, e: { kind; term; need?; platform?; integrationId?; integrationName?; actionTitle?; wished?: boolean; via?: { kind: "learn"; title: string } }, now?): Promise<{ id: string } | null>` — 规范化键（connection/action 用平台 key + 操作；其余 `normalizeText(term)`），done / muted 不记次数，dismissed 过了冷却从头算（`since = now`，status open）。
- `proposeSuggestion(ctx: Context, e: Omit<…, "wished"> & { via: { kind: "learn"; title: string; sessionId?: string } }): Promise<{ id; status; eligible } | null>`（给 l 流；算明说想要）
- `openSuggestions(workspaceId, now): Promise<OpenSuggestion[]>`（过门槛的前 3 条，带 facts）
- `suggestionLinesFor(ctx, sessionId, runIds): Promise<Map<runId, SuggestionLineView[]>>`
- `standardPlatformOf(term: string): StandardPlatform | null`（按 `PLATFORM_NAMES` 认）

- [ ] Step 1: 测试：同一运行记两次只 1 次；同一人一周 1 次不过门槛，第 2 次过；两个人各 1 次过；wished 一次过；超过 3 条只列分高的 3 条；dismissed 30 天内只累计、不列，31 天后从头算；connection 认不出标准平台返回 null。
- [ ] Step 2: 跑测试确认失败。
- [ ] Step 3: 实现。
- [ ] Step 4: 通过。
- [ ] Step 5: 提交。

### Task 3: 缺口从哪来（模型可见改动）

**Files:** Modify `server/ontology/tools.ts`（`reportGapParams`、描述、`REPORT_SUGGEST_NOTE`、执行分流）, `server/engine/connect-first.ts`（`offerMissing` 末尾记 connection）, `server/ontology/tools.ts` 或 `server/ontology/action-integration.ts` 调用处（缺写动作被拦下记 action）; Test `tests/suggestions-record.test.ts`（加端到端）

- `kind` 增 `connection|action|dashboard|report|skill`；`wish?: boolean`；新种类不进 `onto_gaps`，调 `recordSuggestion`；跳过规则沿用 `shouldSkip`（导出 `skipGapRecording(tc)`）。
- 结果：`{ recorded: true, note: REPORT_SUGGEST_NOTE }`。

- [ ] Step 1: 端到端测试（脚本化模型）：调 `report_ontology_gap {kind:"report", term:"各渠道周对比", wish:true}` → `suggestions` 一行、`onto_gaps` 没有；成员问「Google Ads 上周花了多少」（没接）→ connection 一条命中；搭建模式 / 调试会话里不记。
- [ ] Step 2–4: 红 → 实现 → 绿。
- [ ] Step 5: 提交。

### Task 4: 决策台来源

**Files:** Create `server/decisions/sources/suggestion.ts`; Modify `server/decisions/sources/index.ts`; Test `tests/suggestions-decisions.test.ts`

- `list`：只给所有者；按设计 §4 填字段；看板名额 / 条件不够时去掉 `fill`、主按钮 `as_report`；`link` 只在最近一次命中是所有者自己的会话时给。
- `decide`：`not_now` → dismissed + until = now + 30 天；`mute` → muted；`fill` / `as_report` → 调 Task 5 的 `startFill`。`revert`：清冷却 / 恢复 / `stopOrUndoFill`。
- 积分估计 `estimateCredits(workspaceId, kind): Promise<number>`（放 `server/suggestions/cost.ts`）。

- [ ] Step 1: 测试：成员 list 为空；所有者看到标题、理由、花多少；先不之后不在清单、30 天后回来、撤回马上回来；不再提撤回恢复；名额满时没有「补上」、推荐指向 as_report；三语译文齐（i18n 测试兜底）。
- [ ] Step 2–4: 红 → 实现 → 绿。
- [ ] Step 5: 提交。

### Task 5: 开工、免确认、核对、撤回（`server/suggestions/fill.ts`）

**Files:** Create `server/suggestions/fill.ts`; Modify `server/engine/approval.ts`（填补会话免确认）、`server/engine/connect-first.ts`（填补会话里确定地接）; Test `tests/suggestions-fill.test.ts`

**Interfaces — Produces:**
- `startFill(ctx, s: SuggestionRow, mode: "fill"|"as_report", receiptId): Promise<DecisionOutcome>`
- `stopOrUndoFill(ctx, data: { suggestionId }): Promise<{ done: DecisionText }>`
- `reconcileSuggestions(workspaceId, now?): Promise<void>`（正在补的 + 连接 / 动作类 open 的）；`onRunFinished` 注册
- `fillToolAllowed(workspaceId, sessionId, tool): Promise<boolean>`（action → save_integration；dashboard → publish_app；skill → create_skill）
- `fillPlatformOf(workspaceId, sessionId): Promise<StandardPlatform | null>`（给先接后答）

- [ ] Step 1: 测试：connection 补上 → 新会话、首轮先接后答确定地 start_build + save_integration（不问模型）、回执 link 是这个会话；假平台填好凭据发布后跑一轮 → 建议 done、回执 result done、原会话的行是 done；report 补上 → 自动化建好、先跑一次、跑完 done；撤回 report → 自动化删掉；正在补时撤回 → 取消运行、退出搭建、回到清单；`fillToolAllowed` 只认那一张；所有者自己连上平台后 open 的连接建议记成 done。
- [ ] Step 2–4: 红 → 实现 → 绿。
- [ ] Step 5: 提交。

### Task 6: 对话里那一行

**Files:** Modify `server/engine/session-read.ts`（`runs[].suggestions`）、`src/features/conversation/Transcript.tsx`、`useConversation.ts`（透传）; Create `src/features/conversation/SuggestionLine.tsx`; Test `tests/suggestions-line.test.ts`

- 只挂在会话里该建议最近的一轮；状态与文案按设计 §5；「现在补上」POST `/decisions/decide`；「重新回答」`onAsk(原问题)`；读屏用 `role="status"` 不打断。

- [ ] Step 1: 测试：会话详情带 `suggestions`（成员看到 owners 名字、week；所有者看到 canFill）；`SuggestionLineView` 静态渲染各状态文案；done 有「重新回答」、不能发消息时没有。
- [ ] Step 2–4: 红 → 实现 → 绿。
- [ ] Step 5: 提交。

### Task 7: 个性化里恢复「不再提」

**Files:** Modify `server/api.ts`（`GET /suggestions/muted`、`POST /suggestions/:id/unmute`，只给所有者）、`src/features/settings/PersonalizationPage.tsx`; Test `tests/suggestions-muted.test.ts`

- [ ] Step 1: 测试：所有者列出、恢复后回到 open；成员 403。
- [ ] Step 2–4: 红 → 实现 → 绿。
- [ ] Step 5: 提交。

### Task 8: 文档、对照、走查、复核、验收

- README、`docs/ARCHITECTURE.md`、`docs/API.md`、帮助站三语相关页；`node scripts/build-mcp-app.mjs` 重新生成 confirm-app（如受影响）。
- 真实模型小对照（基线 main / 修后各 2 次），`tests/kumi-ontology-scope.test.ts` 预算。
- 走查：临时库、换端口，1440 / 390、中英日、键盘、减少动态效果；截图 `~/Downloads/kumi-research/roadmap-shots/g/`。
- 两位 opus 复核（代码、设计 ≥ 80）；修 Critical / Important 并补先红后绿的测试。
- `npm run check`、`npm test`、pg 相关测试（库 `kumi_g`）、帮助站 build。
- 验收页 `~/Downloads/kumi-research/roadmap-acceptance/g.html`。
