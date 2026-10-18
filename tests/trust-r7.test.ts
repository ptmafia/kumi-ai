// 第七轮真实复测（main 3ddbb0d4，/tmp/kumi-trust-real/r7）：对象那一行引用了合计、$calc 写常数算出处、按对象分组时 0 的对象没有行、
// 正文数字的重写名额被藏起来的那段用掉、未来的日子说成没取到、具体日期沿用别的计算的「按上周」、卡片说明里的 tool total（fix/trust-real-r7）。
// 夹具 tests/fixtures/trust/r7-sessions.json：q4b、q7、q9、q10 的真实工具调用与结果（describe_ontology 的长结果截短）。
// 补 0 行、重写两次、本周没过完的说明在 tests/trust-model-visible.test.ts 末尾（要本体与假平台）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { cardDeclaredRefusal, totalRowProblems } from "../shared/cards/declared.ts";
import { assumptionsOf, type TrustCall } from "../shared/ontology/trust.ts";
import { implementationLeaks } from "../shared/implementation-leak.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
const R7 = JSON.parse(readFileSync(new URL("./fixtures/trust/r7-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[] }>;
const json = (t = "") => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  return s.includes("{") ? JSON.parse(s.slice(s.indexOf("{"))) : undefined;
};
const lookupOf = (q: string) => (id: string): StepSource | undefined => {
  const s = R7[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
};
const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};
const STOCK = "call_01a1446fa30572e8aeee0095";
const cards = (q: string) => R7[q].steps.filter((s) => s.name === "show_card" && !s.isError);

test("1. q4b：「灰绿 · 草稿」那一行的可售库存引用了 #/total/value（全店合计 4,688）——退回，写明这一行没声明是合计行、该引用它自己那一行", () => {
  const ps = totalRowProblems(spec(cards("q4b").at(-1)!.args), lookupOf("q4b"));
  assert.equal(ps.length, 1);
  assert.equal(ps[0].detail!.row, 6);
  assert.equal(ps[0].detail!.stepId, STOCK);
  assert.equal(ps[0].detail!.pointer, "/total/value");
  assert.equal(ps[0].code, "mismatch");
  assert.match(cardDeclaredRefusal(ps), /data\.rows\[6\]\.\w+ \(mismatch\): Row 6 references call_01a1446fa30572e8aeee0095#\/total\/value .*add "_role": "total"/);
  // 声明了合计行（_role: "total"）的引用 total 照常；行名写什么都不看
  const ok = spec({ type: "table", title: "x", data: { columns: [{ key: "c", label: "配色", type: "text" }, { key: "n", label: "库存", type: "number" }], rows: [{ c: "Gesamt", _role: "total", n: { $ref: `${STOCK}#/total/value` } }] } });
  assert.deepEqual(totalRowProblems(ok, lookupOf("q4b")), []);
});

test("1. q4b：缺货 / 低库存款数写成 { $calc: sum(0) }（参数里没有 $ref）不算有出处", () => {
  const r = resolveCard(spec(cards("q4b")[0].args), lookupOf("q4b"));
  assert.equal(r.verification.status, "degraded");
  for (const p of ["data/rows/0/oos", "data/rows/0/low", "data/rows/1/oos", "data/rows/6/stock"]) assert.ok(r.verification.unverified.includes(p), p);
  // 引用出处的格子照常
  assert.ok(!r.verification.unverified.includes("data/rows/0/stock"));
});

test("1. 全是常数的 $calc 按直接写的数核对：常数能在出处原文里找到才算（上传表格里的数照常通过）；0 不算；原文里没有的不算", () => {
  const lookup = (id: string): StepSource | undefined => (id === "t" ? { stepId: "t", label: "读取附件", tool: "read_reference", ok: true, value: undefined, text: "渠道,花费\nMeta,52000\nGoogle,61000" } : undefined);
  const card = (args: unknown[]) => spec({ type: "kpi", title: "x", data: { items: [{ label: "总花费", value: { $calc: { op: "sum", args } } }] }, sources: [{ stepId: "t" }] });
  assert.equal(resolveCard(card([52000, 61000]), lookup).verification.status, "verified");
  assert.equal(resolveCard(card([0]), lookup).verification.status, "degraded");
  assert.equal(resolveCard(card([52000, 99999]), lookup).verification.status, "degraded");
  // 带 $ref 的照旧：÷7 这类常数不用有出处
  const withRef = spec({ type: "kpi", title: "x", data: { items: [{ label: "占比", value: { $calc: { op: "ratio", args: [{ $ref: `${STOCK}#/rows/0/value` }, 7] } } }] } });
  assert.equal(resolveCard(withRef, lookupOf("q4b")).verification.status, "verified");
});

test("4. q10：「上上周」写成具体日期 9/28–10/4，不能沿用前面「上周」那次的「按上周（自然周）」——只列真正按预设算的那次", () => {
  const calls: TrustCall[] = R7.q10.steps.map((s) => ({ id: s.id, tool: s.name, args: s.args, result: s.text, details: s.details, ok: !s.isError }));
  const periods = assumptionsOf(calls).filter((a) => a.kind === "period") as any[];
  assert.deepEqual(
    periods.map((p) => [p.arg, p.from, p.to]),
    [["last_week", "2026-10-05", "2026-10-11"]],
  );
});

test("5. q9：卡片说明里的「（tool total）」算露了实现细节（show_card 当场退回改写）", () => {
  const note = cards("q9").at(-1)!.args.note as string;
  assert.match(note, /tool total/);
  assert.ok(implementationLeaks(note, {}).length > 0);
  assert.equal(implementationLeaks("6 个在售配色加起来一共 4,688 件", {}).length, 0);
});

test("出处池扫很长的工具结果（命令输出、长路径）也是线性的：不在正则上卡住", async () => {
  const { numberPool, ungroundedNumbers } = await import("../shared/cards/text-grounding.ts");
  // 「row-3000」一行一个的命令输出：编号抹掉后剩一大片空白（parseNumberLike 的正则曾在这里回溯到卡死，engine-sandbox-env-legacy 的大输出用例跑不完）
  const rows = Array.from({ length: 5000 }, (_, i) => `row-${i}`).join("\n");
  const big = "库存 1,341 件\n" + rows + "\n" + "a".repeat(300_000) + " /tmp/" + "x/".repeat(80_000) + " boots-reginapro-black-" + "y".repeat(100_000);
  const t0 = Date.now();
  const p = numberPool([{ role: "tool", tool: "exec", text: big }]);
  ungroundedNumbers(big.slice(0, 200_000) + " 1,341 件", p.pool, p.heads);
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0}ms`);
  assert.ok(p.pool.includes(1341));
});
