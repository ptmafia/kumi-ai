// 第三轮真实复测（main 32317d63，/tmp/kumi-trust-real/r3）发现的问题（fix/trust-real-r3）。夹具是 r3 会话的真实工具调用、结果与回答顺序
// （tests/fixtures/trust/r3-sessions.json：q1 / q3b / q4b / q4c / q7；describe_ontology 的长结果省略）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { periodLabelProblems } from "../shared/cards/card-text.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { StepSource } from "../shared/cards/resolve.ts";
import { assumptionsOf, metricExplainOf, type TrustCall } from "../shared/ontology/trust.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: unknown };
const R3 = JSON.parse(readFileSync(new URL("./fixtures/trust/r3-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[] }>;
const json = (t = "") => (t.includes("{") ? JSON.parse(t.slice(t.indexOf("{"))) : undefined);
const lookupOf = (q: string) => (id: string): StepSource | undefined => {
  const s = R3[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
};
const cards = (q: string) =>
  R3[q].steps
    .filter((s) => s.name === "show_card")
    .map((s) => {
      const p = parseCardSpec(s.args);
      if (!p.ok) throw new Error(p.error);
      return p.spec;
    });
const THIS_WEEK = "call_01a1433ddd2b748c8b5a6508";
const LAST_WEEK = "call_01a1433dddc57036b9443096";

test("1. q7：列标题写「上周」，引用的却是本周那次计算（反之亦然）——按列核对期间，指出该用哪次", () => {
  const ps = periodLabelProblems(cards("q7")[0], lookupOf("q7"));
  const byCol = Object.fromEntries(ps.map((p) => [p.label, [p.stepId, p.suggest]]));
  assert.deepEqual(byCol["上周"], [THIS_WEEK, LAST_WEEK]);
  assert.deepEqual(byCol["本周"], [LAST_WEEK, THIS_WEEK]);
  // 列写对了：不报
  const fixed = structuredClone(R3.q7.steps.find((s) => s.name === "show_card")!.args);
  for (const r of fixed.data.rows) {
    const a = r.last, b = r.this;
    r.last = b;
    r.this = a;
  }
  const p = parseCardSpec(fixed);
  if (!p.ok) throw new Error(p.error);
  assert.deepEqual(periodLabelProblems(p.spec, lookupOf("q7")), []);
});

test("1. 列标题写了具体日期（「上周（10/5–10/11）」）也按日期核对", () => {
  const p = parseCardSpec({ type: "table", title: "x", data: { columns: [{ key: "d", label: "星期", type: "text" }, { key: "a", label: "10/5–10/11", type: "currency" }, { key: "b", label: "10/12–10/16", type: "currency" }], rows: [{ d: "周一", a: { $ref: `${THIS_WEEK}#/rows/0/value` }, b: { $ref: `${LAST_WEEK}#/rows/0/value` } }] } });
  if (!p.ok) throw new Error(p.error);
  const ps = periodLabelProblems(p.spec, lookupOf("q7"));
  assert.deepEqual(
    ps.map((x) => [x.label, x.suggest]),
    [
      ["10/5–10/11", LAST_WEEK],
      ["10/12–10/16", THIS_WEEK],
    ],
  );
});

test("2. q7：卡片引用了本周、上周两次计算——「我替你做了这些选择」两条都列（界面传进来的步骤里要有卡片那一步）", async () => {
  const calls: TrustCall[] = R3.q7.steps.map((s) => ({ id: s.id, tool: s.name, args: s.args, result: s.text, details: s.details, ok: !s.isError }));
  assert.deepEqual(
    assumptionsOf(calls).map((a) => a.kind === "period" && a.arg),
    ["this_week", "last_week"],
  );
  const { turnSteps } = await import("../src/features/conversation/assumptionView.ts");
  const step = (s: Step) => ({ id: s.id, kind: "tool", kindLabel: "", name: s.name, toolName: s.name, args: s.args, argsSummary: "", result: s.text, details: s.details, status: "done", children: [] }) as never;
  const items = [
    { type: "steps", id: "a", steps: R3.q7.steps.filter((s) => s.name !== "show_card").map(step) },
    ...R3.q7.steps.filter((s) => s.name === "show_card").map((s) => ({ type: "card", id: s.id, step: step(s) })),
  ];
  assert.ok(turnSteps(items as never).some((s) => s.toolName === "show_card"), "卡片那一步也要传给选择块");
});

test("3. q4c：卡片被退回、重发前后各写了一遍正文——只留后面那段", async () => {
  const { duplicateLead } = await import("../src/features/conversation/workLayout.ts");
  const texts = R3.q4c.flow.filter((x): x is { text: string } => "text" in x).map((x) => x.text);
  assert.equal(texts.length, 2);
  assert.equal(duplicateLead(texts[0], texts[1]), true);
});

test("4. q1：参考聊天记录里的数（往期对话摘要）要标明是过去的、不是这一轮查到的，不能拿来当本轮对比", async () => {
  const { chatHistoryText } = await import("../server/memory/inject.ts");
  const t = chatHistoryText([{ title: "今天花了多少", at: Date.UTC(2026, 9, 15, 5, 11), summary: "助手按平台口径实时返回 Meta 当日花费 3,540.44 USD（截至 10/15 13:11）" } as never]);
  assert.match(t, /不是这一轮/);
  assert.match(t, /不要拿来/);
});

test("6. q4b：筛选的「contains」写成业务话；按「商品」和「商品名称」两个维度分组时同一件东西只显示一次", async () => {
  const { scopeParts } = await import("../src/features/cards/explain.ts");
  const step = R3.q4b.steps.find((s) => s.name === "compute_metric" && JSON.stringify(s.args).includes("product_title"))!;
  const e = metricExplainOf(json(step.text), step.details)!;
  const scope = scopeParts(e, "zh").join("；");
  assert.match(scope, /只算商品名称含「Regina Pro」/);
  assert.doesNotMatch(scope, /contains/);
  assert.equal(e.rows![0].label, "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ（boots-reginapro-almondblack）");
});

test("7 / 8. q3b：没取全的日子按实际结果行分：有行的写「只取到一部分」，结果里一行都没有的写「没取到」；连着的才并成一段；结果行的分子分母也写字", async () => {
  const { gapDays } = await import("../src/features/cards/explain.ts");
  const step = R3.q3b.steps.find((s) => s.id === "call_01a143359fec712f8ef23f77")!;
  const e = metricExplainOf(json(step.text), step.details)!;
  const g = gapDays(e);
  assert.ok(!g.partial.includes("2026-09-19") && g.missing.includes("2026-09-19"), JSON.stringify(g));
  assert.ok(g.partial.includes("2026-09-20"));
  const { incompleteText } = await import("../src/features/cards/explain.ts");
  const text = incompleteText({ name: "platform_roas", title: "ROAS", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], truncated: true, explain: e }, "zh")!;
  assert.doesNotMatch(text, /9\/16–10\/1 只取到一部分/);
  assert.match(text, /9\/16–9\/18、9\/20、9\/21/);
  const { ExplainPanel } = await import("../src/features/cards/ExplainPanel.tsx");
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: [{ stepId: step.id, label: "ROAS", metric: { name: "platform_roas", title: "ROAS", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], truncated: true, explain: e } }] }));
  const firstRow = html.slice(html.indexOf("<tbody>"), html.indexOf("</tr>", html.indexOf("<tbody>")));
  assert.doesNotMatch(firstRow, />—</, "分子、分母两列也写「只取到一部分」");
});

test("9. 库存不按日期：卡片上不写「平台数据可能还在更新」（这句从给模型的说明挪到了卡片来源行，乔布斯评审 P0-3）", async () => {
  const { liveAnswerNote } = await import("../server/ontology/tools.ts");
  const { recentLive } = await import("../src/features/cards/sources.ts");
  const now = Date.UTC(2026, 9, 16, 5, 0);
  assert.doesNotMatch(liveAnswerNote(now, { from: "2026-10-16", to: "2026-10-16" }, "Asia/Shanghai"), /加半句「平台数据可能还在更新」/);
  const m = (explain: Record<string, unknown>) => ({ name: "stock_units", title: "库存", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Shopify"], fetchedAt: now, explain: { timezone: "Asia/Shanghai", complete: true, ...explain } }) as never;
  assert.equal(recentLive(m({ period: { from: "2026-10-16", to: "2026-10-16" } })), true);
  assert.equal(recentLive(m({ current: true, period: { from: "2026-10-16", to: "2026-10-16" } })), false);
});
