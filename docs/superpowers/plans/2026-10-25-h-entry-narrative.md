# H 入口与叙事 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 同一句话讲清 Kumi；「今天」无配置也有内容、每条说得清为什么；看板能放到首页；孵化在模板对不上时由模型声明、服务端校验，「直接开始」也孵化。

**Architecture:** 叙事是一处 i18n 常量；「昨天的数」复用异常检测的同一次计算，存进 `home_today.pulse`；「为什么提醒」是 `todayView` 多返回的一句；看板放首页是界面资产多一区 `home.pins`（可选键，个人补丁 / 团队默认）；孵化声明是一次 Kumi 模型调用（JSON，温度 0，12 秒），结果过 zod 白名单，存进上手状态 `hatch.plan`，孵化步骤与确认卡都读 plan。

**Tech Stack:** TypeScript、node:test + tsx、React、TypeORM（sqlite / pg）、zod、pi-ai 流式调用。

**Spec:** `docs/superpowers/specs/2026-10-25-h-design.md`

## Global Constraints

- 文案中英日；不露供应商名；不用「一键」；讲结果不讲概念；首页 / 上手 / 空状态 / 帮助站首页 / README 第一屏不出现「一切皆资产」。
- 不改「修改界面」工具（`server/ui-config/tool.ts`）的参数与说明；不新增「今天」板块类型（`TODAY_KINDS` 不变）。
- 不改确认卡与卡片来源行（T 流）、定价页（B 流）。
- 只写 sqlite 与 pg 迁移；不装依赖；不碰 3008；提交 `git commit -m … -- <路径>`。
- 首页看板最多 2 个；孵化声明 12 秒超时、不重试；一句话 1–500 字。

## Review Focus

1. 模型返回带围栏 / 前后多余文字的 JSON、或字段越界（侧栏 7 个、今天缺 pending）→ 逐项回落到角色模板，不报错（Task 4 测试）。
2. 两个标签页同时在角色页发一句话 → 只推进一次（Task 5 测试：第二次原样返回）。
3. 旧的界面配置没有 `home` 键、旧的上手状态没有 `plan` → 照常读（Task 2、Task 5 测试）。
4. 放到首页的应用被删 / 不再分享 → 首页不画空框，`ui.home` 里不出现（Task 2 测试）。
5. 「昨天的数」前 7 天不足 5 天有值 → 只写昨天的值，不写「比平时」（Task 3 测试）。

---

### Task 1: 同一句话

**Files:** Create `shared/narrative.ts`；Modify `src/features/home/HomePage.tsx`（副标题）、`server/onboarding/copy.ts`（ownerHello 接 NARRATIVE）、`shared/i18n/locales/{en,ja}/*.ts`；Test `tests/narrative.test.ts`

**Interfaces:** Produces `NARRATIVE: string`（msg 源文案）。

- [ ] 测试：`translate("en"|"ja", NARRATIVE)` 不等于中文源；首页源码用 `t(NARRATIVE)`；上手第一句含 NARRATIVE 的中文。
- [ ] 实现、跑测试、提交。

### Task 2: 界面资产多一区 `home.pins`

**Files:** Modify `shared/ui-config.ts`、`server/ui-config/service.ts`、`server/ui-config/routes.ts`、`src/features/ui-config/model.ts`、`src/features/ui-config/UiConfigAssetView.tsx`；Test `tests/ui-config-home.test.ts`

**Interfaces:** Produces `UiArea = "sidebar" | "today" | "home"`；`UiConfig.home?: { pins: string[] }`（`app:<ref>`）；`UI_HOME_PINS_MAX = 2`；`UiState.home: { id: string; ref: string; name: string; iconUrl?: string }[]`；`POST /api/ui-config/home-pin { ref, pinned } → UiState`（个人补丁）。

- [ ] 测试：旧配置（无 home）parse 通过；`applyUiChanges` 加第 3 个 pin 抛错；`diffUiPatch/applyUiPatch` 往返含 home；端到端：home-pin 后 bootstrap `ui.home` 有名字，删掉应用后不出现；超过 2 个 409/400；noteText 写「首页放上「X」」。
- [ ] 实现、跑测试、提交。

### Task 3: 「今天」的昨天的数与为什么提醒

**Files:** Create `server/db/migrations/1758000078300-HomeTodayPulse.ts`；Modify `server/db/entities.ts`、`server/today/detect.ts`、`server/today/service.ts`、`shared/today.ts`；Test `tests/today-pulse.test.ts`

**Interfaces:** Produces `TodayPulse = { metric; title; day; value; mean: number|null; change: number|null; format; currency?; better; platforms: string[] }`；`TodayResponse.pulse: TodayPulse[]`；`pulseView(p, {tr, locale}) → { label; value; delta: string|null; tone; prompt }`；`TodayView.why: string`；`Detected.pulse`。

- [ ] 测试：`pulseOf(base, y)` 前 7 天 4 天有值 → change null；`pulseView` 的 prompt 带值、均值和期间；每类 `todayView(...).why` 非空且异常的 why 含百分比；端到端（假 Meta）：全量后 `/home/today` 有 pulse，增量后保留。
- [ ] 实现（含迁移）、跑测试、提交。

