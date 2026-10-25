# S 按需同步与存储 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 算不了（需要同步）或实时取不全的指标，经对话里的确认卡把来源类型按需同步进 Kumi（回填 + 增量），同步后可算，回填完自动接着回答原问题。

**Architecture:** 同步 = 按日期块调 `fetchLive`（引擎模式、确认人的连接）→ 写进 `onto_objects`（`origin: "sync"`）；状态在 `onto_sync_states`，每次在 `onto_sync_runs`；调度器任务 `onto_sync`（每个类型一个）。指标计算在 `fetchRows` 处按「同步覆盖」改读存储；可算性判定改为「需要同步」并在运行时按同步状态放行。对话入口是按需激活的 `sync_data` 工具（确认卡 `ontology_sync`）。

**Tech Stack:** TypeScript、node:test（`node --import tsx --test`）、TypeORM（sqlite / pg）、React + Tailwind、Playwright 走查。

**Spec:** `docs/superpowers/specs/2026-10-25-s-design.md`

## Global Constraints

- 回填默认 13 个月，最多 25 个月；从近往远回填。
- 事件类：每小时重取最近 3 天；每天重取最近 35 天。实体类：每天整体重取。
- 期间超过 31 天且已同步覆盖 → 能实时算的指标也读同步数据。
- 个人信息属性（pii 不是 none）不存，存 null；唯一槽不写（null）。
- 一条同步记录 = 一个本体对象，受 `ontologyMaxObjects` 限制；到上限暂停。
- 只有所有者、编辑者能确认同步；同步用确认人的连接。
- `sync_data` 不进首轮工具（`tests/kumi-ontology-scope.test.ts`：系统提示 ≤ 8,100 tokens、首轮工具 ≤ 40）。
- 文案中英日；不露供应商名；不用「一键」；工具等人确认最多等 45 秒首段。
- 提交：`git commit -m "..." -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- 回填中途按日分组的结果：未覆盖的日子不能被当成 0 说「下降」——结果要带 `sync` 说明与 answerNote（Task 4 测 `partial coverage note`）。
- 同一个类型重复确认 / 两个对话同时确认：不重复建任务、不重复回填（Task 3 测 `startSync is idempotent`）。
- 同步账号失去连接：状态变「出错」且带「去连接」的下一步，不无限重试（Task 3 测 `auth error pauses with connect next`）。
- 容量到上限：已写的保留，状态 `paused` 原因 `quota`（Task 3 测 `quota stops the slice`）。
- 归因时同名广告活动：不归、写明（Task 5 测 `ambiguous campaign name not attributed`）。

---

### Task 1: 可算性判定改为「需要同步」

**Files:**
- Modify: `server/ontology/publish.ts`（`STORAGE_REASON` 文案、`metricAvailability` 跨类型分支）
- Create: `shared/ontology/sync-needs.ts`（纯函数，前后端共用）
- Modify: `server/ontology/metrics.ts`（`UNAVAILABLE` 文案）、`shared/i18n/locales/{en,ja}/ontology.ts`
- Test: `tests/ontology-sync-needs.test.ts`

**Interfaces:**
- Produces: `STORAGE_REASON = msg("要先把数据同步到 Kumi 才能算")`；`syncNeedTypes(def, scope, metricName): string[]`（类型全名；不需要同步时 []）

- [ ] Step 1: 测试——带 attribution 的 ratio、跨类型 derived（order × ad_spend_daily）→ `availability.reason === STORAGE_REASON`、`syncNeedTypes` = `["order","ad_spend_daily"]`（按出现顺序去重）；全 native 跨类型仍是 `CROSS_TYPE_REASON`；单类型实时指标 `live: true`、`[]`。
- [ ] Step 2: 跑，失败。
- [ ] Step 3: 实现。derived：引用的指标落在 >1 个类型、且其中有 `origin: "source"` → `STORAGE_REASON`；不链接的比率同理。
- [ ] Step 4: 跑通；`node --import tsx --test tests/ontology-*.test.ts` 里受影响的旧断言按新文案改。
- [ ] Step 5: 提交。

### Task 2: 同步写入与覆盖（存储层）

**Files:**
- Create: `server/ontology/sync-store.ts`
- Test: `tests/ontology-sync-store.test.ts`

**Interfaces:**
- Produces:
  - `upsertSynced(ws: string, ontologyId: string, t: ObjectTypeDef, rows: Record<string, unknown>[], o: { at: number; source?: string }): Promise<{ written: number; unchanged: number; skipped: number; quota?: true }>`
  - `syncedTarget(ws, t)`（`objectTarget` 的同一个查询目标）与 `readSynced(ws, t, o: { range?: DateRange; tz: string; where?: Record<string, unknown>; max?: number }): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>`——时间范围按 `d1` 槽位下推（两边各放宽一天再按时区精确过滤）
  - `countSynced(ws, type): Promise<number>`、`deleteSynced(ws, type): Promise<number>`

- [ ] Step 1: 测试——写 3 条订单（含 email）→ value 里没有 email、`origin = "sync"`、`_oid` 等于 `objectId(ws, "order", key)`；同值再写 → unchanged；改金额 → written 且 version+1；range 读只返回范围内（按 Asia/Tokyo 时区边界）；配额 4 条时写 6 条 → written 4、`quota: true`。
- [ ] Step 2–4: 失败 → 实现 → 通过。
- [ ] Step 5: 提交。

### Task 3: 同步任务（状态、回填、增量、错误）

**Files:**
- Create: `server/ontology/sync.ts`、`shared/ontology/sync.ts`（视图类型、`planSlice`、`etaSeconds` 纯函数）
- Modify: `server/ontology/jobs.ts`（导入 `./sync.ts` 登记任务 `onto_sync`）、`server/assets/notifications.ts`（kind `ontology_sync`）
- Test: `tests/ontology-sync.test.ts`、`tests/ontology-sync-plan.test.ts`

**Interfaces:**
- Produces（shared）：`SyncStatus = "backfilling" | "ready" | "paused" | "error"`；`SyncView = { type; title; platforms: string[]; status; coveredFrom: string | null; coveredTo: string | null; windowFrom: string; rows: number; asOf: number | null; nextAt: number | null; etaSeconds: number | null; progress: { done: number; total: number }; error?: { code: string; message: string; params?: Params; next?: StepNext | { kind: "takeover" } }; pausedReason?: "user" | "quota" | "error"; syncUser?: { id: string; name: string } }`；`planSlice(cursor, today, kind): { phase: "backfill" | "recent" | "full"; range: DateRange | null } | null`
- Produces（server）：`syncable(t)`、`startSync(ctx, { types, since?, question? }): Promise<SyncView[]>`、`runSyncSlice(ws, type, now, signal?): Promise<{ nextRunAt: number | null }>`、`syncCoverage(ws, type): Promise<{ status; coveredFrom; coveredTo; asOf } | null>`、`listSyncs(ctx)`、`pauseSync / resumeSync / refreshSync / stopSync / takeoverSync(ctx, type)`、`SYNC_JOB = "onto_sync"`

- [ ] Step 1: 纯函数测试——`planSlice`：初始（coveredFrom null）→ backfill `[today-6, today]`；coveredFrom 到 windowFrom → 进入 ready；ready 时 recentAt 超过 1 小时 → recent `[today-2, today]`；fullAt 超过 24 小时 → full（事件 `[today-34, today]`，实体按整个窗口重走回填）；`etaSeconds` 按已回填天数 / 用时推算。
- [ ] Step 2: 服务测试（假平台 `tests/helpers`）——`startSync` 建状态行与任务、幂等；`runSyncSlice` 连跑到 ready、写对象、`onto_sync_runs` 有记录；没连接 → `status: "error"`、`error.next.kind === "connect"`、返回 `nextRunAt: null`；配额满 → `paused` + `pausedReason: "quota"`；`stopSync` 删数据与任务；回填完成时带 question 的调 `continueSession`（可注入）。
- [ ] Step 3–4: 失败 → 实现 → 通过。
- [ ] Step 5: 提交。

### Task 4: 指标读同步数据

**Files:**
- Modify: `server/ontology/metrics.ts`（`assertAvailable`、`BaseArgs.stored`、`fetchRows`、结果 `sync` 字段与提醒）、`shared/ontology/labels.ts`（`synced` 出处「已同步」）、`server/ontology/tools.ts`（`explainText` 的 `metric_unavailable` 需要同步分支、`metricAnswerNotes` 回填中说明）
- Test: `tests/ontology-sync-metrics.test.ts`

**Interfaces:**
- Consumes: `syncCoverage`、`readSynced`、`syncNeedTypes`
- Produces: `MetricResult.sync?: { status; coveredFrom; through; etaSeconds; types: string[] }`；`metric_unavailable` 的 `details.sync = { types: { name; title; status: SyncStatus | "none" }[] }`；`LONG_PERIOD_DAYS = 31`

- [ ] Step 1: 测试——需要同步、没同步 → 400 `metric_unavailable` 带 `details.sync`；同步好 → 算出 MER（扣退款）= (净销售额−退款)/花费、`mode: "stored"`、出处含「已同步」；回填中（coveredFrom 晚于期间起点）→ `sync.status === "backfilling"`、warnings 含「只含 {from} 以后」、answerNotes 有 partial 说明；能实时算的花费在 90 天期间且已同步 → 读存储（假平台 0 次调用）；7 天期间 → 实时。
- [ ] Step 2–4: 失败 → 实现 → 通过。
- [ ] Step 5: 提交。

### Task 5: 归因（last_visit_utm）与新指标

**Files:**
- Modify: `server/ontology/metrics.ts`（`computeAttributed`）、`server/ontology/templates/index.ts`（`withStoreMetrics`，default-core 与模板都用）、`server/ontology/default-core.ts`、`server/ontology/packs/shopify.ts`（度量 `refunds`、指标「退款金额」）
- Test: `tests/ontology-sync-attribution.test.ts`

**Interfaces:**
- Produces: 指标 `refunds`（退款金额，实时）、`net_sales`（没有时补）、`net_sales_after_refunds`（净销售额（扣退款），派生）、`mer`（MER（扣退款），派生跨类型，需要同步）、`roas`（ROAS（自有口径），没有时补，attribution）

- [ ] Step 1: 测试——订单 utm_campaign「Spring_Sale 」对上花费里 campaign_name「spring_sale」→ 归到那个活动；按 campaign 拆每行 = 归因净销售额 ÷ 该活动花费；没对上的订单数与金额写进 warnings；两个平台同名活动 → 不归、写明。
- [ ] Step 2–4: 失败 → 实现 → 通过。
- [ ] Step 5: 提交。

### Task 6: 对话入口 `sync_data`

**Files:**
- Create: `server/ontology/sync-tools.ts`
- Modify: `server/engine/tools.ts`（编译）、`server/engine/deferred-tools.ts`（family `"sync"`）、`server/ontology/tools.ts`（需要同步 / 长周期截断时激活）、`shared/tool-names.ts`、`src/features/conversation/labels.ts`、`shared/live-progress.ts` 与 `src/features/conversation/toolProgress.ts`（`sync` 进度）、`shared/cards/types.ts`（组件 `ontology_sync`）
- Test: `tests/ontology-sync-tools.test.ts`

**Interfaces:**
- Produces: 工具 `sync_data { metric?: string; types?: string[]; since?: string; question?: string }`；预览数据 `SyncCardData = { metric?: string; items: { type; title; platforms; already: boolean }[]; from: string; months: number; estimate: { rows: number | null; used: number; limit: number | null; percent: number | null; over: boolean; minutes: number | null }; platforms: string[]; cadence: ("event" | "entity")[] }`

- [ ] Step 1: 测试——成员调用 → CallRefused（文字说请所有者 / 编辑者）；编辑者 → 预览有估算与容量；全部已同步 → CallRefused「已经同步」；执行后状态行存在、结果带 `status` 与 `next` 说明；首轮工具名单不含 `sync_data`，需要同步失败后激活。
- [ ] Step 2–4: 失败 → 实现 → 通过；`tests/kumi-ontology-scope.test.ts` 仍过（8,052 tokens、40 个）。
- [ ] Step 5: 提交。

### Task 7: 管理接口与界面

**Files:**
- Modify: `server/ontology/routes.ts`（`GET /api/ontology/sync`、`POST /api/ontology/sync/:type/{pause,resume,refresh,stop,takeover}`）
- Create: `src/features/ontology/SyncDrawer.tsx`（`SyncRow` + 抽屉）、`src/features/ontology/syncModel.ts`、`src/features/cards/bodies/SyncCard.tsx`
- Modify: `src/features/ontology/OntologyDetailPage.tsx`（管理区加行、`?sync=1` 打开）、`src/features/cards/PreviewPanel.tsx`、`src/app/notifications.ts`、i18n en / ja
- Test: `tests/ontology-sync-ui-model.test.ts`（syncModel 的状态文字、进度、按钮）

- [ ] Step 1: 模型测试——每种状态的行状态文字、按钮集合（成员只读没有按钮）、ETA 文字。
- [ ] Step 2–4: 失败 → 实现 → 通过；`npm run check`。
- [ ] Step 5: 提交。

### Task 8: 走查、复核、文档、验证

- [ ] 走查脚本 `scripts/sync-walkthrough.mjs`（临时库、其他端口、假平台）：1440 / 390、中英日、键盘、减少动态效果；截图到 `~/Downloads/kumi-research/roadmap-shots/s/`。
- [ ] 两份 opus 复核，修 Critical / Important（每个修复先写失败测试）。
- [ ] 文档：README、docs/ARCHITECTURE.md、帮助站三语相关页；验收页 `~/Downloads/kumi-research/roadmap-acceptance/s.html`。
- [ ] `npm run check`、相关测试、`npm test`、相关测试在 pg（库 `kumi_s`）、帮助站 build。
