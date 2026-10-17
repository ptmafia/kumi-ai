// 第九轮真实复测（main d65f52b1，kumi-research/real-tests/r9）：正文把不同星期几的数配成一对（q8「周五 … 1.97」、q7「周五 … 13,070.16」）、
// 模型按「上上周」「上周和上上周」换算的日期没进「我替你做了这些选择」（q8、q10）、同一列小数位不一致（q7）。fix/trust-real-r9。
// 夹具 tests/fixtures/trust/r9-sessions.json：q7、q8、q10 的真实工具调用、结果与回答。重写提醒的端到端用例在 tests/trust-model-visible.test.ts 末尾。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { numberPool, ungroundedNumbers, type PoolEntry } from "../shared/cards/text-grounding.ts";
import { labelHint, mentionedKeys } from "../shared/cards/label-pairing.ts";
import { groundReminder } from "../shared/run-guard.ts";
import { relativePhrasesOf, relativeRangeOf } from "../shared/ontology/time.ts";
import { assumptionsOf, periodIsChoice, type TrustCall } from "../shared/ontology/trust.ts";
import { columnDigits, tableDigits } from "../src/features/cards/format.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
type Session = { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[] };
const R9 = JSON.parse(readFileSync(new URL("./fixtures/trust/r9-sessions.json", import.meta.url), "utf8")) as Record<string, Session>;

/** 回答那一段之前的出处池（用户的话 + 回答前的全部工具结果，含卡片——卡片只用来放行标签配对） */
function poolBefore(q: string, textIndex: number) {
  const s = R9[q];
  const entries: PoolEntry[] = [{ role: "user", text: s.user }];
  for (const f of s.flow.slice(0, textIndex)) {
    if (!("call" in f)) continue;
    const st = s.steps.find((x) => x.id === f.call)!;
    if (!st.isError) entries.push({ role: "tool", tool: st.name, text: st.text, details: st.details });
  }
  return numberPool(entries);
}
const answers = (q: string) => R9[q].flow.map((f, i) => ("text" in f ? { i, text: f.text } : null)).filter((x): x is { i: number; text: string } => !!x);
const check = (q: string) =>
  answers(q).flatMap(({ i, text }) => {
    const n = poolBefore(q, i);
    return ungroundedNumbers(text, n.pool, n.heads, { rows: n.rows ?? [], free: n.free ?? [] });
  });

test("1. q8：「周五——上周 2.78 高于上上周同日 1.97」——1.97 是上上周周二的数：算找不到出处，提醒里写明周五那一行上上周是 2.40", () => {
  const got = check("q8");
  assert.deepEqual(got.map((x) => x.raw), ["1.97"]);
  const hint = labelHint(got[0].label!, "zh");
  assert.match(hint, /^1\.97 是 9\/29（周二）的数，不是这句话说的那一行：/);
  assert.match(hint, /10\/2（周五） 是 2\.40/);
  assert.match(hint, /10\/9（周五） 是 2\.78/);
  // 「上周最低点是周四 2.00，上上周最低点是周二 1.97」那一句（最低、跨行的说法）不看；同期、周末的说法对得上
  assert.ok(!got.some((x) => /最低点/.test(x.sentence)));
  const reminder = groundReminder("zh", got.map((x) => x.raw), [hint]);
  assert.match(reminder, /其中这些数配错了行：1\.97 是 9\/29（周二）的数/);
  assert.match(reminder, /每个数照它所说的那一行写/);
});

test("1. q7：「周五 10,948.14 vs 13,070.16」——13,070.16 是上周六的数；该看的是这个数前面最近的那个标签（周五），不是这句话提到的全部星期", () => {
  const got = check("q7");
  assert.deepEqual(got.map((x) => x.raw), ["13,070.16"]);
  const hint = labelHint(got[0].label!, "zh");
  assert.match(hint, /^13,070\.16 是 10\/10（周六）的数/);
  assert.match(hint, /10\/9（周五） 是 8,876\.16/);
  assert.doesNotMatch(hint, /周一|周三|周四/);
  assert.match(labelHint(got[0].label!, "en"), /13,070\.16 is the number for Sat 10\/10, not for the row this sentence talks about: .*Fri 10\/9 is 8,876\.16/);
  assert.match(labelHint(got[0].label!, "ja"), /13,070\.16 は 10\/10（土）の数/);
});

