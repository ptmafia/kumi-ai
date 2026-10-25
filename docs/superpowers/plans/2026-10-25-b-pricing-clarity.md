# B 定价透明 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 所有者在「套餐与账单」30 秒内答出：付了多少、得到什么；本周期会不会超（按来源拆开的预测）；超了会怎样。并提前提醒到该看的人。

**Architecture:** 服务端在 `server/billing/usage.ts` 新增预测计算 `creditForecast`（基于 usage_events 与余额行），由 `/api/billing`、`/api/usage` 返回，由 `billingTick` 的新步骤发提前提醒；前端只在现有「套餐与账单」「用量」页、输入框积分提示条、铃铛文案上加展示，文案集中在 `billingCopy.ts` 的纯函数。

**Tech Stack:** Node + TypeORM（sqlite / pg）、React、node:test、renderToStaticMarkup。

**Spec:** `docs/superpowers/specs/2026-10-25-b-design.md`

## Global Constraints

- 不接真实支付、不动 Stripe 渠道代码、不改 `shared/billing/plans.ts` 的价格与权益数字。
- 积分一律毫积分整数计算，界面向上取整（`displayCredits`）；不用浮点累加积分。
- 文案中英日三语（`shared/i18n/locales/{en,ja}/*.ts`），界面不露供应商名、不说「一键」。
- 模型可见内容（系统提示、工具描述）不改。
- 提交：`git commit -m "..." -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- 新周期刚开始（本周期已用很少，但近 7 天窗口跨上一周期）：预测仍按近 7 天速度算，不应把上周期的用量计入「本周期已用」。→ Task 1 测试覆盖。
- 内部套餐 / 不限额：不发提前提醒、页面不显示预测与「积分用完后」。→ Task 1、3、4。
- 买积分后又快用完：提醒标记要清掉，之后能再提醒一次。→ Task 2。
- 多实例同时跑 tick：同一工作空间只发一次（条件更新）。→ Task 2。
- 有额外席位时「下次付款」金额 = 基础价 + 额外席位，不是只写基础价。→ Task 3。

---

### Task 1: 预测计算 `creditForecast`

**Files:**
- Modify: `server/billing/usage.ts`（新增 `creditForecast`，与来源名、`estimateRunOut` 放一处，避免循环引用）
- Modify: `server/billing/usage.ts`（`estimateRunOut` 复用；`UsageResponse` 加 `forecast`）、`server/billing/payments.ts`（`BillingOverview` 加 `forecast`）、`shared/billing/types.ts`（`CreditForecast` 类型）
- Test: `tests/billing-forecast.test.ts`

**Interfaces:**
- Produces: `type CreditForecast = { windowDays: number; used: number; projected: number; available: number; runOutAt: number | null; periodEnd: number; bySource: { key: string; label: string; used: number; projected: number }[] }`（毫积分）；`creditForecast(workspaceId: string, o: { at?: number; locale: Locale; sources?: boolean }): Promise<CreditForecast | null>`（不限额返回 null）。`estimateRunOut` 返回 `creditForecast(...).runOutAt`（已用完 = at）。

- [ ] Step 1: 测试：近 7 天每天 100 积分、本周期已用 700、剩 9300、离周期末 21 天 → `projected = 700 + 100×21 = 2800`（毫积分 ×1000），`runOutAt = null`；按来源两类（conversation 70%、rule 30%）各自预测并降序；新周期第 1 天、近 7 天窗口跨上周期 → `used` 只算本周期；没有用量 → `projected = used`、`runOutAt = null`；内部套餐 → null；工作空间创建 2 天 → `windowDays = 2`；已用完 → `runOutAt = at`。原 `billing-usage.test.ts` 的 runOutAt 用例不改仍通过。
- [ ] Step 2: 运行失败。
- [ ] Step 3: 实现。速度窗口同现有 `estimateRunOut`（max(1 天, min(7 天, 工作空间年龄))）；按 `source` 分组一次查询窗口、一次查询本周期；`sandbox` kind 的 key 为 `sandbox`；预计 = used + rate × max(0, periodEnd − at)，用 BigInt 整数除法；runOutAt 沿用旧算法。来源名用 `usage.ts` 的 SOURCE_LABEL（移到 forecast.ts 导出，usage.ts 引用）。
- [ ] Step 4: `/api/billing` 返回 `forecast`（sources: true）；`/api/usage` 返回 `forecast`（scope self 时 sources: false → `bySource: []`）。测试断言 HTTP 字段。
- [ ] Step 5: 通过；提交。

### Task 2: 提前提醒 `credits_forecast`

**Files:**
- Modify: `server/billing/credits.ts`（`relaxNotified` 清 `credits_forecast`；导出 `markNotified(workspaceId, key, at)` 条件更新）、`server/billing/tick.ts`（新步骤）、`server/billing/lifecycle.ts`（MAIL 模板）、`server/assets/notifications.ts`（事件名）、`shared/billing/types.ts`（`FORECAST_NOTICE_DAYS = 7`）
- Test: `tests/billing-forecast.test.ts`

**Interfaces:**
- Produces: billing 通知 `data = { event: "credits_forecast", runOutAt, periodEnd, source, to?: "usage" }`；编辑者那条带 `to: "usage"`。

- [ ] Step 1: 测试（`billingTick(now)` 驱动）：会在 5 天后用完 → 所有者 1 条、编辑者 1 条（to=usage）、成员 0 条；再跑一次 tick 不重复；够用 / 离用完 > 7 天 / 已用完 / 内部套餐 → 0 条；`grantCredits` 后标记清掉，再快用完时再发一次；余额行 2 小时内没变动的不扫。
- [ ] Step 2: 运行失败。
- [ ] Step 3: 实现步骤 `credits_forecast`：`CreditBalances.updatedAt > now − 2h` 取最多 1000 行；读 notified，跳过有 credits_forecast / credits_100 的；`creditForecast` 判定；`markNotified` 条件更新成功才发；所有者走 `notifyBillingOwners(..., { mail: true })`，编辑者 `notify(...)`。
- [ ] Step 4: 通过；提交。

### Task 3: 「套餐与账单」三问

**Files:**
- Modify: `src/features/billing/billingCopy.ts`、`src/features/billing/BillingPage.tsx`、`src/features/billing/api.ts`（`forecast` 字段）、`src/features/billing/UpgradeDialog.tsx`（条款句）
- Test: `tests/billing-transparency-ui.test.ts`

**Interfaces:**
- Produces（billingCopy 纯函数）：`nextChargeParts(sub): { total: number; base: number; extra: number; seatAmount: number } | null`；`termsLine(sub): string | null`；`planIncludes(e: Entitlements): string[]`（复用 `offerFeatures` 的前 4 项 + 模型档位）；`forecastSentence(f: CreditForecast, now): { tone: "neutral" | "warn"; text: string }`；`whenOutRows(sub, bal): { pause: string; keep: string; nofee: string; next: string }`。

- [ ] Step 1: 测试：专业版 5 含 + 2 额外席位、USD → 套餐行含 `$569.00`（按 formatMoney 实际格式）与「套餐 $499.00 + 2 个额外编辑者席位 $70.00」；无额外席位只写基础价；条款行按月 / 按年 / 对公 / 免费 / 企业 / 已取消（null）/ 逾期（null）；包含区渲染「每月 40,000 积分」；预测句三态（够用、会超带「早 8 天」、没用量）；数据少于 3 天带「仅供参考」；按来源最多 4 行 + 「其他 N 项」；「积分用完后」块渲染四行，免费版「怎么继续」不含买积分；已用完时块带 `data-when-out="now"`；内部套餐不渲染预测与用完块；升级对话框说明含「随时可以取消」。
- [ ] Step 2: 失败。
- [ ] Step 3: 实现；「查看全部」用原生 `<details>`（键盘可达、无动画依赖）展开 `ENTITLEMENT_FIELDS` 全表。
- [ ] Step 4: 席位块：有额外席位时写单价与「要减少请联系我们」。借用说明、免费版卡片 / 取消确认框改按权益生成。
- [ ] Step 5: 通过（含原 `billing-page-ui.test.ts`，必要时按新文案更新断言）；提交。

### Task 4: 用量页、输入框提示、铃铛

**Files:**
- Modify: `src/features/billing/UsagePage.tsx`（`usageForecast` 用 forecast）、`src/features/conversation/CreditsBar.tsx`、`server/billing/subscriptions.ts` 或 `routes.ts` 的 `billingStatus`（加 `periodEnd`）、`src/app/notifications.ts`（新事件文案、credits_out 文案、`to: "usage"` 去处）
- Test: `tests/billing-transparency-ui.test.ts`、`tests/billing-usage-ui.test.ts`

- [ ] Step 1: 测试：`usageForecast` 带预计总量；CreditsBar 文案含恢复日期与「自带 API Key 的对话」；`notificationText` 的 credits_forecast；`notificationTarget` 对 `to: "usage"` 去用量页；credits_out 不再说「之后发放的积分会先补上」。
- [ ] Step 2–4: 失败 → 实现 → 通过；提交。

### Task 5: 三语、文档、走查、复核、验证

- [ ] en / ja 译文；`npm run check`；i18n 扫描测试。
- [ ] 帮助站 zh/en/ja：`account/plans-billing`、`account/usage`、`troubleshoot/plans-limits` 整篇按新行为改写；README、`docs/ARCHITECTURE.md` 计费段改写。
- [ ] 走查脚本截图（1440 / 390，中英日，键盘、减少动态效果）到 `~/Downloads/kumi-research/roadmap-shots/b/`。
- [ ] 两份独立复核（代码 / 设计体验），Critical / Important 修复各配先红后绿测试。
- [ ] `npm test`（sqlite 全量）、相关测试 pg（库 `kumi_b`）、帮助站 build。
- [ ] 验收页 `~/Downloads/kumi-research/roadmap-acceptance/b.html`。
