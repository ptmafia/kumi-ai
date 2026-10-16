// 第六轮真实复测（main 45081f00，/tmp/kumi-trust-real/r6）：q9「主推那款每个颜色的库存加起来一共多少件」只算了主推的黑色一件，
// 还说「本体不支持按颜色拆」「按你之前定的」；q4b 卡片上方的过程话、「怎么算的」里同名商品逐一列全名（fix/trust-real-r6）。
// 夹具 tests/fixtures/trust/r6-sessions.json：q9、q4b 的真实工具调用、结果与原始消息（describe_ontology 的长结果截短）。
// resolve_entity 的同名提示、compute_metric 的说明在 tests/trust-model-visible.test.ts 末尾（要本体与假平台）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { metricExplainOf } from "../shared/ontology/trust.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
const R6 = JSON.parse(readFileSync(new URL("./fixtures/trust/r6-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[]; messages: any[] }>;
const json = (t = "") => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  return JSON.parse(s.slice(s.indexOf("{")));
};

test("q9：resolve_entity 按主推记录认出黑色那件时，给模型的说明只写了「直接用它的 _oid 算」——没提同名的其他颜色（这一轮的根因）", () => {
  const r = R6.q9.steps.find((s) => s.name === "resolve_entity")!;
  const note = json(r.text).note as string;
  assert.match(note, /直接用它的 _oid 算/);
  assert.doesNotMatch(note, /同名/);
});

test("q9：「按你之前定的」「本体不支持按颜色拆」来自往期对话参考——参考说明写明往期定下的范围、能不能做的说法不等于这一轮用户定的", async () => {
  const answer = R6.q9.flow.filter((x): x is { text: string } => "text" in x).at(-1)!.text;
  assert.match(answer, /按你之前定的/);
  assert.match(answer, /本体目前也不支持按颜色拆开/);
  const { chatHistoryText } = await import("../server/memory/inject.ts");
  const t = chatHistoryText([{ sessionId: "s", title: "Regina Pro 各配色库存", at: Date.UTC(2026, 9, 16, 8, 59), summary: "说明主推范围仅黑色款、按颜色拆解口径本体尚未支持。", score: 3 }]);
  assert.match(t, /不等于用户这一轮定的/);
  assert.match(t, /不要说成「按你之前定的」/);
  assert.match(t, /能不能做以这一轮的工具结果和说明为准/);
});

test("q4b：取数之后、出卡片之前的「数据齐了，出一张对照表。」收进过程区，不算最终回答", async () => {
  const { buildTurns } = await import("../src/features/conversation/model.ts");
  const { createLabeler } = await import("../src/features/conversation/labels.ts");
  const { workLayout } = await import("../src/features/conversation/workLayout.ts");
  const turns = buildTurns({ messages: R6.q4b.messages as never, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label: createLabeler([] as never, new Map()) } as never);
  const layout = workLayout(turns.at(-1)!);
  assert.doesNotMatch(layout.answerMarkdown, /数据齐了/);
  assert.ok(layout.card!.rows.some((r) => r.text === "数据齐了，出一张对照表。"), "在过程区里");
  assert.match(layout.answerMarkdown, /六个在售颜色里黑色最厚/);
});

test("q4b「怎么算的」的范围：同名的 6 件只写一次名称，后面跟各自的链接名", async () => {
  const { scopeParts } = await import("../src/features/cards/explain.ts");
  const step = R6.q4b.steps.find((s) => s.id === "call_01a1442778ca72d68625312a")!;
  const v = json(step.text);
  const titles = new Map<string, string>(v.rows.map((r: any) => [r.group.product.id, r.group.product.title]));
  const e = metricExplainOf(v, step.details, (oid) => titles.get(oid))!;
  const scope = scopeParts(e, "zh").join("；");
  const name = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
  assert.equal(scope.split(name).length - 1, 1, scope);
  assert.match(scope, /boots-reginapro-black、/);
  assert.match(scope, /boots-reginapro-silvergrey/);
});
