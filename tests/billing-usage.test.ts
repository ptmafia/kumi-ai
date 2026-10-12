/**
 * 计费 B8「用量」（计划 B8；设计 7.2）：GET /api/usage 按来源 / 成员 / Agent / 模型汇总，GET /api/usage/export.csv 导出明细。
 *   - 四种分组的合计相等；自带 Key 按所选维度拆开（不扣积分，走查 12 N3）、平台托管沙箱一行「执行服务（分钟）」；
 *   - 内部套餐（权益 monthlyCredits = null）不限额度，与余额行的透支额度无关（走查 12 N2）；
 *   - 成员 / 查看者只看到自己、by=member 被拒；编辑者、所有者看整个工作空间；
 *   - 时间范围按积分周期切（左闭右开）；近 30 天；
 *   - runOutAt 按近 7 天的日均速度估算（够用到周期结束为 null，不限额为 null，已用完 = now）；
 *   - CSV 列、转义（逗号、引号、公式前缀）、毫积分写成三位小数；导出上限（10 万行，超出最后一行提示缩小范围）。
 * 测试时钟：每个用例给 now，不等真实时间。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { insertRow, seedUser, seedWorkspace, setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";
import type { PlanId } from "../shared/billing/types.ts";

let U: typeof import("../server/billing/usage.ts");
let C: typeof import("../server/billing/credits.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let app: Awaited<ReturnType<typeof import("./helpers/scripted-model.ts").startApp>>;

before(async () => {
  await setupTestDb("billing-usage");
  // 先建初始账号（startApp 走 /auth/setup），再种别的工作空间
  app = await (await import("./helpers/scripted-model.ts")).startApp();
  U = await import("../server/billing/usage.ts");
  C = await import("../server/billing/credits.ts");
  S = await import("../server/billing/subscriptions.ts");
});
after(async () => {
  await app.close();
  await teardownTestDb();
});

const M = 1000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 11, 3, 0, 0);
const NEXT = Date.UTC(2026, 10, 11, 3, 0, 0);
const PREV = Date.UTC(2026, 8, 11, 3, 0, 0);
const NOW = T0 + 10 * DAY;

let seq = 0;
/** 一个工作空间：所有者 + 编辑者 / 成员 / 查看者各一，订阅从 T0 起（入门版 10,000 积分 / 月） */
async function ws(plan: PlanId = "starter", periodStart = PREV) {
  const n = ++seq;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_us_${n}`, userId: `u_us_o${n}`, createdAt: periodStart - 30 * DAY });
  const people: Record<"editor" | "member" | "viewer", Context> = {} as never;
  for (const role of ["editor", "member", "viewer"] as const) {
    const userId = `u_us_${role[0]}${n}`;
    await seedUser(userId);
    await insertRow("memberships", { workspaceId: ctx.workspaceId, userId, role, ruleMail: 1 });
    people[role] = { workspaceId: ctx.workspaceId, userId, role };
  }
  await insertRow("billing_subscriptions", {
    id: `bsub_us_${n}`, workspaceId: ctx.workspaceId, plan, planVersion: "2026-10", status: "active", interval: plan === "internal" || plan === "free" ? "none" : "month",
    currency: "CNY", region: "global", seats: 0, price: null, overrides: null, periodStart, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null,
    channel: "none", customerRef: null, subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: periodStart, updatedAt: periodStart,
  });
  S.invalidateEntitlements(ctx.workspaceId);
  return { owner: ctx, ...people };
}

let ev = 0;
type Ev = { at?: number; userId: string; source?: string; agentId?: string | null; model?: string | null; managed?: boolean; kind?: "model" | "sandbox"; credits?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; minutes?: number; runId?: string | null };
async function event(workspaceId: string, e: Ev) {
  const sandbox = e.kind === "sandbox";
  await insertRow("usage_events", {
    id: `ue_us_${String(++ev).padStart(6, "0")}`, workspaceId, at: e.at ?? NOW - DAY, userId: e.userId, source: sandbox ? "sandbox" : (e.source ?? "conversation"), sourceRef: null,
    runId: e.runId ?? null, agentId: e.agentId ?? null, kind: sandbox ? "sandbox" : "model", providerId: sandbox ? null : "p1", model: sandbox ? null : (e.model ?? "deepseek-flash"),
    managed: sandbox || e.managed !== false ? 1 : 0, inputTokens: e.input ?? 0, cacheReadTokens: e.cacheRead ?? 0, cacheWriteTokens: e.cacheWrite ?? 0, outputTokens: e.output ?? 0,
    minutes: e.minutes ?? 0, costMicros: 0, credits: e.credits ?? 0,
  });
}
async function agent(workspaceId: string, id: string, name: string, ownerId: string) {
  await insertRow("assets", { id, workspaceId, kind: "agent", locatorId: null, parentId: null, name, description: "", ownerId, visibility: "workspace", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: ownerId, updatedBy: ownerId, createdAt: T0, updatedAt: T0, deletedAt: null });
}

const report = (ctx: Context, by: "source" | "member" | "agent" | "model", range: "period" | "last_period" | "30d" = "period", now = NOW) =>
  U.usageReport(ctx, { range, by, locale: "zh", now });

/** 一组典型用量：两位成员、两个 Agent、两个 Kumi 模型、一次自带 Key、一段沙箱 */
async function typical(w: Awaited<ReturnType<typeof ws>>) {
  const id = w.owner.workspaceId;
  await agent(id, `ag_a_${id}`, "投放分析", w.owner.userId);
  await agent(id, `ag_b_${id}`, "周报", w.owner.userId);
  await event(id, { userId: w.owner.userId, agentId: `ag_a_${id}`, credits: 12_345, input: 1000, output: 200, cacheRead: 300, cacheWrite: 50 });
  await event(id, { userId: w.member.userId, agentId: `ag_b_${id}`, model: "qwen-flash", credits: 4_001, input: 400, output: 80 });
  await event(id, { userId: w.member.userId, source: "title", agentId: null, credits: 99, input: 30, output: 4 });
  await event(id, { userId: w.editor.userId, agentId: `ag_a_${id}`, managed: false, model: "gpt-own", credits: 0, input: 5000, output: 500 });
  await event(id, { userId: w.member.userId, kind: "sandbox", minutes: 5, credits: 5 * M });
}

test("四种分组的合计相等；自带 Key 按所选维度拆开（不扣积分）、沙箱一行「执行服务（分钟）」；按积分从高到低", async () => {
  const w = await ws();
  await typical(w);
  const totals: number[] = [];
  for (const by of ["source", "member", "agent", "model"] as const) {
    const r = await report(w.owner, by);
    assert.equal(r.scope, "workspace");
    assert.equal(r.by, by);
    assert.equal(r.total, r.rows.reduce((s, x) => s + x.credits, 0), by);
    totals.push(r.total);
    assert.ok(!r.rows.some((x) => x.key === "byok"), `${by}：自带 Key 不再合成一行`);
    // 每种分组的 tokens 合计相等（自带 Key 的 5,500 tokens 也拆进去了）
    assert.equal(r.rows.reduce((s, x) => s + x.inputTokens + x.cacheReadTokens + x.cacheWriteTokens + x.outputTokens, 0), 1550 + 480 + 34 + 5500, by);
    assert.equal(r.rows.reduce((s, x) => s + x.calls, 0), 4, `${by}：模型请求 4 次`);
    const sandbox = r.rows.find((x) => x.key === "sandbox")!;
    assert.equal(sandbox.label, "执行服务（分钟）");
    assert.equal(sandbox.minutes, 5);
    assert.equal(sandbox.credits, 5 * M);
    assert.equal(sandbox.byok, false);
    const credits = r.rows.map((x) => x.credits);
    assert.deepEqual(credits, [...credits].sort((a, b) => b - a), `${by} 按积分降序`);
  }
  assert.deepEqual(totals, [21_445, 21_445, 21_445, 21_445]);
  const bySource = await report(w.owner, "source");
  assert.deepEqual(bySource.rows.map((x) => [x.key, x.label, x.credits, x.byok]), [["conversation", "会话", 16_346, false], ["sandbox", "执行服务（分钟）", 5000, false], ["title", "会话标题", 99, false]]);
  // tokens 口径同 runs / CSV：输入不含缓存，缓存命中、写入单列
  const conv = bySource.rows[0];
  assert.equal(conv.inputTokens, 1000 + 400 + 5000);
  assert.equal(conv.cacheWriteTokens, 50);
  assert.equal(conv.cacheReadTokens, 300);
  assert.equal(conv.calls, 3);
  const byAgent = await report(w.owner, "agent");
  assert.deepEqual(byAgent.rows.map((x) => x.label), ["投放分析", "执行服务（分钟）", "周报", "不属于某个 Agent"]);
  assert.equal(byAgent.rows[0].credits, 12_345, "混用时积分只算 Kumi 模型的");
  assert.equal(byAgent.rows[0].inputTokens, 6000, "混用时 tokens 两种都算");
  const byModel = await report(w.owner, "model");
  assert.ok(byModel.rows.some((x) => x.key === "deepseek-flash" && x.label !== "deepseek-flash"), "Kumi 模型显示目录里的名字");
  const own = byModel.rows.at(-1)!;
  assert.deepEqual([own.key, own.label, own.credits, own.byok, own.inputTokens, own.outputTokens, own.calls], ["gpt-own", "gpt-own", 0, true, 5000, 500, 1]);
  const byMember = await report(w.owner, "member");
  assert.deepEqual(byMember.rows.map((x) => [x.key, x.byok]), [[w.owner.userId, false], ["sandbox", false], [w.member.userId, false], [w.editor.userId, true]]);
});

test("走查 12 N3：全部走自带 Key 的工作空间——四种分组各自拆开，「按来源」看得到自动规则、改前改后对比、改进建议；积分 0、合计不变", async () => {
  const w = await ws();
  const id = w.owner.workspaceId;
  await agent(id, `ag_x_${id}`, "会员分析", w.owner.userId);
  await agent(id, `ag_y_${id}`, "活动复盘", w.owner.userId);
  const own = { managed: false, model: "claude-sonnet-4-5", credits: 0 } as const;
  await event(id, { ...own, userId: w.owner.userId, agentId: `ag_x_${id}`, input: 14, cacheRead: 28_000, cacheWrite: 600, output: 120 });
  await event(id, { ...own, userId: w.owner.userId, agentId: `ag_x_${id}`, source: "rule", input: 20, cacheRead: 9000, output: 80 });
  await event(id, { ...own, userId: w.editor.userId, agentId: `ag_y_${id}`, source: "compare", input: 300, output: 40 });
  await event(id, { ...own, userId: w.editor.userId, agentId: null, source: "gap", model: "gpt-4.1", input: 500, output: 60 });
  await event(id, { userId: w.owner.userId, kind: "sandbox", minutes: 54, credits: 54 * M });
  const sets: string[][] = [];
  for (const by of ["source", "member", "agent", "model"] as const) {
    const r = await report(w.owner, by);
    assert.equal(r.total, 54 * M, `${by}：合计积分只有执行服务`);
    assert.ok(r.rows.length >= 3, `${by}：不止「执行服务」「自带 Key」两行：${JSON.stringify(r.rows.map((x) => x.label))}`);
    for (const x of r.rows) if (x.key !== "sandbox") assert.equal(x.byok, true, `${by}/${x.label}`);
    sets.push(r.rows.map((x) => x.label));
  }
  assert.equal(new Set(sets.map((x) => JSON.stringify(x))).size, 4, "四种分组内容各不相同");
  const bySource = await report(w.owner, "source");
  assert.deepEqual(new Set(bySource.rows.map((x) => x.label)), new Set(["执行服务（分钟）", "会话", "自动规则", "变更前后对比", "整理没对上的叫法"]));
  const conv = bySource.rows.find((x) => x.key === "conversation")!;
  assert.deepEqual([conv.inputTokens, conv.cacheReadTokens, conv.cacheWriteTokens, conv.outputTokens, conv.calls], [14, 28_000, 600, 120, 1]);
  const byAgent = await report(w.owner, "agent");
  assert.deepEqual(byAgent.rows.map((x) => [x.label, x.calls]), [["执行服务（分钟）", 0], ["会员分析", 2], ["不属于某个 Agent", 1], ["活动复盘", 1]], "积分相同按 tokens 从多到少");
  // CSV 与页面一致：明细按来源加起来等于「按来源」每一行的 tokens 与积分
  const lines = (await csvOf(w.owner)).slice(1).trimEnd().split("\r\n").slice(1).map((l) => l.split(","));
  const agg = new Map<string, { tokens: number; credits: number; n: number }>();
  for (const c of lines) {
    const a = agg.get(c[2]) ?? { tokens: 0, credits: 0, n: 0 };
    a.tokens += Number(c[6]) + Number(c[7]) + Number(c[8]) + Number(c[9]);
    a.credits += Math.round(Number(c[11]) * M);
    a.n += c[2] === "执行服务（分钟）" ? 0 : 1;
    agg.set(c[2], a);
  }
  for (const x of bySource.rows) assert.deepEqual(agg.get(x.label), { tokens: x.inputTokens + x.cacheReadTokens + x.cacheWriteTokens + x.outputTokens, credits: x.credits, n: x.calls }, x.label);
});

test("走查 12 N2：内部套餐（新建时余额行的透支额度记 0）——用量页不限额度、不估用完；balanceView 也标不限", async () => {
  const w = await ws("internal");
  const id = w.owner.workspaceId;
  // 与 createInitialSubscription 建的内部工作空间一样：monthly / included / overdraftLimit 都是 0
  await insertRow("credit_balances", { workspaceId: id, periodStart: T0, periodEnd: NEXT, monthly: 0, included: 0, purchased: 0, overdraftLimit: 0, usedThisPeriod: 54 * M, notified: "{}", pausedAt: null, pausedReason: null, version: 1, updatedAt: T0 });
  await event(id, { userId: w.owner.userId, kind: "sandbox", minutes: 54, credits: 54 * M });
  const r = await report(w.owner, "source");
  assert.equal(r.balance.unlimited, true);
  assert.equal(r.balance.used, 54 * M);
  assert.equal(r.runOutAt, null);
  assert.equal(await U.estimateRunOut(id, NOW), null);
  assert.equal((await C.balanceView(id, NOW)).unlimited, true);
  // 付费套餐：unlimited = false
  const paid = await ws();
  assert.equal((await report(paid.owner, "source")).balance.unlimited, false);
  assert.equal((await C.balanceView(paid.owner.workspaceId, NOW)).unlimited, false);
});

test("成员、查看者只看到自己，按成员查看被拒；编辑者看整个工作空间", async () => {
  const w = await ws();
  await typical(w);
  const mine = await report(w.member, "source");
  assert.equal(mine.scope, "self");
  assert.equal(mine.total, 4_001 + 99 + 5 * M);
  assert.ok(!mine.rows.some((x) => x.byok), "自带 Key 那次是编辑者的");
  assert.equal(mine.rows.reduce((s, x) => s + x.inputTokens, 0), 400 + 30, "自带 Key 那次的 tokens 也不算进成员自己的");
  await assert.rejects(report(w.member, "member"), (e: any) => e.status === 403);
  await assert.rejects(report(w.viewer, "member"), (e: any) => e.status === 403);
  const viewer = await report(w.viewer, "agent");
  assert.equal(viewer.total, 0);
  assert.deepEqual(viewer.rows, []);
  const editor = await report(w.editor, "member");
  assert.equal(editor.scope, "workspace");
  assert.equal(editor.total, 21_445);
});

test("时间范围按积分周期切（左闭右开）：本周期 / 上周期 / 近 30 天", async () => {
  const w = await ws("starter", PREV);
  const id = w.owner.workspaceId;
  const u = w.owner.userId;
  await event(id, { userId: u, at: T0, credits: 1 }); // 本周期第一毫秒
  await event(id, { userId: u, at: T0 - 1, credits: 10 }); // 上周期最后一毫秒
  await event(id, { userId: u, at: PREV, credits: 100 }); // 上周期第一毫秒
  await event(id, { userId: u, at: PREV - 1, credits: 1000 }); // 更早
  await event(id, { userId: u, at: NEXT, credits: 10_000 }); // 下周期（不算）
  const cur = await report(w.owner, "source", "period");
  assert.deepEqual(cur.range, { from: T0, to: NEXT });
  assert.equal(cur.total, 1);
  const last = await report(w.owner, "source", "last_period");
  assert.deepEqual(last.range, { from: PREV, to: T0 });
  assert.equal(last.total, 110);
  const d30 = await report(w.owner, "source", "30d");
  assert.deepEqual(d30.range, { from: NOW - 30 * DAY, to: NOW });
  assert.equal(d30.total, 1 + 10); // NOW − 30 天 = 9 月 21 日：PREV（9 月 11 日）那笔不在里面
  assert.equal(cur.balance.periodStart, T0);
  assert.equal(cur.balance.periodEnd, NEXT);
});

test("runOutAt：按近 7 天日均估算；够用到周期结束、没在用、不限额时为 null；已用完 = now", async () => {
  // 近 7 天用了 700 积分（100 / 天），余额 10,000 − 700 = 9,300：够用到周期结束 → null
  const a = await ws();
  for (let i = 0; i < 7; i++) await event(a.owner.workspaceId, { userId: a.owner.userId, at: NOW - (i + 0.5) * DAY, credits: 100 * M });
  await C.deduct(a.owner.workspaceId, 700 * M, { usageEventId: "ue_x_a", now: NOW - DAY });
  assert.equal(await U.estimateRunOut(a.owner.workspaceId, NOW), null);
  // 再扣到只剩 300 积分：3 天后用完
  await C.deduct(a.owner.workspaceId, 9000 * M, { usageEventId: "ue_x_b", now: NOW - DAY });
  assert.equal(await U.estimateRunOut(a.owner.workspaceId, NOW), NOW + 3 * DAY);
  const r = await report(a.owner, "source");
  assert.equal(r.runOutAt, NOW + 3 * DAY);
  assert.equal(r.balance.used, 9700 * M);
  assert.equal(r.balance.total, 10_000 * M);
  assert.equal(r.balance.unlimited, false);
  // 7 天之前的用量不算速度
  const b = await ws();
  await event(b.owner.workspaceId, { userId: b.owner.userId, at: NOW - 8 * DAY, credits: 5000 * M });
  await C.deduct(b.owner.workspaceId, 9900 * M, { usageEventId: "ue_x_c", now: NOW - 8 * DAY });
  assert.equal(await U.estimateRunOut(b.owner.workspaceId, NOW), null);
  // 已用完
  await C.deduct(b.owner.workspaceId, 200 * M, { usageEventId: "ue_x_d", now: NOW - DAY });
  assert.equal(await U.estimateRunOut(b.owner.workspaceId, NOW), NOW);
  // 不限额（内部套餐）
  const c = await ws("internal");
  await event(c.owner.workspaceId, { userId: c.owner.userId, at: NOW - DAY, credits: 999_999 * M });
  assert.equal(await U.estimateRunOut(c.owner.workspaceId, NOW), null);
  assert.equal((await report(c.owner, "source")).balance.unlimited, true);
});

const csvOf = async (ctx: Context, o: { max?: number; range?: "period" | "last_period" | "30d" } = {}) => {
  let s = "";
  for await (const c of U.usageCsv(ctx, { range: o.range ?? "period", locale: "zh", tz: "UTC", now: NOW, ...(o.max ? { max: o.max } : {}) })) s += c;
  return s;
};

test("CSV：BOM、表头、按时间从新到旧、逗号引号转义、公式前缀、积分三位小数；成员只导出自己的", async () => {
  const w = await ws();
  const id = w.owner.workspaceId;
  await agent(id, `ag_csv_${id}`, '=周报, "本周"', w.owner.userId);
  await event(id, { userId: w.owner.userId, at: NOW - 2 * DAY, agentId: `ag_csv_${id}`, credits: 1234, input: 10, output: 2, cacheRead: 3, cacheWrite: 4, runId: "run_1" });
  await event(id, { userId: w.member.userId, at: NOW - DAY, kind: "sandbox", minutes: 5, credits: 5 * M });
  await event(id, { userId: w.editor.userId, at: NOW - 3 * DAY, managed: false, model: "gpt-own", input: 7 });
  const csv = await csvOf(w.owner);
  assert.ok(csv.startsWith("﻿"));
  const lines = csv.slice(1).trimEnd().split("\r\n");
  assert.equal(lines[0], "时间,成员,来源,Agent,模型,自带 API Key,输入 tokens,缓存命中 tokens,缓存写入 tokens,输出 tokens,执行服务（分钟）,积分,运行 ID");
  assert.equal(lines.length, 4);
  assert.match(lines[1], /^2026\/10\/20 03:00:00,u_us_m\d+,执行服务（分钟）,,,,0,0,0,0,5,5\.000,$/);
  assert.equal(lines[2], `2026/10/19 03:00:00,${w.owner.userId},会话,"'=周报, ""本周""",DeepSeek Flash,否,10,3,4,2,0,1.234,run_1`);
  assert.match(lines[3], /,gpt-own,是,7,0,0,0,0,0\.000,$/);
  const mine = (await csvOf(w.member)).slice(1).trimEnd().split("\r\n");
  assert.equal(mine.length, 2);
  assert.match(mine[1], /执行服务（分钟）/);
});

test("导出上限：超出时只写前 N 行（最新的），最后一行提示缩小范围；默认上限 10 万行", async () => {
  assert.equal(U.USAGE_EXPORT_MAX, 100_000);
  const w = await ws();
  for (let i = 0; i < 7; i++) await event(w.owner.workspaceId, { userId: w.owner.userId, at: NOW - (i + 1) * 3_600_000, credits: i });
  const lines = (await csvOf(w.owner, { max: 5 })).slice(1).trimEnd().split("\r\n");
  assert.equal(lines.length, 1 + 5 + 1);
  assert.match(lines[1], /,0\.000,$/);
  assert.match(lines[5], /,0\.004,$/);
  assert.equal(lines[6], "已达到导出上限 5 行，请缩小时间范围后再导出");
  // 刚好 N 行：不写提示
  const exact = (await csvOf(w.owner, { max: 7 })).slice(1).trimEnd().split("\r\n");
  assert.equal(exact.length, 1 + 7);
});

test("分组很多（60 个 Agent）：全部返回、按积分降序；超过上限时尾部合成「其余 N 项」", async () => {
  const w = await ws();
  const id = w.owner.workspaceId;
  for (let i = 0; i < 60; i++) {
    await agent(id, `ag_many_${i}_${id}`, `Agent ${i}`, w.owner.userId);
    await event(id, { userId: w.owner.userId, agentId: `ag_many_${i}_${id}`, credits: (i + 1) * M });
  }
  const r = await report(w.owner, "agent");
  assert.equal(r.rows.length, 60);
  assert.equal(r.rows[0].label, "Agent 59");
  assert.equal(r.rows[59].label, "Agent 0");
  assert.equal(r.total, ((60 * 61) / 2) * M);
  assert.ok(U.MAX_ROWS >= 100, "上限只是保护，40+ 类型 / Agent 的正常规模不会触发");
});

test("HTTP：GET /api/usage 与 export.csv；成员 by=member 403；参数不对 400", async () => {
  {
    const r = await app.request("/usage?range=period&by=agent");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.by, "agent");
    assert.equal(r.body.scope, "workspace");
    assert.ok(Array.isArray(r.body.rows));
    assert.equal(typeof r.body.balance.total, "number");
    assert.equal((await app.request("/usage?range=year")).status, 400);
    assert.equal((await app.request("/usage?by=team")).status, 400);
    const member = await app.addMember("member");
    assert.equal((await app.request("/usage?by=member", "GET", undefined, member)).status, 403);
    const own = await app.request("/usage?by=model", "GET", undefined, member);
    assert.equal(own.status, 200, own.text);
    assert.equal(own.body.scope, "self");
    const csv = await app.request("/usage/export.csv?range=30d&tz=Asia/Tokyo", "GET", undefined, member);
    assert.equal(csv.status, 200);
    assert.ok(csv.text.replace(/^\ufeff/, "").startsWith("时间,成员,来源"), csv.text.slice(0, 40));
  }
});
