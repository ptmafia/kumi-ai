# 孵化你的 Kumi 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新工作空间的所有者在上手对话里亲手把自己的 Kumi 从 0 做到 1：空白的 0 → 选角色 → 看着界面长出来 → 起名并「就用这个，接上 X」→ 连接、本体、规则逐格在真实侧栏与首页里亮起 → 诞生记录。

**Architecture:** 不新增表、不新增可配置项、不新增接口。孵化是对话式上手状态机里 role 与 connect 之间的一步 `hatch`（成员线多一步 `tune`）；孵化出的界面就是现有的界面配置资产（团队默认 v1，版本说明来源 `hatch`）。格子状态由 `shared/hatch.ts` 的纯函数从已有数据现算，服务端 `server/onboarding/hatch.ts` 收集事实，经 bootstrap 的 `hatch` 字段给侧栏与首页；诞生记录是上手会话里的一条 `kumi.onboarding` 说明（step = `birth`）。

**Tech Stack:** TypeScript、React 19、Tailwind v4 + tw-animate-css、TypeORM（sqlite / pg）、node:test、Playwright（playwright-core）。

**Spec:** `docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md`（静态稿 `~/Downloads/kumi-research/2026-10-25-孵化你的Kumi-方案.html` 方案 C 各帧）

## Global Constraints

- 注册到第一个真实答案 < 5 分钟（测试环境假平台）。
- 空壳不能当成果：每格要么真实资产，要么写明「接上 X 后亮起」并能直接去接。
- 不做撒花式庆祝；动效克制（组装总时长 ≤ 1.5 秒），`prefers-reduced-motion` 时直接出现。
- 界面资产不新增可配置项；模板过现有 `parseUiConfig` 校验；`today.sections` 必含 `pending`、`connection`。
- 孵化状态不新增表：格子状态现算；孵化开始 / 完成等时间记在现有上手状态 JSON（`onboarding.state`）。
- 文案中英日三语齐全（`tests/i18n.test.ts` 守着）；不写供应商名；不用「一键」等套话；日文守 docs/copy-style.md 日文节。
- 不靠自然语言规则判断意图：所有分支按结构化的 act 选择走。
- 产品保证的部件（新会话、等你处理、会话列表、工作空间、账号；「今天」的等你处理 / 连接需要重新授权）在任何状态下都显示。
- 不读 .env、不碰 3008、不安装新依赖；提交一律 `git commit -m "…" -- <精确路径>`。
- 设计稿里没有的不做（不做孵化回放、不做模型生成界面、不做新动画库）。

## Review Focus

1. 所有者在「hatch」这一步前就有团队默认（工作空间之前被改过界面）→ 不孵化、不出空白画布：Task 3 测试「已有团队默认的所有者不孵化」。
2. 「直接开始」（role 跳过）→ 不孵化、侧栏不出进度、首页不出空白画布：Task 3 测试。
3. 改名为空白或与原名相同 → 不改名；非所有者不能经 act 改名：Task 3 测试（403 / 名字不变）。
4. 示例数据 → 格子标「示例」，接上真实数据后自动变成真实：Task 1 纯函数测试 + Task 4 端到端测试。
5. 重复点确认（两个标签页）→ 只写一版界面资产、只改一次状态：Task 3 测试「重复 accept 原样返回」。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `shared/hatch.ts`（新） | 纯函数与类型：角色模板、首选平台、格子状态、阶段、成员补丁目标、诞生记录的「还能长出来的」、「刚长出来」差分 |
| `shared/onboarding.ts` | 步骤 `hatch` / `tune`、`na`（没出现的步骤）、`hatch` 状态、note 的 `hatch` / `tune` / `birth` 字段、新 act |
| `shared/ui-config.ts` | `UiNoteAction` 加 `hatch`、`UiChangeNote.role` |
| `server/onboarding/hatch.ts`（新） | 收集事实（团队默认、连接、本体、规则）、`hatchView`、`renameWorkspace`、`birthRecord` |
| `server/onboarding/service.ts` | buildNote 的 hatch / tune / invite 前的诞生记录；act hatch / tune；推进时记时间 |
| `server/onboarding/copy.ts` | 新话术 |
| `server/onboarding/routes.ts` | act schema |
| `server/ui-config/service.ts` | `teamUiInfo` 导出；`saveUi` 的 action 带 hatch |
| `server/api.ts` | bootstrap 带 `hatch` |
| `shared/types.ts` | `Bootstrap.hatch` |
| `src/features/onboarding/HatchCard.tsx`（新） | 确认卡：名字、组装中的迷你预览、每格说明、按钮 |
| `src/features/onboarding/BirthCard.tsx`（新） | 诞生记录卡 |
| `src/features/onboarding/OnboardingNote.tsx` | 挂上 HatchCard / BirthCard / 成员对比卡 |
| `src/features/onboarding/OnboardingContext.tsx` | act 结果的 `draft`；孵化确认后界面当场换、高亮 |
| `src/features/onboarding/model.ts` | stepNumber 跳过 `na` |
| `src/features/hatch/model.ts`（新） | 前端纯逻辑：进度文字、每格一句话、时长格式、「刚长出来」会话存储 |
| `src/features/hatch/HatchProgress.tsx`（新） | 侧栏顶部名字 + 进度行 |
| `src/features/hatch/HatchBoard.tsx`（新） | 首页空白画布 / 孵化中的格子 |
| `src/app/Sidebar.tsx`、`src/features/home/HomePage.tsx` | 挂上进度行、画布 / 格子 |
| `src/styles/base.css` | `hatch-grow` 组装动效（减少动效时无） |
| `shared/i18n/locales/{en,ja}/onboarding.ts`、`uiConfig.ts` | 译文 |
| `scripts/onboarding-walkthrough.mjs` | 走查改成孵化流程，截图到 WALK_OUT |
| `help/scripts/screenshots.mjs` | 上手截图加孵化那一步 |
| README、docs/ARCHITECTURE.md、help/src/content/docs/{zh,en,ja}/start/first-answer.md | 文档 |

