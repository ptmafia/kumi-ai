/**
 * 计费验收走查（计划 B11，scripts/billing-walkthrough.mjs）发现的问题，修了之后的回归：
 *   1. 积分用完时发送被 402 拦下：不再「升级对话框 + 输入框上方提示条 + 错误卡片（还挂着「正在思考…」）」三处同时出现——
 *      撤掉乐观显示的提问、不出错误卡片，src/api.ts 的兜底也不再弹升级对话框，只留提示条（文字留在输入框）；
 *   2. 回答下面的操作行：用 Kumi 模型时写「约 X 积分」代替 tokens（两样都放时英文、日文把「重新生成」挤到淡出边缘）；
 *   3. 把成员升为编辑者时席位已满、能自助加席位：直接弹席位确认框（一步说清改角色与加席位，§M.2 第 6 段 2 步）；
 *   4. 模型选择框的 allowed 按套餐算（免费版只有经济档；免费邮箱试用到标准档），不能用的写升级到哪个套餐可用；
 *   5. 免费版第 3 个应用：开工（描述 / 从模板）时就 402，不等 Agent 做完发布时才拦；
 *   6. 平台管理抽屉的积分流水备注：offline_paid、trial、pack_10k 这类标识显示成中文名。
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { deleteRows, insertRow, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";
import type { PlanId } from "../shared/billing/types.ts";

for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
delete process.env.KUMI_REGION;
process.env.KUMI_MODEL_KEY_DEEPSEEK = "sk-walk-fixes-deepseek-1234";
process.env.KUMI_MODEL_KEY_OPENROUTER = "sk-walk-fixes-openrouter-1234";

let S: typeof import("../server/billing/subscriptions.ts");
let store: typeof import("../server/store.ts");
let kp: typeof import("../server/billing/kumi-provider.ts");
before(async () => {
  await setupTestDb("billing-walkthrough-fixes");
  S = await import("../server/billing/subscriptions.ts");
  store = await import("../server/store.ts");
  kp = await import("../server/billing/kumi-provider.ts");
});
after(async () => {
  delete process.env.KUMI_MODEL_KEY_DEEPSEEK;
  delete process.env.KUMI_MODEL_KEY_OPENROUTER;
  await teardownTestDb();
});

const T0 = Date.now();
let seq = 0;
async function ws(plan: PlanId, o: { status?: string; freeMailTrial?: number } = {}): Promise<Context> {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_wfix_${n}`, userId: `u_wfix_${n}` });
  await deleteRows("billing_subscriptions", { workspaceId: ctx.workspaceId });
  await insertRow("billing_subscriptions", {
    id: `bsub_wfix_${n}`, workspaceId: ctx.workspaceId, plan, planVersion: "2026-10", status: o.status ?? "active", interval: plan === "free" ? "none" : "month",
    currency: "USD", region: "global", seats: 0, price: null, overrides: null, periodStart: T0, periodEnd: null, trialEndsAt: o.status === "trialing" ? T0 + 14 * 86_400_000 : null,
    cancelAt: null, scheduled: null, previous: null, channel: "none", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null,
    freeMailTrial: o.freeMailTrial ?? 0, createdAt: T0, updatedAt: T0,
  });
  S.invalidateEntitlements(ctx.workspaceId);
  return ctx;
}

// ---------------------------------------------------------------- 4. 模型档位按套餐
test("Kumi 模型的可选模型按套餐标 allowed：免费版只有经济档，标准档写「入门版可用」", async () => {
  const ctx = await ws("free");
  await kp.ensureKumiConnection(ctx);
  const [p] = await store.resources(ctx, "provider");
  const models = (p!.data as { models: { id: string; tier: string; allowed: boolean; requires?: string }[] }).models;
  const flash = models.find((m) => m.tier === "economy")!;
  const std = models.find((m) => m.tier === "standard")!;
  assert.equal(flash.allowed, true);
  assert.equal(flash.requires, undefined);
  assert.equal(std.allowed, false);
  assert.equal(std.requires, "starter");
  // 单个资源（Agent 编辑页按 id 取）同样标
  const one = await store.resource(ctx, p!.id, "provider");
  assert.equal((one.data as { models: { tier: string; allowed: boolean }[] }).models.find((m) => m.tier === "standard")!.allowed, false);
});

test("专业版全部档位可用；免费邮箱的试用只到标准档，高级档要付费的专业版", async () => {
  const pro = await ws("pro");
  await kp.ensureKumiConnection(pro);
  const [p] = await store.resources(pro, "provider");
  assert.ok((p!.data as { models: { allowed: boolean }[] }).models.every((m) => m.allowed));
  const { modelTierAccess } = await import("../server/billing/credits.ts");
  const trial = await ws("pro", { status: "trialing", freeMailTrial: 1 });
  const a = await modelTierAccess(trial.workspaceId);
  assert.deepEqual(a.allowed, ["economy", "standard"]);
  assert.equal(a.requires.premium, "pro");
  assert.equal(a.requires.flagship, "pro");
});

// ---------------------------------------------------------------- 5. 第 3 个应用开工就拦
test("免费版已有 2 个应用：描述 / 从模板新做应用开工时就 402 plan_required（apps），改已有应用不拦名额", async () => {
  const ctx = await ws("free");
  for (let i = 0; i < 2; i++)
    await insertRow("assets", {
      id: `artifact_wfix_${ctx.workspaceId}_${i}`, workspaceId: ctx.workspaceId, kind: "app", locatorId: null, parentId: null, name: `app ${i}`, description: "",
      ownerId: ctx.userId, visibility: "private", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: ctx.userId, updatedBy: ctx.userId,
      createdAt: T0, updatedAt: T0, deletedAt: null, deletedBy: null, data: JSON.stringify({ format: "app" }),
    }).catch(async () =>
      insertRow("assets", {
        id: `artifact_wfix_${ctx.workspaceId}_${i}`, workspaceId: ctx.workspaceId, kind: "app", locatorId: null, parentId: null, name: `app ${i}`, description: "",
        ownerId: ctx.userId, visibility: "private", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: ctx.userId, updatedBy: ctx.userId, createdAt: T0, updatedAt: T0,
      }),
    );
  const { startAppBuild } = await import("../server/engine/apps/creation.ts");
  for (const mode of ["describe", "template"] as const)
    await assert.rejects(startAppBuild(ctx, { mode, description: "做一个周报收集页", templateId: "x" }, "zh"), (e: any) => {
      assert.equal(e.status, 402, `${mode}: ${e.status} ${e.message}`);
      assert.equal(e.code, "plan_required");
      assert.equal(e.details?.feature, "apps");
      return true;
    });
  // 改已有应用：不查名额（这里没配发布服务，按前置条件 400，而不是 402）
  await assert.rejects(startAppBuild(ctx, { mode: "iterate", description: "加一列", appId: "x" }, "zh"), (e: any) => e.status !== 402);
  // 成员不能做应用：照旧 403，不先说套餐
  await assert.rejects(startAppBuild({ ...ctx, role: "member" }, { mode: "describe", description: "x" }, "zh"), (e: any) => e.status === 403);
});

// ---------------------------------------------------------------- 1. 积分用完：只留提示条
test("发送被积分拦下（sendBlocked）：撤掉乐观显示的提问，不出错误卡片、不再「正在思考」", async () => {
  const { initialLive, liveReducer } = await import("../src/features/conversation/runState.ts");
  let s = liveReducer(initialLive([], null), { type: "sending", input: "再看看小红书" });
  assert.equal(s.pendingUser, "再看看小红书");
  s = liveReducer(s, { type: "sendBlocked" });
  assert.equal(s.pendingUser, null);
  assert.equal(s.error, null);
  assert.equal(s.errorKind, null);
  assert.equal(s.running, false);
  assert.equal(s.runStartedAt, null);
  // 别的发送失败照旧有错误卡片
  const f = liveReducer(liveReducer(initialLive([], null), { type: "sending", input: "x" }), { type: "sendFailed", input: "x", message: "网络不通" });
  assert.equal(f.error, "网络不通");
});

test("会话页认领了积分用完的 402：src/api.ts 的兜底不再弹升级对话框；没认领的照旧弹", async () => {
  const up = await import("../src/features/billing/useUpgradePrompt.ts");
  const seen: string[] = [];
  const off = up.setUpgradeListener((r) => seen.push(r.code));
  const handled = Object.assign(new Error("本月积分已用完"), { status: 402, code: "credits_exhausted" });
  up.markBillingHandled(handled);
  up.promptUnclaimed(handled);
  const other = Object.assign(new Error("免费版最多 2 个应用"), { status: 402, code: "plan_required", details: { feature: "apps" } });
  up.promptUnclaimed(other);
  await new Promise((r) => setTimeout(r, 5));
  off();
  assert.deepEqual(seen, ["plan_required"]);
});

// ---------------------------------------------------------------- 2. 操作行：积分代替 tokens
test("回答下面的操作行：用 Kumi 模型时写「约 X 积分」、tokens 收进时间的悬停提示；自带 Key 时照旧写 tokens", async () => {
  const { AssistantText } = await import("../src/features/conversation/Messages.tsx");
  const base = { markdown: "好的", streaming: false, tokens: 32_000, createdAt: T0, showTokens: true, durationMs: 100 };
  const kumi = renderToStaticMarkup(h(AssistantText, { ...base, credits: 262_000 }));
  assert.match(kumi, /约 262 积分/);
  assert.doesNotMatch(kumi, />· 32\.0k tokens</);
  assert.match(kumi, /title="[^"]*32\.0k tokens"/);
  const own = renderToStaticMarkup(h(AssistantText, { ...base, credits: 0 }));
  assert.match(own, /32\.0k tokens/);
  assert.doesNotMatch(own, /积分/);
});

// ---------------------------------------------------------------- 3. 席位：直接弹席位确认框的判断
test("seatNeed：席位满了且银行卡订阅正常 → 直接加席位；还有空位、线下付款、免费版、内部套餐 → null", async () => {
  const { seatNeed } = await import("../src/features/billing/billingCopy.ts");
  const ent = (included: number | null, extra = true) => ({ editorSeatsIncluded: included, extraEditors: extra }) as never;
  assert.deepEqual(seatNeed({ entitlements: ent(5), seats: 5, editors: 5, channel: "stripe", status: "active" }), { seats: 6, current: 5 });
  assert.deepEqual(seatNeed({ entitlements: ent(5), seats: 6, editors: 6, channel: "stripe", status: "active" }), { seats: 7, current: 6 });
  assert.equal(seatNeed({ entitlements: ent(5), seats: 5, editors: 4, channel: "stripe", status: "active" }), null);
  assert.equal(seatNeed({ entitlements: ent(2), seats: 2, editors: 2, channel: "offline", status: "active" }), null);
  assert.equal(seatNeed({ entitlements: ent(5), seats: 5, editors: 5, channel: "stripe", status: "past_due" }), null);
  assert.equal(seatNeed({ entitlements: ent(1, false), seats: 1, editors: 1, channel: "none", status: "active" }), null);
  assert.equal(seatNeed({ entitlements: ent(null), seats: 0, editors: 9, channel: "none", status: "active" }), null);
});

// ---------------------------------------------------------------- 6. 流水备注
test("积分流水的备注：系统标识显示成中文名，平台管理员填的原因原样显示", async () => {
  const { ledgerNoteText } = await import("../src/features/billing/admin/parts.tsx");
  assert.equal(ledgerNoteText("trial"), "专业版试用");
  assert.equal(ledgerNoteText("offline_paid"), "对公转账到账");
  assert.equal(ledgerNoteText("open"), "");
  assert.equal(ledgerNoteText(null), "");
  assert.equal(ledgerNoteText("pack_10k"), "1 万积分");
  assert.equal(ledgerNoteText("pro → starter"), "专业版 → 入门版");
  assert.equal(ledgerNoteText("活动补偿：上周模型服务中断"), "活动补偿：上周模型服务中断");
});

// ---------------------------------------------------------------- §M.3 通读第 1 轮
test("金额：界面语言自己的货币用符号，别的货币写代码（日文里的人民币不再写成「￥799」）；美元一直是 $", async () => {
  const { formatMoney } = await import("../src/features/billing/format.ts");
  assert.equal(formatMoney(79_900, "CNY", "zh"), "¥799");
  assert.match(formatMoney(79_900, "CNY", "ja"), /^CNY\s799$/u);
  assert.equal(formatMoney(24_800, "JPY", "ja"), "￥24,800");
  assert.match(formatMoney(24_800, "JPY", "zh"), /^JPY\s24,800$/u);
  assert.equal(formatMoney(15_900, "USD", "zh"), "$159");
});

test("余额：试用积分从加购里单独算出来（试用送的不再写成「加购」）", async () => {
  const ctx = await ws("pro", { status: "trialing" });
  const C = await import("../server/billing/credits.ts");
  await C.grantCredits(ctx.workspaceId, { kind: "trial", credits: 2000, expiresAt: Date.now() + 14 * 86_400_000, reason: "trial", by: "system" });
  await C.grantCredits(ctx.workspaceId, { kind: "purchase", credits: 10_000, expiresAt: Date.now() + 365 * 86_400_000, reason: "pack_10k", by: "system" });
  const v = await C.balanceView(ctx.workspaceId);
  assert.equal(v.purchased, 12_000);
  assert.equal(v.trial, 2000);
});

test("「套餐与账单」积分一块：试用积分与加购分开写、写失效日；有一句积分大概够用多少的参考", async () => {
  const { BillingSections } = await import("../src/features/billing/BillingPage.tsx");
  const { CREDITS_REFERENCE } = await import("../src/features/billing/billingCopy.ts");
  const now = Date.UTC(2026, 9, 12);
  const sub: any = { plan: "pro", planVersion: "2026-10", status: "trialing", interval: "none", currency: "USD", region: "global", seats: 0, editors: 1, periodStart: now, periodEnd: null, trialEndsAt: now + 14 * 86_400_000, cancelAt: null, scheduled: null, channel: "none", paymentMethod: null, billingDetails: null, pastDueSince: null, overQuota: [], price: null, entitlements: { editorSeatsIncluded: 5, monthlyCredits: 40_000, extraEditors: true } };
  const overview: any = { subscription: sub, balance: { periodStart: now, periodEnd: now + 31 * 86_400_000, monthly: 0, included: 0, purchased: 11_995, trial: 1995, available: 11_995, overdraftLimit: 200, usedThisPeriod: 5, paused: null }, invoices: [], plans: [], packs: [], currency: "USD", currencies: ["USD"], payment: "card" };
  const noop = () => {};
  const html = renderToStaticMarkup(h(BillingSections, { overview, now, h: { primary: noop, cancel: noop, buyCredits: noop, manageMembers: noop, openPortal: noop, editDetails: noop, viewInvoice: noop } }));
  assert.match(html, /加购 10,000/);
  assert.match(html, /试用积分 1,995（2026-10-26 失效）/);
  assert.ok(html.includes(CREDITS_REFERENCE.slice(0, 12)));
});

// ---------------------------------------------------------------- §M.3 通读第 2 轮
test("换套餐的金额连额外编辑者席位一起算：入门版 $159 + 1 个额外席位 $35", async () => {
  const { planTotal } = await import("../src/features/billing/billingCopy.ts");
  const starter: any = { id: "starter", prices: { month: { base: 15_900, extraSeat: 3_500 }, year: { base: 154_800, extraSeat: 42_000 } } };
  assert.deepEqual(planTotal(starter, "month", 1), { total: 19_400, base: 15_900, seat: 3_500 });
  assert.deepEqual(planTotal(starter, "year", 0), { total: 154_800, base: 154_800, seat: null });
  assert.equal(planTotal({ ...starter, prices: {} }, "month", 0), null);
});

test("「套餐与账单」积分一块：用超的部分写出来，可用数和各档对得上", async () => {
  const { BillingSections } = await import("../src/features/billing/BillingPage.tsx");
  const now = Date.UTC(2026, 9, 12);
  const sub: any = { plan: "pro", planVersion: "2026-10", status: "active", interval: "month", currency: "USD", region: "global", seats: 5, editors: 1, periodStart: now, periodEnd: now + 31 * 86_400_000, trialEndsAt: null, cancelAt: null, scheduled: null, channel: "stripe", paymentMethod: null, billingDetails: null, pastDueSince: null, overQuota: [], price: { currency: "USD", base: 49_900, extraSeat: 3_500 }, entitlements: { editorSeatsIncluded: 5, monthlyCredits: 40_000, extraEditors: true } };
  const overview: any = { subscription: sub, balance: { periodStart: now, periodEnd: now + 31 * 86_400_000, monthly: 40_000, included: -258, purchased: 9995, trial: 0, available: 9737, overdraftLimit: 4000, usedThisPeriod: 40_258, paused: null }, invoices: [], plans: [], packs: [], currency: "USD", currencies: ["USD"], payment: "card", salesEmail: null };
  const noop = () => {};
  const html = renderToStaticMarkup(h(BillingSections, { overview, now, h: { primary: noop, cancel: noop, buyCredits: noop, manageMembers: noop, openPortal: noop, editDetails: noop, viewInvoice: noop } }));
  assert.match(html, /9,737/);
  assert.match(html, /上次积分不够时先借用了 258 积分（让正在进行的回答写完），已从现在的积分里补上/);
});
