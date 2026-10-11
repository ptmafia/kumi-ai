// Agent 起草（真实模型走查 9）：
// - 用户在描述里指定的名字原样保留（「走查 9 · 门店活动助手」不被改成「门店活动助手」）；
// - 本体只在 Agent 的用途和本体内容相关时推荐，而且放进「可以再加」、不默认勾；和本体无关的「活动策划」不绑；
// - 指令里没有描述、能力、本体都没提的模板时代说法（ROAS、订单、Google Analytics）；建议里也不出现；
// - 指令不要求每次先确认一串事（「先确认三件事」）；
// - 目录里本体带上它覆盖的内容（类型、指标标题）。
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { CapabilityOption } from "../shared/agent-draft.ts";

await setupTestDb("agent-draft-r9");
test.after(teardownTestDb);
const { normalizeSubmission, buildCatalog, requestedName, ontologyRelevant, residueTerms, confirmFirst, systemPrompt } = await import("../server/engine/agent-draft.ts");

const store: CapabilityOption = { kind: "ontology", id: "ontology_core", name: "公共本体", description: "跨场景共享", updatedAt: 2, terms: ["门店", "门店活动", "单客成本", "到店转化率", "达人", "合作"] };
const calc: CapabilityOption = { kind: "tool", id: "tool_calc", name: "指标计算器", description: "算转化率、变化率", updatedAt: 1 };
const catalog = buildCatalog([store, calc], "zh");
const handle = (id: string) => catalog.entries.find((e) => e.option.id === id)!.handle;
const INSTR = "你负责分析各城市门店活动的投入产出。\n缺时间范围时默认上一个完整月，并在回答里写明。\n按城市、门店拆开看单客成本和到店转化率，指出最划算和最不划算的。\n结论先行，再给表格。\n数据和假设分开写；拿不到的数据直说，不编。";
const sub = (o: Record<string, unknown> = {}) => ({ name: "门店活动助手", description: "分析门店活动的投入产出", instructions: INSTR, emoji: "🏬", color: "blue", capabilities: [], starters: ["9 月哪个城市的门店活动最划算"], interactiveCards: true, suggestions: [], ...o });

test("名字：描述里指定了就原样用", () => {
  assert.equal(requestedName("建一个 Agent，名字叫「走查 9 · 门店活动助手」，分析门店活动"), "走查 9 · 门店活动助手");
  assert.equal(requestedName("帮我做一个叫“周报小助手”的 Agent"), "周报小助手");
  assert.equal(requestedName('Create an agent named "Walk 9 · Store helper" that analyzes stores'), "Walk 9 · Store helper");
  assert.equal(requestedName("「店舗分析くん」という名前で、店舗のイベントを分析する"), "店舗分析くん");
  assert.equal(requestedName("分析门店活动的投入产出"), null);
  const r = normalizeSubmission(sub(), catalog, "zh", { request: "名字叫「走查 9 · 门店活动助手」：分析各城市门店活动的单客成本和到店转化率" });
  assert.equal(r.draft.name, "走查 9 · 门店活动助手");
});

test("本体：用途相关才推荐，放进「可以再加」不默认勾；无关的不绑（模型选了也不绑）", () => {
  assert.ok(ontologyRelevant(store, "分析各城市门店活动的单客成本"));
  assert.ok(!ontologyRelevant(store, "帮我策划营销活动：问清目标和预算，给出时间线和预算拆分"));
  // 相关：模型选了 → 进「可以再加」，理由写相关的内容
  const related = normalizeSubmission(sub({ capabilities: [{ handle: handle("ontology_core"), reason: "" }] }), catalog, "zh", { request: "分析各城市门店活动的单客成本和到店转化率" });
  assert.ok(!related.draft.capabilities.some((c) => c.kind === "ontology"), "不默认勾");
  assert.ok(related.draft.optional.some((c) => c.kind === "ontology" && c.id === "ontology_core"));
  assert.match(related.draft.reasons["ontology:ontology_core"], /门店/);
  // 相关但模型没选：也放进「可以再加」
  const unpicked = normalizeSubmission(sub(), catalog, "zh", { request: "分析各城市门店活动的单客成本" });
  assert.ok(unpicked.draft.optional.some((c) => c.kind === "ontology"));
  // 无关：模型选了也不绑、也不推荐
  const plan = "你负责帮市场团队策划营销活动。\n先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。\n方案要包含：活动主题、时间线、渠道组合、预算拆分、预期指标。\n数据和假设分开写；拿不到的数据直说，不编。";
  const unrelated = normalizeSubmission(sub({ name: "活动策划助手", instructions: plan, capabilities: [{ handle: handle("ontology_core"), reason: "口径" }] }), catalog, "zh", { request: "帮我策划营销活动：问清目标和预算，给出时间线、渠道组合和预算拆分。" });
  assert.ok(![...unrelated.draft.capabilities, ...unrelated.draft.optional].some((c) => c.kind === "ontology"));
});

