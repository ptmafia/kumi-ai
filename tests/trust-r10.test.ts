// 第十轮真实复测（main 04195a60，kumi-research/real-tests/r10）：差值 $calc 里的引用没按行名核对（q8 周六那一行差值引用成了上上周的周日 rows/6）；
// 模型反复把计算编号抄成相邻的另一次调用（q10：上周那一列引用的是 set_task_title 的 call_…92d71825，退回 7 次没改对）；
// 整列没出处但照样显示时，顶上写成了「没有显示」；「我替你做了这些选择」漏了上周（那次计算没被卡片引用到）。fix/trust-real-r10。
// 夹具 tests/fixtures/trust/r10-sessions.json：q7、q8、q10 的真实工具调用与结果。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { cardDeclaredRefusal, rowDateProblems } from "../shared/cards/declared.ts";
import { alignNote, alignRefs, alignRefusal, type AlignStep } from "../shared/cards/ref-align.ts";
import { assumptionsOf, type TrustCall } from "../shared/ontology/trust.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
const R10 = JSON.parse(readFileSync(new URL("./fixtures/trust/r10-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[] }>;
const json = (t = "") => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  try {
    return s.includes("{") ? JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)) : s;
  } catch {
    return s;
  }
};
const lookupOf = (q: string) => (id: string): StepSource | undefined => {
  const s = R10[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
};
const stepsOf = (q: string): AlignStep[] => R10[q].steps.filter((s) => s.name !== "show_card").map((s) => ({ stepId: s.id, tool: s.name, ok: !s.isError, value: json(s.text) }));
const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};

