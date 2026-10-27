// 对话式上手（docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md）：步骤状态机、身份分流、按角色挑问题与规则（纯函数）。
import test from "node:test";
import assert from "node:assert/strict";
import { advance, initialState, remaining, rolesFor, roleQuestions, todayRulePlan, trackOf, TRACK_STEPS, WRITE_STEPS, answerPlans, isOnboardingNote, validTime } from "../shared/onboarding.ts";

test("身份分流：所有者走 A（孵化 → 接数据 → 第一个答案 → 今天 → 邀请），编辑者 / 成员走 B（多一步界面微调），查看者只走 1、2、4", () => {
  assert.equal(trackOf("owner"), "owner");
  assert.equal(trackOf("editor"), "member");
  assert.equal(trackOf("member"), "member");
  assert.equal(trackOf("viewer"), "viewer");
  assert.deepEqual(TRACK_STEPS.owner, ["role", "hatch", "connect", "answer", "today", "invite"]);
  assert.deepEqual(TRACK_STEPS.member, ["role", "tune", "rules", "try", "needs"]);
  assert.deepEqual(TRACK_STEPS.viewer, ["role", "rules", "needs"]);
});

test("查看者那条线不出现任何写操作步骤（接数据、建规则、邀请），也没有要发起会话的「试一个」", () => {
  for (const s of TRACK_STEPS.viewer) assert.ok(!WRITE_STEPS.includes(s), s);
  assert.ok(!TRACK_STEPS.viewer.includes("try"));
  // 成员那条线也不碰配置
  for (const s of TRACK_STEPS.member) assert.ok(!WRITE_STEPS.includes(s), s);
});

test("状态机：一步步往下走；走完 current 为 null；rev 每步 +1", () => {
  let s = initialState("owner");
  assert.equal(s.current, "role");
  s = advance(s, "role", "done");
  assert.equal(s.current, "hatch");
  s = advance(s, "hatch", "done");
  assert.equal(s.current, "connect");
  s = advance(s, "connect", "done");
  assert.equal(s.current, "answer");
  s = advance(s, "answer", "done");
  s = advance(s, "today", "done");
  assert.equal(s.current, "invite");
  s = advance(s, "invite", "skipped");
  assert.equal(s.current, null);
  assert.deepEqual(s.done, ["role", "hatch", "connect", "answer", "today"]);
  assert.deepEqual(s.skipped, ["invite"]);
  assert.equal(s.rev, 6);
  assert.deepEqual(remaining(s), []);
});

test("只认当前这一步：重复点、点了别的步骤都不跳步（两个标签页同时点）", () => {
  const s = advance(initialState("member"), "role", "skipped");
  assert.equal(s.current, "tune");
  assert.equal(advance(s, "role", "done"), s, "已经过去的步骤再点：原样");
  assert.equal(advance(s, "try", "done"), s, "还没到的步骤：原样");
});

test("跳过与续做：跳过的步骤记下，后面照常；推进时清掉等待中的运行", () => {
  let s = initialState("owner");
  s = { ...s, current: "connect", done: ["role"], await: { kind: "connect", at: 1, platform: "meta" } };
  assert.deepEqual(remaining(s), ["connect", "answer", "today", "invite"]);
  s = advance(s, "connect", "skipped");
  assert.equal(s.await, null);
  assert.equal(s.current, "answer");
  assert.deepEqual(s.skipped, ["connect"]);
});

test("角色选项：所有者四个（含管团队），被邀请的人三个", () => {
  assert.deepEqual(rolesFor("owner"), ["ads", "ecommerce", "content", "lead"]);
  assert.deepEqual(rolesFor("member"), ["ads", "ecommerce", "content"]);
  assert.deepEqual(rolesFor("viewer"), ["ads", "ecommerce", "content"]);
});

test("按角色挑问题：只挑接好了的平台能答的；角色对应的平台没接时用别的；什么都没接时不编数", () => {
  assert.match(roleQuestions("ads", ["meta"])[0], /ROAS/);
  assert.match(roleQuestions("ecommerce", ["meta", "shopify"])[0], /卖了多少/);
  // 电商运营，只接了 Meta：用 Meta 的
  assert.ok(roleQuestions("ecommerce", ["meta"]).every((q) => !/卖|缺货|新客/.test(q)));
  // 管团队：每类各一个
  const lead = roleQuestions("lead", ["meta", "shopify", "ptengine"]);
  assert.equal(lead.length, 3);
  assert.ok(lead.some((q) => /ROAS/.test(q)) && lead.some((q) => /卖了多少/.test(q)) && lead.some((q) => /访问/.test(q)));
  assert.ok(roleQuestions(null, []).every((q) => !/上周|昨天/.test(q)), "没接数据：不问数");
});

test("第一个答案按角色挑指标：投放先看花费 / ROAS / 最拖后腿的活动（没有转化价值时换单次转化成本），电商先看销售额", () => {
  assert.deepEqual(answerPlans("ads")[0], { metrics: ["spend", "platform_roas"], needs: "platform_conversion_value", worst: { metric: "platform_roas", bad: "low", label: "ROAS" } });
  assert.deepEqual(answerPlans("ads")[1].metrics, ["spend", "platform_cpa"]);
  assert.deepEqual(answerPlans("ads")[1], { metrics: ["spend", "platform_cpa"], needs: "platform_conversions", worst: { metric: "platform_cpa", bad: "high", label: "单次转化成本" } });
  assert.deepEqual(answerPlans("ecommerce")[0].metrics, ["order_total", "orders", "aov"]);
  assert.deepEqual(answerPlans("content")[0].metrics[0], "site_visits");
});

test("「今天」默认规则：投放 → ROAS 低于 1.5 的活动；电商有库存指标 → 低库存；都没有 → 不建（只讲清楚）", () => {
  const both = new Set(["platform_roas", "low_stock_variants"]);
  assert.equal(todayRulePlan("ads", both)?.metric, "platform_roas");
  assert.equal(todayRulePlan("ecommerce", both)?.metric, "low_stock_variants");
  assert.equal(todayRulePlan("ecommerce", new Set(["platform_roas"]))?.metric, "platform_roas");
  assert.equal(todayRulePlan("content", new Set(["site_visits"])), null);
});

test("说明的结构核对与时间格式", () => {
  assert.ok(isOnboardingNote({ v: 1, step: "role", text: "你好" }));
  assert.ok(!isOnboardingNote({ step: "role" }));
  assert.ok(validTime("09:00") && validTime("23:59"));
  assert.ok(!validTime("24:00") && !validTime("9:00"));
});

test("编号跳过没出现的步骤（已有团队默认的所有者没有孵化这一步）；诞生记录没有编号", async () => {
  const { stepNumber } = await import("../src/features/onboarding/model.ts");
  const s = { ...initialState("owner"), na: ["hatch" as const] };
  assert.equal(stepNumber(s, "connect"), "②");
  assert.equal(stepNumber(initialState("owner"), "connect"), "③");
  assert.equal(stepNumber(s, "birth"), null);
});

test("查看者那条线没有孵化与界面微调；成员那条线不孵化", () => {
  assert.ok(!TRACK_STEPS.viewer.includes("hatch") && !TRACK_STEPS.viewer.includes("tune"));
  assert.ok(!TRACK_STEPS.member.includes("hatch"));
});
