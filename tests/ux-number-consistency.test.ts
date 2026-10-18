// 数字一致（UX 北极星 ②，feat/ux-number-consistency）：走 Ptengine MCP（不经过本体）那一屏（kumi-research/ux-shots/10b-conv-website-tall.png，
// 3008 会话 session_8f2cdef08b124d4480a93d3996f7e233）卡片、表格、正文的数字对不上：完成下单率卡片 72%（引用的是人数）、正文 0.0098；
// 跳出率 67.6% / 47.6%（表格引用成了新用户率）/ 0.6763；时长「102,871 毫秒」；表格列名和数值错位（按日期分组时第 0 列是日期，下标全部错了一位）。
// 夹具 tests/fixtures/cards/ux-10b-session.json：这一轮的真实工具调用、结果与回答（非取数工具的结果只留开头）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { fieldProblems, fieldSemantic, idNamesOf } from "../shared/cards/field-semantics.ts";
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

test("字段形态：从接口字段名认出形态（比率 / 平均 / 计数 / 时长）；列名不再参与判断", () => {
  const f = (n: string) => [...fieldSemantic(n)!.kinds].sort();
  assert.deepEqual(f("avg_sessions_per_user"), ["avg"]);
  assert.deepEqual(f("user_count"), ["count"]);
  assert.deepEqual(f("bounce_rate"), ["rate"]);
  assert.deepEqual(f("avg_session_duration"), ["avg", "duration"]);
  assert.deepEqual(f("goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count"), ["count"]);
  assert.deepEqual(f("bounceRate"), ["rate"]);
  assert.equal(fieldSemantic("date"), null);
  assert.equal(fieldSemantic("value"), null);
});

const KPI_FIELDS = ["sessions", "user_count", "page_view_count", "bounce_rate", "avg_session_duration", "goal_3941887a-ec17-4dc5-919e-777a2dd2ad0b_rate"];
const withFields = (args: any, fields: string[]) => {
  const a = structuredClone(args);
  a.data.items.forEach((it: any, i: number) => (it.field = fields[i]));
  return a;
};

test("指标卡按下标引用接口结果、没声明 field：不要求声明；服务端按引用补上字段名；按百分比显示却引用人数字段照样退回（语言无关设计 WP5 #27）", async () => {
  const { inferFields } = await import("../shared/cards/field-semantics.ts");
  const ps = fieldProblems(spec(kpiCard.args), lookup);
  assert.deepEqual(ps.map((p) => [p.detail!.label, p.code]), [["完成下单率", "mismatch"]]);
  const filled = inferFields(spec(kpiCard.args) as any, lookup) as any;
  assert.deepEqual(filled.data.items.map((i: any) => i.field), ["sessions", "user_count", "page_view_count", "bounce_rate", "avg_session_duration", "goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count"]);
});

test("表头和单元格对齐：10b 的指标卡「完成下单率」声明了 checkout_completed 的 rate、引用的却是另一个目标的人数（下标 17）——当场退回，写明声明的字段在哪个下标", () => {
  const ps = fieldProblems(spec(withFields(kpiCard.args, KPI_FIELDS)), lookup);
  assert.deepEqual(ps.map((p) => p.detail!.label), ["完成下单率"]);
  assert.equal(ps[0].code, "mismatch");
  assert.equal(ps[0].detail!.fix, "call_01a13e969a0a754da0872e6b#/rows/0/14");
  // 知道目标名字（同一轮取过转化目标列表）：字段名后标上名字
  const names = idNamesOf([{ goals: [{ goal_id: "7ccdba04-0ca2-4711-92a2-4b9272aea1b9", name: "checkout_started" }, { goal_id: "3941887a-ec17-4dc5-919e-777a2dd2ad0b", name: "checkout_completed" }] }]);
  const pn = fieldProblems(spec(withFields(kpiCard.args, KPI_FIELDS)), lookup, names);
  assert.match(pn[0].hint, /goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count \(checkout_started\)/);
  // 声明的就是它引用的人数字段、却按百分比显示：形态对不上，列出同一结果里的比率字段
  const asCount = withFields(kpiCard.args, [...KPI_FIELDS.slice(0, 5), "goal_7ccdba04-0ca2-4711-92a2-4b9272aea1b9_count"]);
  const pc = fieldProblems(spec(asCount), lookup);
  assert.equal(pc.length, 1);
  assert.match(pc[0].hint, /shown as a percentage .* a count/);
  assert.ok((pc[0].detail!.candidates as string[]).some((c) => /#\/rows\/0\/14 /.test(c)));
  // 改对后通过
  const fixed = withFields(kpiCard.args, KPI_FIELDS);
  fixed.data.items[5].value = { $ref: fixed.data.items[5].value.$ref.replace(/\/17$/, "/14") };
  assert.deepEqual(fieldProblems(spec(fixed), lookup), []);
});

test("表头和单元格对齐：10b 的近 7 天表格按日期分组、下标全错一位——按声明的 field 核对，独立用户 / PV / 跳出率 / 平均会话 PV 四列都退回，会话数那列对得上", () => {
  const t = structuredClone(tableCard.args);
  const decl: Record<string, string> = { sessions: "sessions", user_count: "user_count", pv: "page_view_count", bounce: "bounce_rate", pv_per_session: "avg_session_pageview" };
  for (const c of t.data.columns) if (decl[c.key]) c.field = decl[c.key];
  const ps = fieldProblems(spec(t), lookup);
  assert.deepEqual(ps.map((p) => p.detail!.label).sort(), ["PV", "独立用户", "平均会话 PV", "跳出率"].sort());
  // 改对下标后通过
  t.data.rows.map = { date: "/0", sessions: "/1", bounce: "/3", pv_per_session: "/5", user_count: "/7", pv: "/8" };
  assert.deepEqual(fieldProblems(spec(t), lookup), []);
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