### Task 4: 孵化声明（模型 + 白名单）

**Files:** Create `server/onboarding/describe.ts`；Modify `shared/hatch.ts`；Test `tests/hatch-describe.test.ts`

**Interfaces:** Produces in `shared/hatch.ts`：`HatchPlan = { config: UiConfig; role: WorkRole|null; platform: StandardPlatform|null; source?: string; summary?: string; via: "role"|"describe"|"generic"|"fallback" }`、`GENERIC_TEMPLATE: UiConfig`、`planFromDeclared(raw: unknown): { work: boolean; plan: HatchPlan } | null`、`rolePlan(role)`、`genericPlan(via)`、`HATCH_TODAY`。In `describe.ts`：`declareHatch(ctx, text, locale, deps?) → Promise<{ kind: "work"; plan: HatchPlan } | { kind: "other" } | { kind: "failed" }>`、`_setDeclareForTests(fn|null)`。

- [ ] 测试：`planFromDeclared` 接受围栏 JSON；侧栏未知 key 去掉、超 3 个截断；today 缺 pending/connection 补上；source 为 `other` 带名字、`meta` 不带；`describes_work:false` → work false；坏 JSON → null。
- [ ] 实现、跑测试、提交。

### Task 5: 上手状态机接上声明与通用孵化

**Files:** Modify `shared/onboarding.ts`、`server/onboarding/service.ts`、`server/onboarding/hatch.ts`、`server/onboarding/copy.ts`；Test `tests/hatch-describe-flow.test.ts`

**Interfaces:** Consumes Task 4。Produces `OnboardingAct` 新增 `{ step: "role"; choice: "describe"; text: string }` 与 `{ step: "connect"; choice: "source" }`；`HatchThen` 加 `"upload"`；`HatchState.plan?: HatchPlan`；hatch 说明的 `details.hatch` 改为 `{ role: WorkRole|null; name; platform: StandardPlatform|null; source?: string; summary?: string; via; config }`；`HatchView.platform: StandardPlatform|null` + `source?: string`。

- [ ] 测试（假模型脚本）：说一句「护肤品牌小红书」→ hatch 卡 summary 与 source「小红书」，接受 then=platform → 返回 `send`「帮我接入 小红书 的数据」；`describes_work:false` → 返回 `send` 原话、current 仍是 role；模型返回垃圾 → 通用卡 + 没读准那句；「直接开始」→ 通用卡，then=platform 走 choose（停在 connect）；团队默认写的是 plan.config；并发两次只推进一次。
- [ ] 实现、跑测试（含原 hatch-flow / onboarding-flow）、提交。

### Task 6: 前端：角色页一句话、确认卡按来源、通用

**Files:** Modify `src/features/onboarding/OnboardingNote.tsx`、`HatchCard.tsx`、`OnboardingContext.tsx`、`src/features/conversation/ConversationPage.tsx`、`src/features/hatch/model.ts`、`HatchBoard.tsx`；Test `tests/hatch-describe-ui.test.ts`

- [ ] 测试（静态渲染）：角色那条带提示句；busy=describe 时显示气泡与「Kumi 正在按你说的搭…」；确认卡 source 时主按钮「就用这个，在对话里接上 小红书」+「上传表格」，通用时「就用这个，选数据来源」；`sectionLine` 用 source 名。
- [ ] 实现、跑测试、提交。

### Task 7: 首页：「今天」头部、起步卡、看板

**Files:** Modify `src/features/home/Today.tsx`、`todayModel.ts`、`HomePage.tsx`；Create `src/features/home/HomePins.tsx`；Modify `src/features/apps/appMenu.ts`（「放到首页」）、侧栏 / 应用页菜单处理；Test `tests/home-h-ui.test.ts`

- [ ] 测试：`todayState` 无数据时返回 `start`（hidden 只给孵化格子期间）；`PulseRow` 渲染值与「比平时」；「为什么提醒」按钮 aria-expanded 切换；`appMenuItems` 有「放到首页」/「从首页拿掉」；HomePins 不可用时写原因不画框。
- [ ] 实现、跑测试、提交。

### Task 8: 走查、复核、文档、验证

- [ ] 走查脚本 `scripts/h-walkthrough.mjs`（临时库、其他端口、假平台、1440/390、中英日、减少动态效果），截图到 `~/Downloads/kumi-research/roadmap-shots/h/`，逐张看。
- [ ] 两份 opus 复核，修 Critical/Important（每条先红后绿）。
- [ ] README、docs/ARCHITECTURE.md、帮助站首页与 start/first-answer、today/today、apps/use-install 三语按系统改写；帮助站 build。
- [ ] `npm run check`、相关测试、`npm test`、pg 相关测试（kumi_h）；真实模型小对照（声明调用，基线=无 / 改后 2 次）与系统提示预算。
- [ ] 验收页 `~/Downloads/kumi-research/roadmap-acceptance/h.html`。