test("模板时代的说法：描述、能力、本体都没提就退回；建议里也不出现", () => {
  assert.deepEqual(residueTerms("涉及活动、花费、ROAS、订单或客户口径时按本体回答", "分析门店活动"), ["ROAS", "订单"]);
  assert.deepEqual(residueTerms("看 ROAS", "我们投 Meta 广告，看 ROAS"), []);
  assert.throws(
    () => normalizeSubmission(sub({ instructions: INSTR + "\n涉及活动、花费、ROAS、订单或客户口径时，按本体口径回答。" }), catalog, "zh", { request: "分析各城市门店活动的单客成本" }),
    (e: any) => e.code.includes("residue") && /ROAS/.test(e.message),
  );
  const r = normalizeSubmission(sub({ suggestions: [{ name: "Google Analytics", reason: "看网站流量" }, { name: "POS 系统", reason: "读门店销售" }] }), catalog, "zh", { request: "分析各城市门店活动的单客成本" });
  assert.deepEqual(r.suggestions.map((x) => x.name), ["POS 系统"]);
});

test("指令不要求每次先确认一串事", () => {
  assert.ok(confirmFirst("回答前先确认三件事：时间范围、城市、口径。"));
  assert.ok(confirmFirst("Before answering, confirm these three things: period, city, metric."));
  assert.equal(confirmFirst("先问清活动目标、目标人群、预算和时间；信息不全时用表单一次问完。"), null);
  assert.throws(
    () => normalizeSubmission(sub({ instructions: INSTR.replace("缺时间范围时默认上一个完整月，并在回答里写明。", "每次回答前先确认三件事：时间范围、城市、口径。") }), catalog, "zh", { request: "分析各城市门店活动的单客成本" }),
    (e: any) => e.code.includes("confirm_first"),
  );
});

test("提示词：本体一类不再写 ROAS / 订单这类说法，目录里本体写它覆盖的内容；名字规则写明用用户给的名字", async () => {
  const sys = systemPrompt("zh", catalog);
  assert.doesNotMatch(sys, /ROAS|orders or customers|Google Analytics|Meta Ads/);
  assert.match(sys, /When the request gives the agent a name, use exactly that name/);
  assert.match(sys, /never make the agent confirm a fixed list/);
  // 目录：本体按已发布定义带上覆盖的内容
  const { withOntologyTerms } = await import("../server/engine/agent-draft.ts");
  const out = await withOntologyTerms([{ ...store, terms: undefined, description: "" }]);
  assert.equal(out[0].terms, undefined, "读不到定义的照旧");
});

test("目录：已发布的本体带上类型、指标标题（和同义词）", async () => {
  const { seedWorkspace } = await import("./helpers/db.ts");
  const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { withOntologyTerms } = await import("../server/engine/agent-draft.ts");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_draft_r9", userId: "u_draft_r9", name: "D" });
  const a = await getOntology(ctx, "core");
  const def = {
    types: [{ name: "store", title: "门店", synonyms: ["店铺"], kind: "entity", origin: "native", primaryKey: ["store_name"], titleProperty: "store_name", properties: [{ name: "store_name", title: "门店名", type: "text", required: true }], storage: "live" }],
    links: [], constraints: [], guidance: [], actions: [],
    measures: [{ name: "store_count", on: "store", agg: "count", title: "门店数" }],
    metrics: [{ name: "stores", title: "门店数量", description: "有多少家门店", type: "simple", measure: "store_count", dimensions: [], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" }],
  };
  await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: a.data.draftHash });
  await publish(ctx, "core");
  const [o] = await withOntologyTerms([{ kind: "ontology", id: a.id, name: "公共本体", description: "跨场景共享", updatedAt: 1 }]);
  assert.deepEqual(o.terms, ["门店", "店铺", "门店数量"]);
  assert.match(o.description, /covers: 门店, 店铺, 门店数量/);
});