---

### Task 1: 纯函数 `shared/hatch.ts` + 界面版本说明来源「孵化」

**Files:**
- Create: `shared/hatch.ts`
- Modify: `shared/ui-config.ts`（UiNoteAction、UiChangeNote）、`src/features/ui-config/model.ts`（noteText）、`shared/i18n/locales/{en,ja}/uiConfig.ts`
- Test: `tests/hatch-model.test.ts`

**Interfaces:**
- Produces:
  - `ROLE_TEMPLATES: Record<WorkRole, UiConfig>`、`ROLE_PLATFORM: Record<WorkRole, "meta"|"shopify"|"ptengine">`
  - `HATCH_CELLS = ["ui","connection","ontology","rule"]`，`type HatchCell`，`type HatchCellState = "lit"|"sample"|"waiting"`
  - `type HatchFacts = { ui: boolean; connected: boolean; ontology: boolean; rule: boolean; sample: boolean }`
  - `hatchCells(f: HatchFacts): Record<HatchCell, HatchCellState>`、`litCount(cells): number`（lit + sample）、`allReal(cells): boolean`
  - `SECTION_CELL: Partial<Record<TodayKind, HatchCell>>` = `{ connection: "connection", anomaly: "ontology", rule: "rule" }`
  - `hatchPhase(o: { confirmed: boolean; cells; hatchedAt: number|null; finishedAt: number|null; now: number }): "empty"|"hatching"|"hatched"|null`
  - `memberTune(team: UiConfig, role: WorkRole): UiConfig | null`
  - `freshDiff(prev: Record<HatchCell,HatchCellState>|null, cur): HatchCell[]`
  - `type HatchView`、`type BirthRecord`、`type BirthItem`、`type BirthNext`、`type HatchProgress`
  - `HATCH_VISIBLE_MS = 7 * 86_400_000`

- [ ] **Step 1: 写失败的测试** `tests/hatch-model.test.ts`：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { ROLE_TEMPLATES, ROLE_PLATFORM, hatchCells, litCount, allReal, hatchPhase, memberTune, freshDiff, HATCH_VISIBLE_MS } from "../shared/hatch.ts";
import { parseUiConfig, productDefaultUiConfig, noteOf } from "../shared/ui-config.ts";
import { WORK_ROLES } from "../shared/onboarding.ts";

test("四份角色模板都过界面配置校验；「今天」只放上手里点得亮的板块，必含等你处理与连接", () => {
  for (const r of WORK_ROLES) {
    const c = parseUiConfig(ROLE_TEMPLATES[r]);
    assert.deepEqual([...c.today.sections].sort(), ["anomaly", "connection", "pending", "rule"]);
    assert.ok(c.sidebar.promoted.length >= 1 && c.sidebar.promoted.length <= 3);
  }
  assert.equal(ROLE_PLATFORM.ads, "meta");
  assert.equal(ROLE_PLATFORM.ecommerce, "shopify");
  assert.equal(ROLE_PLATFORM.content, "ptengine");
});

test("格子状态：真实优先；示例只点亮连接与本体；规则从不示例", () => {
  const none = { ui: false, connected: false, ontology: false, rule: false, sample: false };
  assert.deepEqual(hatchCells(none), { ui: "waiting", connection: "waiting", ontology: "waiting", rule: "waiting" });
  const s = hatchCells({ ...none, ui: true, sample: true });
  assert.deepEqual(s, { ui: "lit", connection: "sample", ontology: "sample", rule: "waiting" });
  assert.equal(litCount(s), 3);
  assert.equal(allReal(s), false);
  const real = hatchCells({ ui: true, connected: true, ontology: true, rule: true, sample: true });
  assert.deepEqual(real, { ui: "lit", connection: "lit", ontology: "lit", rule: "lit" });
  assert.equal(allReal(real), true);
});

test("阶段：没确认是空白的 0；确认后孵化中；全亮已孵化；已孵化 7 天后、走完上手 7 天还没全亮都不再显示", () => {
  const w = hatchCells({ ui: false, connected: false, ontology: false, rule: false, sample: false });
  const lit = hatchCells({ ui: true, connected: true, ontology: true, rule: true, sample: false });
  const now = 10 * HATCH_VISIBLE_MS;
  assert.equal(hatchPhase({ confirmed: false, cells: w, hatchedAt: null, finishedAt: null, now }), "empty");
  assert.equal(hatchPhase({ confirmed: true, cells: w, hatchedAt: null, finishedAt: null, now }), "hatching");
  assert.equal(hatchPhase({ confirmed: true, cells: lit, hatchedAt: now - 1000, finishedAt: null, now }), "hatched");
  assert.equal(hatchPhase({ confirmed: true, cells: lit, hatchedAt: now - HATCH_VISIBLE_MS - 1, finishedAt: null, now }), null);
  assert.equal(hatchPhase({ confirmed: true, cells: w, hatchedAt: null, finishedAt: now - HATCH_VISIBLE_MS - 1, now }), null);
});

