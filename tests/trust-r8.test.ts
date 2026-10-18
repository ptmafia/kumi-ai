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

test("2. q9：要同名的全部几件（各颜色、加起来）由模型声明 scope: all_variants（任何语言），服务端不再从原话里认（审计 #29）", async () => {
  const { fetchDeclaredErrors } = await import("../server/ontology/fetch-declared.ts");
  assert.deepEqual(fetchDeclaredErrors({ scope: "all_variants" }), []);
  assert.equal((await import("../server/ontology/tools.ts") as Record<string, unknown>).wantsAllVariants, undefined);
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

test("3. q3b：用户说「最近 30 天」、模型传了具体日期并声明 periodQuote——「我替你做了这些选择」里照用户原话列出来；没声明不列", async () => {
  // 选择块：details 记了用户原话（quote）的具体日期按那个说法列出来
  const step = R8.q3b.steps.find((s) => s.name === "compute_metric")!;
  const details = { ...step.details, period: { ...step.details.period, quote: "最近 30 天" } };
  const calls: TrustCall[] = [{ id: step.id, tool: "compute_metric", args: step.args, result: step.text, details, ok: true }];
  const periods = assumptionsOf(calls).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(periods.map((p) => [p.quote, p.from, p.to]), [["最近 30 天", "2026-09-17", "2026-10-16"]]);
  // 没有用户原话：具体日期照旧不列
  const plain: TrustCall[] = [{ id: step.id, tool: "compute_metric", args: step.args, result: step.text, details: step.details, ok: true }];
  assert.equal(assumptionsOf(plain).filter((a) => a.kind === "period").length, 0);
});
