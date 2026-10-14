// 单一主助手批 2 走查修复（walk-final3）的前端部分：
//   - 提问卡的跳过按钮按回答者写名字（Kumi 会话里「跳过，让 Kumi 自己判断」）；
//   - 「已发布，现在就可以问」卡：名字、版本、类型数、指标数、数据来源，3 个能直接点的建议问题，「查看本体」；不能发时按钮不可点并写原因；
//   - 会话模型：从本体页发布后写进会话的说明（kumi.ontology_published）变成同一张卡；
//   - 确认卡摘要：publish_ontology 主按钮「发布」；能发布的人保存本体变更时写「确认即评审通过」。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { QuestionCard } = await import("../src/features/cards/QuestionCard.tsx");
const { OntologyPublishedCard } = await import("../src/features/ontology/PublishInChat.tsx");
const { buildTurns } = await import("../src/features/conversation/model.ts");
const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
const { ONTOLOGY_PUBLISHED_TYPE } = await import("../shared/ontology/build/published.ts");

const form = { type: "object" as const, properties: { a: { type: "string" as const, title: "选一个", oneOf: [{ const: "x", title: "X" }] } }, required: ["a"] };
const q = { actionId: "act_q", title: "数据在哪？", form, allowSkip: true };

test("提问卡：Kumi 会话里写「跳过，让 Kumi 自己判断」；不给回答者时照旧写 Agent", () => {
  const html = renderToStaticMarkup(h(QuestionCard, { question: q, canAnswer: true, onAnswer: async () => ({ ok: true }), answerer: "Kumi" }));
  assert.match(html, /跳过，让 Kumi 自己判断/);
  assert.doesNotMatch(html, /让 Agent 自己判断/);
  const skipped = renderToStaticMarkup(h(QuestionCard, { question: { ...q, actionId: undefined }, result: { status: "skipped" }, canAnswer: true, answerer: "Kumi" } as any));
  assert.match(skipped, /已跳过，Kumi 按自己的判断继续/);
  assert.match(renderToStaticMarkup(h(QuestionCard, { question: q, canAnswer: true, onAnswer: async () => ({ ok: true }) })), /跳过，让 Agent 自己判断/);
});

const data: any = { kind: ONTOLOGY_PUBLISHED_TYPE, ontologyId: "ontology_c", layer: "core" as const, name: "DTC 投放", v: 1, types: 6, metrics: 12, sources: ["Meta 广告", "Shopify"], questions: ["双 11 各渠道 ROAS（平台口径）", "这批新客的复购怎么样？", "上周各渠道花了多少钱？"] };

test("「已发布，现在就可以问」卡：一行摘要、3 个建议问题按钮、查看本体；不能发时按钮不可点并写原因", () => {
  const html = renderToStaticMarkup(h(OntologyPublishedCard, { data, onAsk: () => {} }));
  assert.match(html, /已发布，现在就可以问/);
  assert.match(html, /DTC 投放 v1 · 6 个对象类型 · 12 个指标 · 数据来自 Meta 广告、Shopify/);
  assert.equal((html.match(/data-published-question=/g) ?? []).length, 3);
  assert.match(html, /试着问/);
  assert.match(html, /查看本体/);
  assert.match(html, /之后在任何会话里问，Kumi 都按这套本体回答/);
  assert.doesNotMatch(html, /disabled=""/);
  const blocked = renderToStaticMarkup(h(OntologyPublishedCard, { data, askBlocked: "这一轮做完后就能点" }));
  assert.equal((blocked.match(/disabled=""/g) ?? []).length, 3);
  assert.match(blocked, /这一轮做完后就能点/);
  const none = renderToStaticMarkup(h(OntologyPublishedCard, { data: { ...data, questions: [] }, onAsk: () => {} }));
  assert.match(none, /直接在下面输入你想问的/);
});

test("会话模型：从本体页发布后写进会话的说明变成「已发布」卡", () => {
  const turns = buildTurns({
    messages: [
      { id: "u1", role: "user", content: "发布好了吗", data: { content: "发布好了吗" }, createdAt: 1 },
      { id: "n1", role: "custom", content: "用户在本体页发布了「DTC 投放」v1", createdAt: 2, data: { customType: ONTOLOGY_PUBLISHED_TYPE, display: true, details: data } },
    ] as any,
    running: false,
    partial: "",
    tools: {},
    approvals: [],
    notices: [],
    error: null,
    label: ((n: string) => n) as any,
  } as any);
  const item = turns.at(-1)!.items.find((i: any) => i.type === "ontology_published") as any;
  assert.ok(item, JSON.stringify(turns.at(-1)!.items));
  assert.equal(item.data.name, "DTC 投放");
});

test("确认卡摘要：发布本体主按钮「发布」；能发布的人保存本体变更时「确认即评审通过」", () => {
  const pub = summarizeApproval("publish_ontology", {}, [], { component: "ontology_publish", data: { name: "DTC 投放", v: 1 }, impact: [], editable: [], schema: {}, fields: {}, warnings: [] } as any);
  assert.equal(pub?.confirm, "发布");
  assert.match(pub!.title, /发布「DTC 投放」v1/);
  const save = summarizeApproval("save_ontology", { changes: [] }, [], { component: "ontology_changes", data: { ontologyName: "公共本体", groups: [{ section: "metric", items: [{ mustReview: true, kind: "metric", op: "update" }] }], confirmApproves: true }, impact: [], editable: [], schema: {}, fields: {}, warnings: [] } as any);
  assert.equal(save?.confirm, "保存并通过");
  assert.match(save!.title, /确认即评审通过/);
});