test("成员微调：只把角色模板里团队默认没有的侧栏入口加在后面；一样时不出卡", () => {
  const team = parseUiConfig(ROLE_TEMPLATES.ads);
  const t = memberTune(team, "ecommerce")!;
  assert.deepEqual(t.sidebar.promoted.slice(0, team.sidebar.promoted.length), team.sidebar.promoted);
  assert.ok(t.sidebar.promoted.some((x) => x.kind === "nav" && x.key === "ontology"));
  assert.deepEqual(t.today, team.today);
  assert.equal(memberTune(team, "ads"), null);
  assert.equal(memberTune(productDefaultUiConfig(), "ads") !== null, true);
});

test("刚长出来：从等待变成亮（或示例）的格子；第一次看到时不算", () => {
  const a = hatchCells({ ui: true, connected: false, ontology: false, rule: false, sample: false });
  const b = hatchCells({ ui: true, connected: true, ontology: true, rule: false, sample: false });
  assert.deepEqual(freshDiff(null, b), []);
  assert.deepEqual(freshDiff(a, b), ["connection", "ontology"]);
  assert.deepEqual(freshDiff(b, b), []);
});

test("界面版本说明：来源「孵化」带角色", () => {
  const n = noteOf(productDefaultUiConfig(), ROLE_TEMPLATES.ads, "hatch", { role: "ads" });
  assert.equal(n.action, "hatch");
  assert.equal(n.role, "ads");
});
```

另在 `tests/ui-config-rules.test.ts` 末尾加：

```ts
test("版本说明：孵化写成「按「广告投放」孵化」", async () => {
  const { noteText } = await import("../src/features/ui-config/model.ts");
  assert.match(noteText({ action: "hatch", changes: [], role: "ads" }), /按「广告投放」孵化/);
});
```

- [ ] **Step 2: 跑测试确认失败**：`node --import tsx --test tests/hatch-model.test.ts` → 失败（找不到模块）。

- [ ] **Step 3: 实现 `shared/hatch.ts`**

```ts
import type { UiConfig, UiNavKey } from "./ui-config.ts";
import { UI_PROMOTED_MAX, sidebarId } from "./ui-config.ts";
import type { TodayKind } from "./today.ts";
import type { WorkRole } from "./onboarding.ts";

