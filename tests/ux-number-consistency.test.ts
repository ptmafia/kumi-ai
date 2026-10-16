// 数字一致（UX 北极星 ②，feat/ux-number-consistency）：走 Ptengine MCP（不经过本体）那一屏（kumi-research/ux-shots/10b-conv-website-tall.png，
// 3008 会话 session_8f2cdef08b124d4480a93d3996f7e233）卡片、表格、正文的数字对不上：完成下单率卡片 72%（引用的是人数）、正文 0.0098；
// 跳出率 67.6% / 47.6%（表格引用成了新用户率）/ 0.6763；时长「102,871 毫秒」；表格列名和数值错位（按日期分组时第 0 列是日期，下标全部错了一位）。
// 夹具 tests/fixtures/cards/ux-10b-session.json：这一轮的真实工具调用、结果与回答（非取数工具的结果只留开头）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { fieldMismatch, fieldProblems, fieldRefusal, fieldSemantic, idNamesOf, labelSemantic } from "../shared/cards/field-semantics.ts";
import { formatDuration } from "../shared/cards/duration.ts";
import { cardFactsOf, kpiDisplay, kpiTextMismatches } from "../shared/cards/card-text.ts";
import { cardValueReminder, isCountReminder } from "../shared/run-guard.ts";

type Step = { id: string; name: string; args: any; text: string; isError: boolean; details?: any };
const S = JSON.parse(readFileSync(new URL("./fixtures/cards/ux-10b-session.json", import.meta.url), "utf8")) as { user: string; steps: Step[]; flow: ({ text: string } | { call: string } | { user: string })[] };
const json = (t: string) => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  try {
    return JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
  } catch {
    return undefined;
  }
};
const lookup = (id: string): StepSource | undefined => {
  const s = S.steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text };
};
const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};
const cards = S.steps.filter((s) => s.name === "show_card");
const kpiCard = cards[0];
const tableCard = cards[1];

test("字段语义：从字段名认出量和形态（会话 / 用户 / 浏览 / 跳出 / 时长 / 转化；比率 / 平均 / 计数 / 时长）", () => {
  const f = (n: string) => {
    const x = fieldSemantic(n)!;
    return [[...x.concepts].sort(), [...x.kinds].sort()];
  };
  assert.deepEqual(f("avg_sessions_per_user"), [["session", "user"], ["avg"]]);
  assert.deepEqual(f("user_count"), [["user"], ["count"]]);
  assert.deepEqual(f("bounce_rate"), [["bounce"], ["rate"]]);
  assert.deepEqual(f("avg_session_duration"), [["duration", "session"], ["avg", "duration"]]);
  assert.deepEqual(f("goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count"), [["conversion"], ["count"]]);
  assert.deepEqual(f("bounceRate"), [["bounce"], ["rate"]]);
  assert.equal(fieldSemantic("date"), null);
  assert.equal(fieldSemantic("value"), null);
  // 列名
  assert.equal(fieldMismatch(labelSemantic("独立用户")!, fieldSemantic("avg_sessions_per_user")!), "「独立用户」是人数 / 次数，引用的字段 avg_sessions_per_user 是平均值");
  assert.match(fieldMismatch(labelSemantic("跳出率")!, fieldSemantic("new_user_rate")!)!, /说的是跳出/);
  assert.match(fieldMismatch(labelSemantic("平均会话 PV")!, fieldSemantic("avg_session_duration")!)!, /说的是浏览量/);
  assert.match(fieldMismatch(labelSemantic("完成下单率")!, fieldSemantic("goal_x_count")!)!, /是比率，引用的字段 goal_x_count 是人数/);
  // 对得上的
  for (const [l, f2] of [["会话数", "sessions"], ["独立用户", "user_count"], ["页面浏览量 PV", "page_view_count"], ["跳出率", "bounce_rate"], ["平均会话时长", "avg_session_duration"], ["平均会话 PV", "avg_session_pageview"], ["新访客占比", "new_user_rate"], ["点击率", "ctr"], ["花费", "spend"], ["Sessions", "visits"], ["セッション数", "sessions"]])
    assert.equal(fieldMismatch(labelSemantic(l)!, fieldSemantic(f2)!), null, `${l} ↔ ${f2}`);
  // 认不出的列名不判
  assert.equal(labelSemantic("ROAS"), null);
});

