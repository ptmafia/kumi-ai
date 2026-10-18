// 第五轮真实复测（main 10a9af58，/tmp/kumi-trust-real/r5）：核对能被绕开的几处结构性缺口（fix/trust-real-r5）。
// 夹具 tests/fixtures/trust/r5-sessions.json：q4b（按颜色看库存：自己加总款式明细、换标题重发删掉数字列的卡）与 q8（上周 / 上上周每天 ROAS：
// 补算漏了 10/5、「周一」挂成 10/6）的真实工具调用、结果与原始消息（describe_ontology 的长结果截短）。
// 要本体与假平台的端到端用例（维度说明、同名合成一行的提醒、删掉数字列的提醒、正文数字的重写）在 tests/trust-model-visible.test.ts 末尾。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { periodLabelProblems, rowDateProblems, dateRefusal } from "../shared/cards/card-text.ts";
import { numberPool, ungroundedNumbers } from "../shared/cards/text-grounding.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
const R5 = JSON.parse(readFileSync(new URL("./fixtures/trust/r5-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[]; messages: any[] }>;
const json = (t = "") => (t.includes("{") ? JSON.parse(t.replace(/^\[step:[^\]]+\]\s*/, "").slice(t.replace(/^\[step:[^\]]+\]\s*/, "").indexOf("{"))) : undefined);
const lookupOf = (q: string) => (id: string): StepSource | undefined => {
  const s = R5[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
};
const spec = (args: unknown) => {
  const p = parseCardSpec(args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
};
const PATCH = "call_01a143d8f6d972be8d55a9bf";
const FIRST = "call_01a143d80594729bbfdf019c";
const finalCard = () => R5.q8.steps.filter((s) => s.name === "show_card" && !s.isError).at(-1)!;

// ---------------------------------------------------------------- q4b

test("q4b 正文数字：自己加总款式明细写出来的 1,370 / 376 / 122 在这一轮的结果里找不到出处；直读的 2,576、108 对得上", () => {
  const answer = R5.q4b.flow.filter((x): x is { text: string } => "text" in x).at(-1)!.text;
  const { pool, heads } = numberPool([{ role: "user", text: R5.q4b.user }, ...R5.q4b.steps.map((s) => ({ role: "tool" as const, tool: s.name, text: s.text, details: s.details }))]);
  const raws = ungroundedNumbers(answer, pool, heads).map((x) => x.raw);
  assert.deepEqual(raws, ["1,370", "376", "122"]);
  // 卡片里模型自己写的数不算出处（出卡片的结果不收进出处池）
  assert.ok(!numberPool([{ role: "tool", tool: "show_card", text: "1,370" }]).pool.length);
});

test("q4b 正文数字：日期、时间、版本、尺码编号、序号、往期对话里写明出处的数不算", () => {
  const pool = [2576, 108];
  assert.deepEqual(ungroundedNumbers("截至 10/16 16:28 实时查询（自有口径 v1，2026-10-16），最紧尺码 JP-22.5/EU-35.5 还有 50 件，第 300 名", pool), []);
  assert.deepEqual(ungroundedNumbers("比昨天同一时段高不少（10/15 那次对话里查到的当日同期是 3,540.44 USD）", pool), []);
  assert.deepEqual(ungroundedNumbers("对比昨天同一时段（约 3,540.44 USD）", pool).map((x) => x.raw), ["3,540.44"]);
  // 四舍五入、约数、万、百分比、两个算出来的数的差 / 比都算对得上
  assert.deepEqual(ungroundedNumbers("约 2,600 件，合 0.26 万件，差 2,468 件，是 23.9 倍，占 4.2%", pool), []);
});

test("q4b 卡片替换：前一张有没出处的格子，同一轮后一张卡片不论标题都替换它（不留带错数的旧卡）", async () => {
  const { buildTurns } = await import("../src/features/conversation/model.ts");
  const { createLabeler } = await import("../src/features/conversation/labels.ts");
  const turns = buildTurns({ messages: R5.q4b.messages as never, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: createLabeler([] as never, new Map()) } as never);
  const cards = turns.flatMap((t: any) => t.items.filter((i: any) => i.type === "card"));
  assert.equal(cards.length, 2);
  assert.equal(cards[0].superseded, true, "带错数的旧卡要收起");
  assert.ok(!cards[1].superseded);
});

// ---------------------------------------------------------------- q8

test("q8 行的日期：「周一」引用的是补算结果的 10/6（周二）——退回，写明周一应该是 10/5、补算里没有这一天；「周二」应该引用 rows/0", () => {
  const ps = rowDateProblems(spec(finalCard().args), lookupOf("q8"));
  const mon = ps.find((p) => p.label === "周一")!;
  assert.equal(mon.stepId, PATCH);
  assert.equal(mon.refDate, "2026-10-06");
  assert.equal(mon.expected, "2026-10-05");
  assert.equal(mon.suggest, undefined);
  const tue = ps.find((p) => p.label === "周二")!;
  assert.equal(tue.suggest, 0);
  // 上上周那一列（引用第一次计算的 9/28–10/4）都对得上
  assert.ok(ps.every((p) => p.stepId === PATCH));
  const text = dateRefusal(periodLabelProblems(spec(finalCard().args), lookupOf("q8")), ps);
  assert.match(text, /第 1 行「周一」.*10\/6，周二.*应该是 10\/5，这次计算里没有这一天/);
  assert.match(text, /缺了 10\/5/);
});

test("q8 列的期间：「上周（10/5–10/11）」引用的补算从 10/6 开始，缺了 10/5；「上上周（9/28–10/4）」引用的计算覆盖了整段，不报", () => {
  const ps = periodLabelProblems(spec(finalCard().args), lookupOf("q8"));
  assert.deepEqual(
    ps.map((p) => [p.label, p.stepId, p.missing]),
    [["上周（10/5–10/11）", PATCH, ["2026-10-05"]]],
  );
});

test("q8 行的日期写对了（引用对上日期的行）：不报；行名不是时间说法、结果不按天分组：不判断", () => {
  const args = structuredClone(finalCard().args);
  const days = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11"];
  // 改成引用一次覆盖整周的计算：按日期对上的行
  const full: Step = { id: "full", name: "compute_metric", args: {}, text: JSON.stringify({ ...json(R5.q8.steps.find((s) => s.id === PATCH)!.text), periodKind: "calendar", period: { from: "2026-10-05", to: "2026-10-11" }, rows: days.map((d) => ({ group: { date: d }, value: 2 })) }) };
  args.data.rows.forEach((r: any, i: number) => (r.lastweek = { $ref: `full#/rows/${i}/value` }));
  const lookup = (id: string) => (id === "full" ? { stepId: id, label: "", tool: "compute_metric", ok: true, value: json(full.text), text: full.text! } : lookupOf("q8")(id));
  assert.deepEqual(rowDateProblems(spec(args), lookup), []);
  assert.deepEqual(periodLabelProblems(spec(args), lookup), []);
  args.data.rows.forEach((r: any, i: number) => (r.date = `第 ${i + 1} 天`));
  assert.deepEqual(rowDateProblems(spec(args), lookup), []);
  args.data.rows.forEach((r: any) => (r.date = "某个活动"));
  assert.deepEqual(rowDateProblems(spec(args), lookup), []);
});

test("q8 提示行与「怎么算的」：按格子实际引用的那几行写——第一次计算只用了取全的 9/28–10/4，不再提示「10/7、10/9、10/11 没取到」；补算单独成一块", async () => {
  const { narrowSources, dataText } = await import("../src/features/cards/explain.ts");
  const { gapsOf, gapLine } = await import("../src/features/cards/gaps.ts");
  const old = finalCard().details.card;
  const r = resolveCard(spec(finalCard().args), lookupOf("q8"));
  const refRows = Object.fromEntries(r.card.sources.map((s) => [s.stepId, s.refRows]));
  assert.deepEqual(refRows[FIRST], [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(refRows[PATCH], [0, 1, 2, 3, 4, 5]);
  const sources = narrowSources(old.sources.map((s: any) => ({ ...s, refRows: refRows[s.stepId] })));
  const gaps = gapsOf(sources);
  assert.equal(gapLine([...gaps.keys()], gaps), null, "引用到的日子都取全了，卡片下不再写没取到");
  const first = sources.find((s: any) => s.stepId === FIRST)!;
  const d = dataText(first.metric!, "zh");
  assert.equal(d.warn, null);
  assert.match(d.text, /这次取数没取全，卡片只用了其中取全的 9\/28–10\/4/);
  const { ExplainPanel } = await import("../src/features/cards/ExplainPanel.tsx");
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources }));
  assert.equal((html.match(/data-card-explain-block/g) ?? []).length, 2, "补算那次单独成一块");
  assert.match(html, /10\/6–10\/11/);
});