const nav = (...keys: UiNavKey[]) => keys.map((key) => ({ kind: "nav" as const, key }));
const TODAY: TodayKind[] = ["pending", "anomaly", "rule", "connection"];
export const ROLE_TEMPLATES: Record<WorkRole, UiConfig> = {
  ads: { sidebar: { promoted: nav("automations", "connections") }, today: { sections: [...TODAY] } },
  ecommerce: { sidebar: { promoted: nav("ontology", "automations") }, today: { sections: [...TODAY] } },
  content: { sidebar: { promoted: nav("assets", "automations") }, today: { sections: [...TODAY] } },
  lead: { sidebar: { promoted: nav("ontology", "assets", "automations") }, today: { sections: [...TODAY] } },
};
export const ROLE_PLATFORM = { ads: "meta", ecommerce: "shopify", content: "ptengine", lead: "meta" } as const satisfies Record<WorkRole, "meta" | "shopify" | "ptengine">;
export const HATCH_CELLS = ["ui", "connection", "ontology", "rule"] as const;
export type HatchCell = (typeof HATCH_CELLS)[number];
export type HatchCellState = "lit" | "sample" | "waiting";
export type HatchFacts = { ui: boolean; connected: boolean; ontology: boolean; rule: boolean; sample: boolean };
export function hatchCells(f: HatchFacts): Record<HatchCell, HatchCellState> {
  const soft = (real: boolean): HatchCellState => (real ? "lit" : f.sample ? "sample" : "waiting");
  return { ui: f.ui ? "lit" : "waiting", connection: soft(f.connected), ontology: soft(f.ontology), rule: f.rule ? "lit" : "waiting" };
}
export const litCount = (c: Record<HatchCell, HatchCellState>) => HATCH_CELLS.filter((k) => c[k] !== "waiting").length;
export const allReal = (c: Record<HatchCell, HatchCellState>) => HATCH_CELLS.every((k) => c[k] === "lit");
export const SECTION_CELL: Partial<Record<TodayKind, HatchCell>> = { connection: "connection", anomaly: "ontology", rule: "rule" };
export const HATCH_VISIBLE_MS = 7 * 86_400_000;
export function hatchPhase(o: { confirmed: boolean; cells: Record<HatchCell, HatchCellState>; hatchedAt: number | null; finishedAt: number | null; now: number }) {
  if (!o.confirmed) return "empty" as const;
  if (allReal(o.cells)) return o.hatchedAt !== null && o.now - o.hatchedAt > HATCH_VISIBLE_MS ? null : ("hatched" as const);
  return o.finishedAt !== null && o.now - o.finishedAt > HATCH_VISIBLE_MS ? null : ("hatching" as const);
}
export function memberTune(team: UiConfig, role: WorkRole): UiConfig | null {
  const have = new Set(team.sidebar.promoted.map(sidebarId));
  const add = ROLE_TEMPLATES[role].sidebar.promoted.filter((x) => !have.has(sidebarId(x)));
  const promoted = [...team.sidebar.promoted, ...add].slice(0, UI_PROMOTED_MAX);
  return promoted.length === team.sidebar.promoted.length ? null : { ...team, sidebar: { promoted } };
}
export function freshDiff(prev: Record<HatchCell, HatchCellState> | null, cur: Record<HatchCell, HatchCellState>): HatchCell[] {
  return prev ? HATCH_CELLS.filter((k) => prev[k] === "waiting" && cur[k] !== "waiting") : [];
}
// 以及 HatchView / BirthRecord 类型（见 Task 3、Task 4 的 Interfaces）
```

`shared/ui-config.ts`：`UiNoteAction` 加 `"hatch"`；`UiChangeNote` 加 `role?: WorkRole`（`import type { WorkRole } from "./onboarding.ts"`）。`src/features/ui-config/model.ts` noteText：`note.action === "hatch" ? t("ui::按「{role}」孵化", { role: note.role ? t(WORK_ROLE_LABEL[note.role]) : "" })`。译文：en `"ui::按「{role}」孵化": "Hatched for {role}"`，ja `"「{role}」向けに孵化"`。

- [ ] **Step 4: 跑测试确认通过**：`node --import tsx --test tests/hatch-model.test.ts tests/ui-config-rules.test.ts tests/i18n.test.ts`
- [ ] **Step 5: 提交**：`git commit -m "feat(hatch): 角色模板、格子状态与阶段的纯函数；界面版本说明来源「孵化」" -- shared/hatch.ts shared/ui-config.ts src/features/ui-config/model.ts shared/i18n/locales/en/uiConfig.ts shared/i18n/locales/ja/uiConfig.ts tests/hatch-model.test.ts tests/ui-config-rules.test.ts`

---

### Task 2: 状态机插入 `hatch`（所有者）与 `tune`（成员）

**Files:**
- Modify: `shared/onboarding.ts`、`src/features/onboarding/model.ts`、`shared/i18n/locales/{en,ja}/onboarding.ts`
- Test: `tests/onboarding-machine.test.ts`、`tests/onboarding-ui.test.ts`

**Interfaces:**
- Produces:
  - `ONBOARDING_STEPS` 加 `"hatch"`、`"tune"`；`TRACK_STEPS.owner = ["role","hatch","connect","answer","today","invite"]`、`member = ["role","tune","rules","try","needs"]`、viewer 不变。
  - `OnboardingState.na?: OnboardingStep[]`（经过了但没出现的步骤：编号跳过）；`OnboardingState.hatch?: HatchState`
  - `type HatchState = { startedAt: number; confirmedAt?: number; connectedAt?: number; answeredAt?: number; ruleAt?: number; hatchedAt?: number; birthAt?: number; integrationId?: string }`
  - `OnboardingNoteDetails.step: OnboardingStep | "closing" | "birth"`；新字段 `hatch?: { role: WorkRole; name: string; platform: StandardPlatform; config: UiConfig }`、`tune?: { before: UiConfig; after: UiConfig; labels: Record<string,string> }`、`birth?: BirthRecord`
  - `OnboardingAct` 加 `{ step: "hatch"; choice: "accept"; name: string; then: "platform"|"choose"|"sample"|"later"|"edit" }`、`{ step: "tune"; choice: "accept" }`
  - `OnboardingActResult.draft?: string`（放进输入框并聚焦）
  - `stepNumber(state, step)` 跳过 `state.na`

- [ ] **Step 1: 改测试**（先红）：`onboarding-machine.test.ts` 第一条改为新 TRACK_STEPS；状态机那条按 owner 六步走（`role → hatch → connect …`，rev 6）；新加：

```ts
test("编号跳过没出现的步骤（已有团队默认的所有者没有孵化这一步）", async () => {
  const { stepNumber } = await import("../src/features/onboarding/model.ts");
  const s = { ...initialState("owner"), na: ["hatch"] as any };
  assert.equal(stepNumber(s, "connect"), "②");
  assert.equal(stepNumber(initialState("owner"), "connect"), "③");
  assert.equal(stepNumber(s, "birth" as any), null);
});
test("查看者那条线没有孵化与微调", () => {
  assert.ok(!TRACK_STEPS.viewer.includes("hatch") && !TRACK_STEPS.viewer.includes("tune"));
  assert.ok(!TRACK_STEPS.member.includes("hatch"));
});
```
`onboarding-ui.test.ts` 里依赖旧编号的断言（today 是 ④）改成 ⑤。

- [ ] **Step 2: 跑测试确认失败**：`node --import tsx --test tests/onboarding-machine.test.ts tests/onboarding-ui.test.ts`
- [ ] **Step 3: 实现**：上面 Interfaces 的类型；`STEP_TITLE.hatch = msg("长出你的 Kumi")`、`STEP_TITLE.tune = msg("你的界面")`；`SKIP_LABEL.hatch = msg("先不用")`、`SKIP_LABEL.tune = msg("不用了")`。`stepNumber`：

```ts
const list = TRACK_STEPS[state.track].filter((x) => !(state.na ?? []).includes(x));
const i = list.indexOf(step as OnboardingStep);
```
译文三语。
- [ ] **Step 4: 跑测试通过**（同上 + `tests/i18n.test.ts`）
- [ ] **Step 5: 提交**（`-- shared/onboarding.ts src/features/onboarding/model.ts shared/i18n/locales/en/onboarding.ts shared/i18n/locales/ja/onboarding.ts tests/onboarding-machine.test.ts tests/onboarding-ui.test.ts`）

---

### Task 3: 服务端孵化一步：长出界面、起名、确认即接数据；格子状态经 bootstrap 给界面

**Files:**
- Create: `server/onboarding/hatch.ts`
- Modify: `server/onboarding/service.ts`、`server/onboarding/copy.ts`、`server/onboarding/routes.ts`、`server/ui-config/service.ts`、`server/api.ts`（bootstrap）、`shared/types.ts`、译文
- Test: `tests/onboarding-flow.test.ts`（所有者线改走孵化）、新 `tests/hatch-flow.test.ts`

**Interfaces:**
- Consumes: Task 1、Task 2 的全部导出。
- Produces:
  - `teamUiInfo(ctx): Promise<{ assetId: string; version: number; config: UiConfig; action: UiNoteAction | null } | null>`（ui-config/service.ts）
  - `connectedPlatforms(ctx, locale): Promise<{ platforms: {platform; label}[]; state: string; ontologyId?: string }>`（从 service.ts 挪进 hatch.ts 并导出）
  - `hatchFacts(ctx, s, locale): Promise<{ facts: HatchFacts; platforms: string[]; ontologyId?: string; rule?: { id: string; ontologyId: string; title: string; createdAt: number }; ui?: { assetId: string; version: number } }>`
  - `hatchView(ctx): Promise<HatchView | null>`：`HatchView = { phase: "empty"|"hatching"|"hatched"; name: string; role: WorkRole|null; platform: StandardPlatform; cells: Record<HatchCell,HatchCellState>; lit: number; platforms: string[]; hatchedAt: number|null; sessionId: string; current: OnboardingStep|null }`
  - `renameWorkspace(ctx, name): Promise<boolean>`（只有所有者；空白 / 相同返回 false）
  - `Bootstrap.hatch?: HatchView | null`

- [ ] **Step 1: 写失败的测试** `tests/hatch-flow.test.ts`（与 onboarding-flow 同样的起法：setupTestDb、startApp、startScriptedModel、startFakePlatforms），覆盖：
  1. 所有者 start 后 bootstrap.hatch.phase = "empty"、lit 0、name = 工作空间名、侧栏没有提上来的项。
  2. 选「广告投放」→ current = "hatch"；最后一条 note step = "hatch"，`hatch.role = "ads"`、`hatch.platform = "meta"`、`hatch.config` 等于 `ROLE_TEMPLATES.ads`；还没写界面资产（`/ui-config` team.version = 0）。
  3. `act {step:"hatch", choice:"accept", name:"增长小队", then:"platform"}` → 返回 `connect.integrationId`；团队默认 v1（`/ui-config` team.version = 1，effective 等于模板）；版本说明 action = "hatch"、role = "ads"；工作空间名变成「增长小队」；bootstrap.hatch.phase = "hatching"、cells.ui = "lit"；state.current = "connect"、await.kind = "connect"。
  4. 重复 accept：原样返回、界面资产仍是 v1。
  5. 成员调 act hatch：403 或状态不变；名字不变。
  6. 「直接开始」的所有者（新工作空间）：role skip → current = "connect"、na 含 "hatch"、bootstrap.hatch = null。
  7. 已有团队默认（先 PUT /ui-config team）再 start 的所有者：选角色后直接到 connect，na 含 "hatch"，bootstrap.hatch = null。
  8. then:"sample"：connect 跳过、via = "sample"，cells.connection / ontology = "sample"。
  9. then:"later"：connect 跳过、cells.connection = "waiting"，界面已写 v1。
  10. then:"edit"：current = "connect"、返回 `draft`（非空）。
  `onboarding-flow.test.ts` 的 A ① 选角色那条改为：选角色后 current = "hatch"，再 accept(then: "choose") 到 connect（其余断言照旧）；「跳过与续做」用例里 role skip 后照旧。
- [ ] **Step 2: 跑测试确认失败**：`node --import tsx --test tests/hatch-flow.test.ts tests/onboarding-flow.test.ts`
- [ ] **Step 3: 实现**
  - `server/ui-config/service.ts`：导出 `teamUiInfo`（用 `teamLayer` + `teamConfigOf`，action 取 `data.note?.action ?? null`）；`saveUi` 的 `o.action` 类型已含 hatch，`extra` 带 `role`。
  - `server/onboarding/hatch.ts`：
    - `connectedPlatforms` 从 service.ts 挪来，多返回 `ontologyId`（answerFirst 返回的）；`ontology` 格子 = state ∈ {default, confirmed, custom}。
    - `hatchFacts`：ui = `!!teamUiInfo`；connected = platforms.length > 0 || state ∈ {choose, custom}；rule = `repo(OntoRules).findOne({ where: { workspaceId }, order: { createdAt: "ASC" } })`；sample = `s.via === "sample"`。
    - `hatchView`：owner、非 API Key；上手行 track = owner 且有 sessionId；`s.hatch` 有、或 `s.current === "role"` 且没有团队默认，才给；`s.hatch` 有但没确认且 current 不是 hatch（跳过了）→ null。阶段用 `hatchPhase`；全亮且没有 `hatchedAt` 时比较后写进状态 JSON（失败忽略）。
    - `renameWorkspace`：`ctx.role !== "owner" || ctx.apiKeyId` → `fail(403, "只有所有者能改工作空间名")`；trim、1–60 字；相同返回 false；`repo(Workspaces).update`。
  - `service.ts`：
    - `Built` 加 `patch?: Partial<OnboardingState>`、`pre?: OnboardingNoteDetails[]`；proceed / proceedFrom 循环里 `if (b.pre) notes.push(...b.pre)`、`if (b.patch) next = { ...next, ...b.patch }`；`!b.details && b.complete` 时把这一步记进 `na`。
    - buildNote `hatch`：track owner、有角色、`teamUiInfo` 为空 → `{ details: { v:1, step:"hatch", text: para(tr(COPY.hatchGrown, { role })), hatch: { role, name: 工作空间名, platform: ROLE_PLATFORM[role], config: ROLE_TEMPLATES[role] } }, patch: { hatch: s.hatch ?? { startedAt: row.createdAt } } }`；否则 `{ details: null, complete: "done" }`。
    - owner 的 role 话术加一句 `COPY.ownerHatchHint`（「选好后，我按你的工作长出一个你自己的 Kumi——侧栏放什么、每天早上先看什么，都替你排好。」）。
    - act `hatch`：只认 current = hatch、track owner、`ctx.role === "owner"`（否则 403）。先 `renameWorkspace`（名字变了才改），再 `saveUi(ctx, "team", ROLE_TEMPLATES[role], { action: "hatch", sessionId, extra: { role } })`；`hatch.confirmedAt = now`。按 then：
      - `platform`：`proceed(hatch done, reply = 「就用这个，接上 {platform}」)` 写出 connect 那一条，再走与 connect/platform 相同的逻辑（抽成 `connectPlatform(ctx, row, s, platform)`，act connect/platform 也改用它）。
      - `choose`：proceed(hatch done, reply「换个平台」)。
      - `edit`：proceed(hatch done, reply「改一改」) + 返回 `draft: tr(msg("帮我改一下界面："))`。
      - `sample` / `later`：`proceed(ctx, row, advance(s, "hatch", "done") + hatch 补丁, "connect", "skipped", { reply, patch: { via: "sample" } | {} })`。
    - proceed 推进时记时间：connect done → `hatch.connectedAt`、`hatch.integrationId = s.await?.integrationId`；answer done → `answeredAt`；today done → `ruleAt`（只在 `s.hatch` 有时）。
  - routes：act schema 加 hatch（`name: z.string().max(60)`、`then: z.enum([...])`）、tune。
  - `server/api.ts` bootstrap：`...(ctx.apiKeyId ? {} : { hatch: await (await import("./onboarding/hatch.ts")).hatchView(ctx).catch(() => null) })`；`shared/types.ts` `hatch?: HatchView | null`。
- [ ] **Step 4: 跑测试通过**：`node --import tsx --test tests/hatch-flow.test.ts tests/onboarding-*.test.ts tests/ui-config-*.test.ts tests/i18n.test.ts`
- [ ] **Step 5: 提交**（精确列出改动文件）

---

### Task 4: 诞生记录与成员微调（服务端）

**Files:**
- Modify: `server/onboarding/hatch.ts`（`birthRecord`）、`server/onboarding/service.ts`、`server/onboarding/copy.ts`、`shared/hatch.ts`（`birthNext`）、译文
- Test: `tests/hatch-flow.test.ts`、`tests/hatch-model.test.ts`

**Interfaces:**
- Produces:
  - `BirthItem = { kind: "ui"|"connection"|"ontology"|"answer"|"rule"; at: number; label: string; sample?: boolean; route: { name: "asset"; assetId: string } | { name: "connection"; id: string } | { name: "ontologyCore" } | { name: "answer" } | { name: "rule"; ontologyId: string; ruleId: string } }`
  - `BirthNext = { label: string; resume?: true; send?: string }`
  - `BirthRecord = { name: string; ms: number; items: BirthItem[]; next: BirthNext[] }`
  - `birthNext(o: { cells; via?: string; skippedConnect: boolean; role: WorkRole|null; connected: StandardPlatform[] }): { kind: "real"|"connect"|"rule"|"platform"; platform?: StandardPlatform }[]`（最多 2 条；示例 → real 第一；没接 → connect；规则没亮且本体亮 → rule；再按角色补一个没接的平台）
  - `birthRecord(ctx, row, s, locale): Promise<BirthRecord>`

- [ ] **Step 1: 写失败的测试**
  - hatch-model：`birthNext` 示例时第一条 real；全亮只给 platform；最多 2 条。
  - hatch-flow：所有者 accept(platform) → 填假 Meta 凭据 → 到 today → accept 规则并确认 → current = invite；会话里 invite 前一条 note step = "birth"，`birth.items.map(k)` = `["ui","connection","ontology","answer","rule"]` 且 at 递增、`ms > 0`、ui 的 route 是 asset、rule 的 route 带 ruleId；bootstrap.hatch.phase = "hatched"、`hatchedAt` 有值。示例路径：invite 前 birth.items 只有 ui 与 answer（answer.sample = true），`next[0].resume === true`；`connect resume` 之后再走到 invite 时重写一份诞生记录。
  - 成员线：所有者已孵化（ads）的工作空间，成员选「电商运营」→ current = "tune"，note.tune.after 比 before 多了 ontology；`act {step:"tune", choice:"accept"}` → `/ui-config` personal.customized = true，团队默认版本不变；选「广告投放」的成员不出 tune（na 含 tune）。成员第一句含「是 … 孵化的，这是团队的界面」。查看者 notes 仍只有 role / rules / needs。
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现**
  - buildNote `invite`：`s.hatch?.confirmedAt && !s.hatch.birthAt` 时 `pre: [{ v:1, step:"birth", text: tr(COPY.birthClosing), birth: await birthRecord(...) }]`、`patch: { hatch: { ...s.hatch, birthAt: now } }`。
  - `birthRecord`：`hatchFacts` 取事实；items：ui（at = confirmedAt，label「团队默认 v{n}」，route asset）；connection 真实时（at = connectedAt，label = 平台名，route connection = integrationId）；ontology 真实时（at = connectedAt ?? answeredAt，label「公共本体」，route ontologyCore）；answer（firstAnswerAt 或示例：at = answeredAt ?? connectedAt，label「上周的数」，sample = via === "sample"）；rule 真实时（at = ruleAt ?? rule.createdAt，label = rule.title，route rule）。按 at 排序；ms = (now) − startedAt。next 按 `birthNext` 转成 label + resume / send（platform → `CONNECT_PROMPT`，rule → `msg("帮我建一条每天检查的自动规则")`）。
  - connect resume：清掉 `hatch.birthAt`。
  - buildNote `tune`：track member、有角色、`teamUiInfo` 有、`memberTune` 非空 → details（labels 取 `currentFor(ctx,"team").sidebar` 的应用名）；否则 `{ details:null, complete:"done" }`。act `tune/accept`：`saveUi(ctx, "me", after)` 后 proceed(done, reply「只改我的」)。
  - 成员欢迎：团队默认 action = hatch 时在 hello 前加 `COPY.memberHatched`（「{workspace} 是 {owner} 孵化的，这是团队的界面。」，没有 owner 名字时用「团队孵化的」版本）。
- [ ] **Step 4: 跑测试通过**
- [ ] **Step 5: 提交**

---

### Task 5: 会话里的确认卡、诞生记录卡、成员对比卡（前端）

**Files:**
- Create: `src/features/onboarding/HatchCard.tsx`、`src/features/onboarding/BirthCard.tsx`
- Modify: `src/features/onboarding/OnboardingNote.tsx`、`src/features/onboarding/OnboardingContext.tsx`、`src/styles/base.css`、译文
- Test: `tests/onboarding-ui.test.ts`

**Interfaces:**
- Consumes: note 的 `hatch` / `birth` / `tune`；`OnboardingActResult.draft`；`uiChangedLocally(added)`（src/features/ui-config/live.ts）
- Produces: `HatchCard({ data, ob, active })`、`BirthCard({ birth, ob, onAsk, sessionId })`

- [ ] **Step 1: 写失败的测试**（renderToStaticMarkup）：
  - 能点的 hatch note：有「给它起个名字」输入框（value = 名字）、主按钮「就用这个，接上 Meta」、「改一改」、「换个平台」、「先用示例数据看看」、「以后再接」；四个「今天」格子各写状态（「现在就有」「接上 Meta 后亮起」「建好第一条规则后亮起」）；侧栏迷你预览里有「自动化」「连接与能力」；有 `hatch-grow`。
  - 不能点的 hatch note：没有输入框和按钮，名字是文字。
  - birth note：标题含「从 0 到 1 用了 2 分 5 秒」（ms = 125000）；每一项是按钮或链接；示例项有「（示例）」；「还能长出来的」列出 next。
  - tune note（能点）：现有对比卡（`data-ui-pane`）+「只改我的」+「不用了」。
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现**
  - HatchCard：头一行「你的 Kumi · {角色}」；名字输入（`Input`，maxLength 60，label「给它起个名字」，只在 active 时可改）；说明一行「会存成「界面」资产的第一版，也是整个团队的默认界面；之后随时说一句就能改、能撤回」；两栏（`@container`，窄时上下）：迷你侧栏（新会话、等你处理灰字 → 提上来的入口 → 会话…、工作空间）与「今天」格子列表，每块 `className="hatch-grow"`、`style={{ "--hatch-i": i }}`，只在 active 时加；按钮：主 `Chip primary`（then platform），`改一改`（edit），一行「换个平台」（choose）·「先用示例数据看看」（sample）· ghost「以后再接」（later）；底下一行「只读授权，不会改你的任何设置」。点了以后 `ob.act({ step:"hatch", choice:"accept", name, then }, then)`。
  - base.css：

```css
@keyframes hatch-grow { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.hatch-grow { animation: hatch-grow 0.24s var(--ease-standard, ease-out) both; animation-delay: calc(var(--hatch-i, 0) * 0.18s); }
@media (prefers-reduced-motion: reduce) { .hatch-grow { animation: none; } }
```
（6 块 × 0.18 s + 0.24 s ≈ 1.3 s ≤ 1.5 s）
  - OnboardingContext：act 结果 `draft` → `setDraft` 并聚焦输入框末尾；`body.step === "hatch"` 成功后 `uiChangedLocally(新提上来的侧栏项 id)`；`tune` 成功后同样。
  - BirthCard：标题「{name} 从 0 到 1 用了 {time}」，副标题「长出来的」，有序列表每项：类别名（界面 / 连接 / 本体 / 第一个答案 / 自动规则）+ label + 相对时间「+m:ss」，整行按钮 → `go(route)`（answer → 滚到本会话的 `[data-onboarding-answer]` 并聚焦）；「还能长出来的」两条 Chip：resume → `ob.act({ step:"connect", choice:"resume" })`，send → `onAsk(send)`；`ob` 没有（别人看）时只显示不可点。
  - OnboardingNote：`data.hatch` → HatchCard；`data.birth` → BirthCard；`data.tune` → `UiConfigCompare` + Controls 里 tune 的「只改我的」/ skip。
- [ ] **Step 4: 跑测试通过**（+ i18n）
- [ ] **Step 5: 提交**

---

### Task 6: 真实界面：侧栏名字与进度、首页空白画布与格子、刚长出来

**Files:**
- Create: `src/features/hatch/model.ts`、`src/features/hatch/HatchProgress.tsx`、`src/features/hatch/HatchBoard.tsx`
- Modify: `src/app/Sidebar.tsx`、`src/features/home/HomePage.tsx`、译文
- Test: `tests/hatch-ui.test.ts`

**Interfaces:**
- Consumes: `Bootstrap.hatch`、`SECTION_CELL`、`freshDiff`、`markNew`/`useIsNew`（live.ts）
- Produces:
  - `progressText(v: HatchView): string`（「孵化中 · 2 / 4」/「已孵化 · 10月25日」）
  - `sectionLine(kind, v, pending: number): { state: HatchCellState | "lit"; text: string; action?: { label: string; route: Route } }`
  - `formatHatchTime(ms): string`（「2 分 5 秒」）
  - `useHatchFresh(ws, v): Set<HatchCell>`（sessionStorage `kumi-hatch:<ws>` 记上次看到的格子与「刚长出来」；从等待变亮时 `markNew(["hatch:"+cell])`）

- [ ] **Step 1: 写失败的测试** `tests/hatch-ui.test.ts`：
  - `progressText`：hatching 2 格 → 「孵化中 · 2 / 4」；hatched → 含「已孵化」。
  - `sectionLine`：anomaly waiting → 「接上 Meta 后亮起」+ 动作「接上」去上手会话；sample → 含「示例」；rule lit → 去自动化；pending 0 → 「现在没有要你拍板的事」。
  - `formatHatchTime(125000)` = 「2 分 5 秒」。
  - 渲染 `HatchProgress`：有名字、四个段（`data-hatch-cell`），aria-label 写清每格。
  - 渲染 `HatchBoard` empty：文案「你的 Kumi 还是空的。在左边的对话里告诉我你负责什么，我们一起把它做出来。」+「回到对话」；hatching：按 sections 顺序 4 格，fresh 的那格有「刚长出来」。
  - 渲染 Sidebar（bootstrap 带 hatch）：新会话、工作空间、账号行都在，且有 `data-hatch-progress`；不带 hatch 时没有。
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现**
  - HatchProgress：Logo 行下面一个按钮（去 `{ name:"chat", sessionId }`）：第一行名字（truncate，`title` 全名），第二行四个 10×3 的段（lit = accent，sample = accent 半透明，waiting = border-strong）+ 文字；段 `data-ui-new` 用 `useIsNew("hatch:"+cell)`。
  - HatchBoard：empty → 虚线框空白画布 + 那句话 + 「回到对话」按钮；hatching / hatched → 标题「你的 Kumi」+ 进度文字，一行「界面 v1 · 侧栏：自动化、连接与能力」，然后按 `data.ui.effective.today.sections` 顺序画 pending 与 SECTION_CELL 里有的板块：名字、一句状态、`刚长出来` 角标（fresh）、动作按钮。
  - HomePage：`data.workspace.role === "owner" && data.hatch` 时在 TodaySection 上方放 HatchBoard（「今天」照常渲染，产品保证的板块不受影响）。
  - Sidebar：Logo 行后面 `{data.hatch && <HatchProgress … />}`。
- [ ] **Step 4: 跑测试通过**（+ i18n、onboarding-ui）
- [ ] **Step 5: 提交**

---

### Task 7: 走查（Playwright，两宽 × 明暗，减少动效，键盘）

**Files:**
- Modify: `scripts/onboarding-walkthrough.mjs`（所有者线走孵化；B 成员看到「…孵化的」并出微调卡；截图名加孵化帧）

- [ ] **Step 1**：`npm run build`（worktree 里，不重启 3008）。
- [ ] **Step 2**：脚本 A 线：首页（空白的 0：先打开 `/#/` 跳到上手后再回首页截空白画布）→ 回车选「广告投放」→ 组装中（点完立刻截，`hatch-grow` 在播）→ 确认卡（改名字为「增长小队」）→ 主按钮 → 填凭据（接口）→ 回来 → 半亮（截侧栏进度 + 首页格子）→ 规则确认 → 诞生记录 → 邀请。每张 1440×900 与 390×844 × 浅 / 暗（注入 tokens-dark.css）。额外：`page.emulateMedia({ reducedMotion: "reduce" })` 下确认卡的块 `getComputedStyle(...).animationName === "none"`；键盘：Tab 到主按钮回车可走通；量几何：没有横向滚动、上手按钮不被裁、HatchProgress 文字不溢出（scrollWidth <= clientWidth）。
- [ ] **Step 3**：`WALK_OUT=~/Downloads/kumi-research/hatch-shots node --import tsx scripts/onboarding-walkthrough.mjs`，全部 check 通过；逐张看截图。
- [ ] **Step 4**：修走查发现的问题（每个修复先加失败的测试）。
- [ ] **Step 5**：提交脚本。

---

### Task 8: 文档与帮助站截图

**Files:**
- Modify: `README.md`、`docs/ARCHITECTURE.md` 上手章节；`help/src/content/docs/{zh,en,ja}/start/first-answer.md`；`help/scripts/screenshots.mjs`（role 后点确认卡主按钮；加截图 `onboarding-hatch`）

- [ ] **Step 1**：读三篇 first-answer.md 与 README / ARCHITECTURE 现有上手段落，按「空白 → 长出界面 → 起名并接上 → 逐格亮起 → 诞生记录」系统改写；界面原文逐字取自 i18n 字典。
- [ ] **Step 2**：screenshots.mjs 更新主流程，重截 `onboarding-role,onboarding-hatch,meta-credentials,onboarding-answer,rule-confirm,home`（三语）。
- [ ] **Step 3**：`cd help && npm run build`。
- [ ] **Step 4**：提交。

---

### Task 9: 验证与独立复核

- [ ] `npm run check`
- [ ] 相关测试：`node --import tsx --test tests/hatch-*.test.ts tests/onboarding-*.test.ts tests/ui-config-*.test.ts tests/i18n*.test.ts`
- [ ] `npm test`（sqlite 全量）
- [ ] pg：照 `/Users/nathan/Downloads/kumi-ops/full-test.sh` 的 pg 跑法，库名 `kumi_hatch`，跑相关测试。
- [ ] 派 opus 复核整个分支（含截图目录），Critical / Important 修掉，每个修复先红后绿。