test("表头和单元格对齐：10b 的指标卡「完成下单率」引用了人数（goal_…_count）——当场退回，建议改引用同一目标的 rate 字段", () => {
  const ps = fieldProblems(spec(kpiCard.args), lookup);
  assert.deepEqual(ps.map((p) => p.label), ["完成下单率"]);
  assert.match(ps[0].reason, /是比率，引用的字段 goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count 是人数 \/ 次数/);
  // 不知道目标名字时：列出这次结果里所有比率形态的转化字段，让模型按名字挑
  assert.equal(ps[0].candidates.length, 4);
  assert.ok(ps[0].candidates.every((c) => /_rate）$/.test(c)));
  // 知道目标名字（同一轮取过转化目标列表）：字段名后标上名字
  const names = idNamesOf([{ goals: [{ goal_id: "7ccdba04-0ca2-4711-92a2-4b9272aea1b9", name: "checkout_started" }, { goal_id: "8300327a-6244-4462-8335-c0abcebce448", name: "Checkout_completed_GMV" }, { goal_id: "3941887a-ec17-4dc5-919e-777a2dd2ad0b", name: "checkout_completed" }] }]);
  const pn = fieldProblems(spec(kpiCard.args), lookup, names);
  assert.match(pn[0].reason, /goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count（checkout_started） 是人数/);
  assert.ok(pn[0].candidates.some((c) => /#\/rows\/0\/14（goal_3941887a-ec17-4dc5-919e-777a2dd2ad0b_rate（checkout_completed））/.test(c)), pn[0].candidates.join(' | '));
  assert.match(fieldRefusal(ps), /按结果里 columns 的顺序重新数下标/);
});

test("表头和单元格对齐：10b 的近 7 天表格按日期分组、下标全错一位——独立用户 / PV / 跳出率 / 平均会话 PV 四列都退回，会话数那列对得上", () => {
  const ps = fieldProblems(spec(tableCard.args), lookup);
  assert.deepEqual(ps.map((p) => p.label).sort(), ["PV", "独立用户", "平均会话 PV", "跳出率"].sort());
  // 改对下标后通过
  const fixed = structuredClone(tableCard.args);
  fixed.data.rows.map = { date: "/0", sessions: "/1", bounce: "/3", pv_per_session: "/5", user_count: "/7", pv: "/8" };
  assert.deepEqual(fieldProblems(spec(fixed), lookup), []);
});

test("按字段语义格式化：比率字段没写单位 → 百分比；单位写了毫秒 → 显示「1 分 43 秒」", () => {
  const k = structuredClone(kpiCard.args);
  // 完成下单率改引用 rate 字段、去掉单位：按字段名补成百分比
  k.data.items[5].value = { $ref: k.data.items[5].value.$ref.replace(/\/17$/, "/14") };
  delete k.data.items[5].unit;
  const { card } = resolveCard(spec(k), lookup);
  const items = (card.data as any).items;
  assert.equal(items[5].unit, "percent");
  assert.equal(items[5].value, 0.0098);
  assert.equal(items[4].unit, "毫秒");
  assert.equal(formatDuration(items[4].value, "ms", "zh"), "1 分 43 秒");
  assert.equal(formatDuration(102871.4363, "ms", "en"), "1m 43s");
  assert.equal(formatDuration(102871.4363, "ms", "ja"), "1分43秒");
  assert.equal(formatDuration(3725, "s", "zh"), "1 小时 2 分");
  assert.equal(formatDuration(8.26, "s", "zh"), "8.3 秒");
  assert.equal(kpiDisplay(0.0098, "percent", "zh"), "0.98%");
  assert.equal(kpiDisplay(0.6763, "percent", "zh"), "67.6%");
  // 表格：改对下标后「跳出率」列已经写成百分比；没写单位的数字列引用 rate 字段 → 百分比
  const t = structuredClone(tableCard.args);
  t.data.rows.map = { date: "/0", sessions: "/1", bounce: "/3", pv_per_session: "/5", user_count: "/7", pv: "/8" };
  t.data.columns.find((c: any) => c.key === "bounce").type = "number";
  const r = resolveCard(spec(t), lookup).card.data as any;
  assert.equal(r.columns.find((c: any) => c.key === "bounce").type, "percent");
  assert.equal(r.columns.find((c: any) => c.key === "sessions").type, "number");
});

test("正文和指标卡一致：同一个量在正文里写成另一个数（完成下单率 0.0098 对卡片 72%）或另一种写法（跳出率 0.6763 对卡片 67.6%）——补一轮重写，逐项写明", () => {
  const answer = S.flow.filter((f): f is { text: string } => "text" in f).at(-1)!.text;
  const facts = cardFactsOf(kpiCard.details.card, kpiCard.details.verification?.unverified ?? []);
  assert.ok(facts?.kpis?.length);
  const bad = kpiTextMismatches(answer, [facts!]);
  assert.deepEqual(bad.map((b) => [b.label, b.text, b.kind]), [["跳出率", "0.6763", "format"], ["完成下单率", "0.0098", "value"]]);
  // 卡片改对后（0.98%），正文的 0.0098 是写法不一致
  const fixed = { ...facts!, kpis: facts!.kpis!.map((k) => (k.label === "完成下单率" ? { ...k, value: 0.0098 } : k)) };
  assert.deepEqual(kpiTextMismatches(answer, [fixed]).map((b) => [b.label, b.kind]), [["跳出率", "format"], ["完成下单率", "format"]]);
  const reminder = cardValueReminder("zh", kpiTextMismatches(answer, [fixed]).map((x) => ({ label: x.label, card: kpiDisplay(x.card, x.unit, "zh"), text: x.text })));
  assert.match(reminder, /「跳出率」卡片上是 67\.6%，正文写的是 0\.6763；「完成下单率」卡片上是 0\.98%，正文写的是 0\.0098/);
  assert.ok(isCountReminder(reminder), "提醒本身不算出处");
  // 写对了：百分比、分秒、和卡片同一个数
  assert.deepEqual(kpiTextMismatches("今天跳出率 67.6%，平均会话时长 1 分 43 秒，完成下单率 0.98%，会话 21,901 次。", [fixed]), []);
  // 比较的说法、百分点不看
  assert.deepEqual(kpiTextMismatches("跳出率比昨天下降了 2.1 个百分点。", [fixed]), []);
});