test("1. q8：差值 $calc 里把上上周那一项引用成了 rows/6（周日）——按这一行的日期（日期列写的 2026-10-10）逐格核对时 $calc 里的引用也核对，当场退回，写明该引用 rows/5", () => {
  const card = R10.q8.steps.find((s) => s.name === "show_card")!;
  const ps = rowDateProblems(spec(card.args), lookupOf("q8"));
  assert.equal(ps.length, 1, JSON.stringify(ps));
  assert.equal(ps[0].detail!.row, 5);
  assert.equal(ps[0].detail!.refRow, 6);
  assert.equal(ps[0].detail!.suggest, 5);
  assert.equal(ps[0].detail!.inCalc, true);
  assert.match(cardDeclaredRefusal(ps), /Row 5 is 2026-10-10, but in "差异（上周−上上周）" \(inside \$calc\) its \$ref points to call_01a1461e04bf744eb377015c#\/rows\/6 \(2026-10-04\)\. Use rows\/5 \(2026-10-03\)/);
  // 改对后通过
  const fixed = structuredClone(card.args);
  fixed.data.rows[5].diff.$calc.args[1].$ref = fixed.data.rows[5].diff.$calc.args[1].$ref.replace("/rows/6/", "/rows/5/");
  assert.deepEqual(rowDateProblems(spec(fixed), lookupOf("q8")), []);
});

test("2. q10：上周那一列引用的是 set_task_title——这一轮只有一次取数和这一列声明的期间（10/5–10/11）对得上，服务端自动对正，$calc 里的同一个编号一起改", () => {
  const card = structuredClone(R10.q10.steps.find((s) => s.name === "show_card")!);
  card.args.data.columns[1].period = { from: "2026-10-05", to: "2026-10-11" };
  card.args.data.columns[2].period = { from: "2026-09-28", to: "2026-10-04" };
  const { spec: aligned, realigned, ambiguous } = alignRefs(spec(card.args), stepsOf("q10"));
  assert.deepEqual(ambiguous, []);
  assert.deepEqual(realigned.map((r) => [r.from, r.to, r.why]), [["call_01a1461f6aa877ca92d71825", "call_01a1461f6b17719caadd8ba6", "period"]]);
  assert.ok(!JSON.stringify(aligned.data).includes("call_01a1461f6aa877ca92d71825"));
  const { verification } = resolveCard(aligned, lookupOf("q10"));
  assert.deepEqual(verification.unverified, []);
  assert.equal(verification.status, "verified");
  assert.match(alignNote(realigned), /已按声明的期间自动对正：call_01a1461f6aa877ca92d71825 → call_01a1461f6b17719caadd8ba6（「上周 10\/5–10\/11（USD）」）/);
});

test("2. 列没声明期间、候选不止一个：有歧义不猜，退回文字直接给出每次计算的完整编号和期间", () => {
  const card = structuredClone(R10.q10.steps.find((s) => s.name === "show_card")!.args);
  // 列名写什么都不看：没声明期间时，抄错的那一列只能在两次计算里猜
  const { realigned, ambiguous } = alignRefs(spec(card), stepsOf("q10"));
  // 另一列已经引用着上上周那次：不换成它，只剩上周那次
  assert.deepEqual(realigned.map((r) => [r.to, r.why]), [["call_01a1461f6b17719caadd8ba6", "only"]]);
  assert.deepEqual(ambiguous, []);
  // 真有两个候选（卡片里没有别的引用）：退回
  const lone = { type: "kpi", title: "x", data: { items: [{ label: "花费", value: { $ref: "call_01a1461f6aa877ca92d71825#/total/value" } }] } };
  const r2 = alignRefs(spec(lone), stepsOf("q10"));
  assert.equal(r2.realigned.length, 0);
  assert.equal(r2.ambiguous.length, 1);
  const msg = alignRefusal(r2.ambiguous);
  assert.match(msg, /call_01a1461f6b17719caadd8ba6（spend，10\/5–10\/11）/);
  assert.match(msg, /call_01a1461f6bdd77a59784db1b（spend，9\/28–10\/4）/);
  assert.match(msg, /set_task_title，不是取数结果/);
});

test("2. 自动对正后「我替你做了这些选择」两段时间都列（上周那次计算按卡片实际引用的认）", () => {
  const steps = R10.q10.steps;
  const card = steps.find((s) => s.name === "show_card")!;
  const { spec: aligned } = alignRefs(spec(card.args), stepsOf("q10"));
  const resolved = resolveCard(aligned, lookupOf("q10")).card;
  const calls: TrustCall[] = steps
    .filter((s) => s.name === "compute_metric")
    .map((s) => ({ id: s.id, tool: s.name, args: s.args, result: s.text, details: { ...s.details, period: { ...s.details.period, saidAs: s.args.period.from === "2026-10-05" ? "last_week" : "week_before_last" } }, ok: true }));
  calls.push({ id: card.id, tool: "show_card", args: card.args, result: "", details: { kind: "card", card: resolved }, ok: true });
  const periods = assumptionsOf(calls).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(periods.map((p) => [p.from, p.to]).sort(), [["2026-09-28", "2026-10-04"], ["2026-10-05", "2026-10-11"]]);
});

test("界面：整列没有出处、格子里照样有数（直接写的、算出来的）——顶上写「已在格子上标出」，不写「没有显示」；格子全空的才写「没有显示」", async () => {
  const { partialNote } = await import("../src/features/cards/CardView.tsx");
  const card = R10.q10.steps.filter((s) => s.name === "show_card")[3];
  const r = resolveCard(spec(card.args), lookupOf("q10"));
  assert.ok(r.verification.unverified.length);
  const note = partialNote(r.card, r.verification.unverified);
  assert.match(note, /这一列的数字都没有找到出处，已在格子上标出/);
  assert.doesNotMatch(note, /没有显示/);
  // 第一张（引用了 set_task_title，格子全空）：这一列确实不显示
  const first = resolveCard(spec(R10.q10.steps.find((s) => s.name === "show_card")!.args), lookupOf("q10"));
  assert.match(partialNote(first.card, first.verification.unverified), /「上周 10\/5–10\/11（USD）、差额（USD）」这一列的数字都没有找到出处，没有显示/);
});

// ---------------------------------------------------------------- 第十一轮（main f131f093，kumi-research/real-tests/r11）追加的小问题
const R11 = JSON.parse(readFileSync(new URL("./fixtures/trust/r11-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[] }>;
const lookup11 = (q: string) => (id: string): StepSource | undefined => {
  const s = R11[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
};

test("r11 q9：指标卡逐个列了 7 个配色里的 5 个、又放了合计——当场退回，改用表格卡列全（指标卡最多 6 项，不能截断后在说明里补）", async () => {
  const { kpiBreakdownProblems, kpiBreakdownRefusal } = await import("../shared/cards/card-text.ts");
  const card = R11.q9.steps.find((s) => s.name === "show_card")!;
  const ps = kpiBreakdownProblems(spec(card.args), lookup11("q9"));
  assert.equal(ps.length, 1);
  assert.equal(ps[0].listed, 5);
  assert.equal(ps[0].rows, 7);
  assert.ok(ps[0].missing.some((m) => /silvergrey/.test(m)));
  assert.match(kpiBreakdownRefusal(ps), /逐个列全就用表格卡/);
  // 只放合计、或列全了：不退回
  const only = structuredClone(card.args);
  only.data.items = only.data.items.slice(0, 1);
  assert.deepEqual(kpiBreakdownProblems(spec(only), lookup11("q9")), []);
});

test("r11 q7：「本周」传成了 10/12–10/18（结束日在今天之后）——截到今天；选择里按「本周」、写明原本写到哪天", async () => {
  const step = R11.q7.steps.find((s) => s.name === "compute_metric" && /10-18/.test(JSON.stringify(s.args)))!;
  const value = json(step.text);
  // 截到今天之后的结果与 details（服务端截断的端到端用例在 trust-model-visible）
  const clipped = { ...value, period: { from: "2026-10-12", to: "2026-10-17" } };
  const details = { ...step.details, period: { ...step.details.period, saidAs: "this_week", clippedFrom: "2026-10-18" } };
  const calls: TrustCall[] = [{ id: step.id, tool: "compute_metric", args: step.args, result: JSON.stringify(clipped), details, ok: true }];
  const p = assumptionsOf(calls).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(p.map((x) => [x.arg, x.from, x.to, x.clippedFrom]), [["this_week", "2026-10-12", "2026-10-17", "2026-10-18"]]);
  const { turnAssumptions } = await import("../src/features/conversation/assumptionView.ts");
  const v = turnAssumptions([{ id: step.id, toolName: "compute_metric", args: step.args, result: JSON.stringify(clipped), details, status: "done" } as never], "zh");
  assert.match(v[0].why, /原本写到 10\/18，后面几天还没到，算到今天/);
});

test("行声明的是上周的日期（_date 10/10）、上上周那一列放同一个星期几的那天：没声明列的期间时按星期对位，不当成挂错日期退回；真挂错了照样退回", () => {
  const card = structuredClone(R10.q8.steps.find((s) => s.name === "show_card")!.args);
  const lastWeek = ["10/5", "10/6", "10/7", "10/8", "10/9", "10/10", "10/11"];
  card.data.columns = card.data.columns.filter((c: any) => !["weekday", "last_week_day", "prev_week_day"].includes(c.key));
  card.data.columns.unshift({ key: "day", label: "日期", type: "text" });
  card.data.rows = card.data.rows.slice(0, 7).map((r: any, i: number) => {
    const { weekday, last_week_day, prev_week_day, ...rest } = r;
    void weekday;
    void last_week_day;
    void prev_week_day;
    return { day: lastWeek[i], _date: `2026-10-${String(5 + i).padStart(2, "0")}`, ...rest };
  });
  const ps = rowDateProblems(spec(card), lookupOf("q8"));
  // 只剩周六那一行差值里的 rows/6（10/4 周日），按星期对位应该是 rows/5（10/3 周六）
  assert.deepEqual(ps.map((p) => [p.detail!.row, p.detail!.refRow, p.detail!.suggest, !!p.detail!.inCalc]), [[5, 6, 5, true]]);
});

test("差值的两项来自同一次计算、跨两周取同一个星期几（_date 10/10：10/10 − 10/3）：不退回；星期对不上的照样退回", () => {
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 9, 3 + i)).toISOString().slice(0, 10));
  const value = { period: { from: days[0], to: days[13] }, grain: "day", rows: days.map((d, i) => ({ group: { date: d }, value: 100 + i })) };
  const lookup = (id: string) => (id === "c1" ? { ok: true, value } : undefined);
  const card = (prevRow: number) => ({
    type: "table",
    title: "差额",
    data: { columns: [{ key: "d", label: "日期", type: "text" }, { key: "diff", label: "差额", type: "number" }], rows: [{ d: "10/10", _date: "2026-10-10", diff: { $calc: { op: "diff", args: [{ $ref: "c1#/rows/7/value" }, { $ref: `c1#/rows/${prevRow}/value` }] } } }] },
  });
  assert.deepEqual(rowDateProblems(spec(card(0)), lookup as never), []);
  const bad = rowDateProblems(spec(card(1)), lookup as never);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].detail!.refRow, 1);
});