test("1. q10 的回答、只提到期间（「上周（10/5–10/11）合计 81,700.58」）、门槛（「跌破 2.4」「2.5 以上」）、数的范围（「2.34–2.83」「13,070.16 / 13,180.71」）都不判", () => {
  assert.deepEqual(check("q10"), []);
  // 期间写法（日期范围）不算提到了行标签；单独的日期、星期、周末算
  assert.equal(mentionedKeys("上周（10/5–10/11）合计 81,700.58 USD").size, 0);
  assert.deepEqual([...mentionedKeys("周四 10/8 的 2.00")].sort(), ["d:10-08", "wd:4"]);
  assert.deepEqual([...mentionedKeys("差距几乎全在周末")].sort(), ["wd:0", "wd:6"]);
  assert.deepEqual([...mentionedKeys("Friday and 金曜")], ["wd:5"]);
  // 上周、本周、上上周不是星期几
  assert.equal(mentionedKeys("上周和上上周、本周").size, 0);
  // 用 r8 夹具里那几段同类的说法再量一遍（门槛、范围、最低）
  const rows = [
    { keys: ["wd:2", "d:10-13"], values: [2.34], date: "2026-10-13" },
    { keys: ["wd:4", "d:10-15"], values: [3.09], date: "2026-10-15" },
    { keys: ["wd:6", "d:10-10"], values: [2.5], date: "2026-10-10" },
    { keys: ["wd:5", "d:10-02"], values: [2.4], date: "2026-10-02" },
    { keys: ["wd:4", "d:10-08"], values: [2.0], date: "2026-10-08" },
  ];
  const pool = rows.flatMap((r) => r.values);
  for (const text of ["7 天里有 6 天都在 2.5 以上，10/15 最高 3.09，10/13 最低 2.34。", "上周四 10/8 的 2.00 是两周唯一跌破 2.4 的一天。", "最近一周（10/9 之后）多在 2.34–3.09 之间。"])
    assert.deepEqual(ungroundedNumbers(text, pool, pool, { rows, free: [] }), [], text);
});

test("2. 上上周、上上个月、两周（中英日）：认出说法；两段日期正好相接（9/28–10/11）认成「上上周 + 上周」", async () => {
  assert.deepEqual(relativePhrasesOf(R9.q10.user), ["last_week", "week_before_last"]);
  assert.deepEqual(relativePhrasesOf("先々週と先週"), ["week_before_last", "last_week"]);
  assert.deepEqual(relativePhrasesOf("compare the week before last with last week"), ["week_before_last", "last_week"]);
  assert.deepEqual(relativePhrasesOf("上上个月花了多少"), ["month_before_last"]);
  assert.deepEqual(relativePhrasesOf("前两周每天的 ROAS"), ["last_2_weeks", "last_14_days"]);
  assert.deepEqual(relativePhrasesOf("last 2 weeks"), ["last_2_weeks", "last_14_days"]);
  // 「周二周三」不是「两周」
  assert.deepEqual(relativePhrasesOf("上周二周三的花费"), ["last_week"]);
  const now = Date.parse("2026-10-17T00:25:00+08:00");
  const tz = "Asia/Shanghai";
  assert.deepEqual(relativeRangeOf("week_before_last", tz, now, { weekStart: "monday" }), { from: "2026-09-28", to: "2026-10-04" });
  assert.deepEqual(relativeRangeOf("month_before_last", tz, now), { from: "2026-08-01", to: "2026-08-31" });
  const { saidAsOf } = await import("../server/ontology/tools.ts");
  assert.equal(saidAsOf(R9.q8.user, { from: "2026-09-28", to: "2026-10-04" }, tz, "monday", now), "week_before_last");
  assert.equal(saidAsOf(R9.q10.user, { from: "2026-09-28", to: "2026-10-11" }, tz, "monday", now), "week_before_last+last_week");
  assert.equal(saidAsOf(R9.q8.user, { from: "2026-10-05", to: "2026-10-11" }, tz, "monday", now), "last_week");
  // 对不上任何说法（也拼不出来）的日期：不认
  assert.equal(saidAsOf(R9.q10.user, { from: "2026-09-01", to: "2026-09-20" }, tz, "monday", now), null);
  assert.ok(periodIsChoice("week_before_last") && periodIsChoice("week_before_last+last_week"));
  assert.equal(periodIsChoice("last_month"), false, "上个月的预设照旧不算替用户做的选择");
});

