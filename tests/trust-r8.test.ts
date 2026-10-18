// 第八轮真实复测（main 0e1e2d31，/tmp/kumi-trust-real/r8）：「整周」汇总行被当成对象行退回、问各颜色合计又只算了主推那件、
// 「6 天合计」用了含只取到一部分的日子的 total、模型按「最近 30 天」自己换算的日期没列进选择（fix/trust-real-r8）。都用确定性的办法修。
// 夹具 tests/fixtures/trust/r8-sessions.json：q8、q9、q3b 的真实工具调用与结果。resolve_entity 返回同名全部几件、saidAs 的端到端用例在
// tests/trust-model-visible.test.ts 末尾（要本体与假平台）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { StepSource } from "../shared/cards/resolve.ts";
import { totalRowProblems } from "../shared/cards/declared.ts";
import { assumptionsOf, type TrustCall } from "../shared/ontology/trust.ts";
import { relativePhrasesOf, resolvePeriod } from "../shared/ontology/time.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
const load = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/trust/${n}-sessions.json`, import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[] }>;
const R8 = load("r8");
const R7 = load("r7");
const json = (t = "") => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  return s.includes("{") ? JSON.parse(s.slice(s.indexOf("{"))) : undefined;
};
const lookupOf = (R: typeof R8, q: string) => (id: string): StepSource | undefined => {
  const s = R[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
};
const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};

test("1. q8：「整周」那一行的两周 ROAS 都引用 total、引用的结果只按日期分组——是汇总行，不退回", () => {
  const card = R8.q8.steps.find((s) => s.name === "show_card")!;
  assert.deepEqual(totalRowProblems(spec(card.args), lookupOf(R8, "q8")), []);
});

test("1. 汇总行按声明认（_role: \"total\"）：行名是哪种语言都一样；没声明的对象行引用合计照旧退回（r7 q4b），退回文字给出可行的写法", () => {
  const q4b = R7.q4b.steps.filter((s) => s.name === "show_card" && !s.isError).at(-1)!;
  const ps = totalRowProblems(spec(q4b.args), lookupOf(R7, "q4b"));
  assert.equal(ps.length, 1, "灰绿那一行照旧退回");
  assert.match(ps[0].hint, /add "_role": "total"/);
  const STOCK = "call_01a1446fa30572e8aeee0095";
  const card = (label: string, total: boolean) => spec({ type: "table", title: "x", data: { columns: [{ key: "c", label: "配色", type: "text" }, { key: "n", label: "库存", type: "number" }], rows: [{ c: label, ...(total ? { _role: "total" } : {}), n: { $ref: `${STOCK}#/total/value` } }] } });
  for (const label of ["整周", "汇总", "合计", "Total", "Avg", "合計", "합계", "Gesamt", "Tổng", "รวม", "Total semanal"]) {
    assert.deepEqual(totalRowProblems(card(label, true), lookupOf(R7, "q4b")), [], label);
    assert.equal(totalRowProblems(card(label, false), lookupOf(R7, "q4b")).length, 1, `${label} 没声明`);
  }
});

test("2. q9：用户问「每个颜色 / 所有颜色 / 加起来 / 合计」（中英日）——要按同名的全部几件算；只问主推那件时不算", async () => {
  const { wantsAllVariants } = await import("../server/ontology/tools.ts");
  assert.equal(wantsAllVariants(R8.q9.user), true);
  for (const t of ["各颜色的库存", "所有配色现在有多少", "每一件都列出来", "把几个颜色加起来", "合计多少件", "How many in stock across all colors?", "add up each colour", "各色の在庫を合計して", "全カラーの在庫"]) assert.equal(wantsAllVariants(t), true, t);
  for (const t of ["主推商品现在库存怎么样？", "主推那款一共多少件？", "主推商品还剩多少", "How much stock does the featured product have?"]) assert.equal(wantsAllVariants(t), false, t);
});

test("3. q3b：有的日子只取到一部分时，另给只算取全的日子的合计 completeTotal——6 个取全的日子 ROAS 2.64（整段 total 是 2.73）", async () => {
  const { completeTotalOf } = await import("../server/ontology/metrics.ts");
  const step = R8.q3b.steps.find((s) => s.name === "compute_metric")!;
  const v = json(step.text);
  assert.equal(Number(v.total.value.toFixed(2)), 2.73);
  const c = completeTotalOf({} as never, { def: { type: "ratio" } } as never, v.rows, ["date"], false)!;
  assert.equal(c.days, 6);
  assert.equal(Number(c.value!.toFixed(2)), 2.64);
  // 没有不全的日子：不给
  assert.equal(completeTotalOf({} as never, { def: { type: "ratio" } } as never, v.rows.filter((r: any) => !r.incomplete), ["date"], false), undefined);
});

test("3. q3b：用户说「最近 30 天」、模型传了具体日期——认出是按「最近 30 天」换算的；「我替你做了这些选择」里列出来；日期对不上的（上上周）不认", async () => {
  assert.deepEqual(relativePhrasesOf(R8.q3b.user), ["last_30_days"]);
  // 「上上周」不再认成上周（r9 起另认成 week_before_last，见 trust-r9）
  assert.deepEqual(relativePhrasesOf("用一张表对比：上周和上上周每天的 ROAS"), ["last_week", "week_before_last"]);
  assert.deepEqual(relativePhrasesOf("過去7日と今週"), ["last_7_days", "this_week"]);
  const { saidAsOf } = await import("../server/ontology/tools.ts");
  const tz = "Asia/Shanghai";
  const p30 = resolvePeriod("last_30_days", tz);
  const shifted = { from: new Date(Date.parse(p30.from) + 86_400_000).toISOString().slice(0, 10), to: new Date(Date.parse(p30.to) + 86_400_000).toISOString().slice(0, 10) };
  assert.equal(saidAsOf(R8.q3b.user, shifted, tz), "last_30_days", "前后差一天（含今天）也认");
  const lw = resolvePeriod("last_week", tz, Date.now(), { weekStart: "monday" });
  const before = { from: new Date(Date.parse(lw.from) - 7 * 86_400_000).toISOString().slice(0, 10), to: new Date(Date.parse(lw.to) - 7 * 86_400_000).toISOString().slice(0, 10) };
  assert.notEqual(saidAsOf("上周和上上周每天的花费", before, tz, "monday"), "last_week", "上上周不认成上周");
  // 选择块：details 记了 saidAs 的具体日期按那个说法列出来
  const step = R8.q3b.steps.find((s) => s.name === "compute_metric")!;
  const details = { ...step.details, period: { ...step.details.period, saidAs: "last_30_days" } };
  const calls: TrustCall[] = [{ id: step.id, tool: "compute_metric", args: step.args, result: step.text, details, ok: true }];
  const periods = assumptionsOf(calls).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(periods.map((p) => [p.arg, p.from, p.to]), [["last_30_days", "2026-09-17", "2026-10-16"]]);
  // 没有 saidAs（旧结果）：具体日期照旧不列
  const plain: TrustCall[] = [{ id: step.id, tool: "compute_metric", args: step.args, result: step.text, details: step.details, ok: true }];
  assert.equal(assumptionsOf(plain).filter((a) => a.kind === "period").length, 0);
});