test("2. q8 / q10：details 记了 saidAs 时，「我替你做了这些选择」列出上上周的日期、两周合成一段的按「上上周 + 上周」列出", () => {
  const q8 = R9.q8.steps.find((s) => s.name === "compute_metric" && s.args.groupBy && typeof s.args.period === "object")!;
  const q10 = R9.q10.steps.find((s) => s.name === "compute_metric")!;
  const call = (s: Step, saidAs: string): TrustCall => ({ id: s.id, tool: "compute_metric", args: s.args, result: s.text, details: { ...s.details, period: { ...s.details.period, saidAs } }, ok: true });
  const p8 = assumptionsOf([call(q8, "week_before_last")]).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(p8.map((p) => [p.arg, p.from, p.to]), [["week_before_last", "2026-09-28", "2026-10-04"]]);
  const p10 = assumptionsOf([call(q10, "week_before_last+last_week")]).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(p10.map((p) => [p.arg, p.from, p.to]), [["week_before_last+last_week", "2026-09-28", "2026-10-11"]]);
});

test("2. 界面的说法：「上上周（自然周） + 上周（自然周）」（三语）", async () => {
  const { periodLabel } = await import("../src/features/conversation/assumptionView.ts");
  assert.equal(periodLabel("week_before_last+last_week", "zh"), "上上周（自然周） + 上周（自然周）");
  assert.equal(periodLabel("week_before_last+last_week", "en"), "The week before last (calendar week) + Last week (calendar week)");
  assert.equal(periodLabel("month_before_last", "ja"), "先々月");
});

test("3. q7：金额一列有一个带分就整列两位（10,953.06 不再显示成 10,953）；表里类型、币种相同的几列用同一个小数位", () => {
  const card = R9.q7.steps.find((s) => s.name === "show_card")!.details.card;
  const rows = card.data.rows as Record<string, unknown>[];
  assert.equal(columnDigits(rows.map((r) => r.last), "currency", "currency:USD"), 2);
  assert.equal(columnDigits([14000, 21500], "currency", "currency:CNY"), 0, "都是整数照旧取整");
  const d = tableDigits([{ key: "last", type: "currency" }, { key: "this", type: "currency" }, { key: "n", type: "number" }], [{ last: 10938, this: 392.51, n: 3 }, { last: 13070, this: 10948.14, n: 4 }], () => true);
  assert.equal(d.get("last"), 2, "和「本周」那一列一样两位");
  assert.equal(d.get("this"), 2);
  assert.equal(d.get("n"), 0, "类型不同的列各算各的");
});

test("1. 结果后面接着补的一句提醒（旧的「（提醒：用户在用中文…）」与现在语言无关的「(Reminder: …)」）：照样按结构收各行的数与标签", async () => {
  const { LANGUAGE_REMINDER } = await import("../server/engine/language-reminder.ts");
  for (const tail of ["（提醒：用户在用中文。从第一句起用中文回复。）", LANGUAGE_REMINDER]) {
    const text = `[step:c0]\n${JSON.stringify({ rows: [{ group: { date: "2026-11-06" }, value: 1960.25 }, { group: { date: "2026-11-07" }, value: 2060.25 }], total: { value: 4020.5 } })}\n${tail}`;
    const n = numberPool([{ role: "tool", tool: "compute_metric", text }]);
    assert.equal(n.rows?.length, 2, tail);
    const got = ungroundedNumbers("周五花了 2,060.25 元。", n.pool, n.heads, { rows: n.rows ?? [], free: n.free ?? [] });
    assert.deepEqual(got.map((x) => x.raw), ["2,060.25"]);
    assert.ok(got[0].label);
  }
});
