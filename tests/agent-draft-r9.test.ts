// Agent 起草（真实模型走查 9）：
// - 用户在描述里指定的名字原样保留（「走查 9 · 门店活动助手」不被改成「门店活动助手」）：模型照抄进 userGivenName，服务端核对在描述里（WP12 #140）；
// - 本体由模型按目录里写的覆盖内容判断相关才推荐（WP12 #141），放进「可以再加」、不默认勾；服务端只核对目录编号；
// - 指令里没有描述、能力、本体都没提的模板时代系统名（Google Analytics、Shopify）；建议里也不出现；「订单 / ROAS」这类会被翻译的说法不再比（WP12 #75）；
// - 指令不要求每次先确认一串事（「先确认三件事」）；
// - 目录里本体带上它覆盖的内容（类型、指标标题）。
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import type { CapabilityOption } from "../shared/agent-draft.ts";

await setupTestDb("agent-draft-r9");
test.after(teardownTestDb);
const { normalizeSubmission, buildCatalog, userGivenName, residueTerms, confirmFirst, systemPrompt } = await import("../server/engine/agent-draft.ts");

const store: CapabilityOption = { kind: "ontology", id: "ontology_core", name: "公共本体", description: "跨场景共享", updatedAt: 2, terms: ["门店", "门店活动", "单客成本", "到店转化率", "达人", "合作"] };
const calc: CapabilityOption = { kind: "tool", id: "tool_calc", name: "指标计算器", description: "算转化率、变化率", updatedAt: 1 };
const catalog = buildCatalog([store, calc], "zh");
const handle = (id: string) => catalog.entries.find((e) => e.option.id === id)!.handle;
const INSTR = "你负责分析各城市门店活动的投入产出。\n缺时间范围时默认上一个完整月，并在回答里写明。\n按城市、门店拆开看单客成本和到店转化率，指出最划算和最不划算的。\n结论先行，再给表格。\n数据和假设分开写；拿不到的数据直说，不编。";
const sub = (o: Record<string, unknown> = {}) => ({ name: "门店活动助手", description: "分析门店活动的投入产出", instructions: INSTR, emoji: "🏬", color: "blue", capabilities: [], starters: ["9 月哪个城市的门店活动最划算"], interactiveCards: true, suggestions: [], ...o });

test("名字：描述里指定了就原样用（模型声明 userGivenName，服务端核对在描述里；任何语言）", () => {
  assert.equal(userGivenName("走查 9 · 门店活动助手", "建一个 Agent，名字叫「走查 9 · 门店活动助手」，分析门店活动"), "走查 9 · 门店活动助手");
  assert.equal(userGivenName("Ana", "Un agente que se llame «Ana» y analice campañas"), "Ana");
  assert.equal(userGivenName("店舗分析くん", "「店舗分析くん」という名前で、店舗のイベントを分析する"), "店舗分析くん");
  assert.equal(userGivenName("门店助手", "分析门店活动的投入产出"), null, "描述里没有的名字不算用户给的");
  const r = normalizeSubmission(sub({ userGivenName: "走查 9 · 门店活动助手" }), catalog, "zh", { request: "名字叫「走查 9 · 门店活动助手」：分析各城市门店活动的单客成本和到店转化率" });
  assert.equal(r.draft.name, "走查 9 · 门店活动助手");
  const made = normalizeSubmission(sub({ userGivenName: "瞎编的名字" }), catalog, "zh", { request: "分析各城市门店活动的单客成本" });
  assert.equal(made.draft.name, "门店活动助手", "对不上的 userGivenName 不用，用模型起的名字");
});

test("本体：模型推荐的放进「可以再加」不默认勾；模型没推荐的不自动加（服务端不按术语猜相关）", () => {
  const related = normalizeSubmission(sub({ capabilities: [{ handle: handle("ontology_core"), reason: "按门店活动的口径回答" }] }), catalog, "zh", { request: "Analiza las ventas por campaña de cada tienda" });
  assert.ok(!related.draft.capabilities.some((c) => c.kind === "ontology"), "不默认勾");
  assert.ok(related.draft.optional.some((c) => c.kind === "ontology" && c.id === "ontology_core"));
  assert.equal(related.draft.reasons["ontology:ontology_core"], "按门店活动的口径回答");
  const unpicked = normalizeSubmission(sub(), catalog, "zh", { request: "分析各城市门店活动的单客成本" });
  assert.ok(!unpicked.draft.optional.some((c) => c.kind === "ontology"), "模型没推荐就不加");
  const bogus = normalizeSubmission(sub({ capabilities: [{ handle: "O9", reason: "" }] }), catalog, "zh", { request: "x" });
  assert.equal(bogus.dropped, 1, "目录外的编号丢掉");
});

test("模板时代的系统名：描述、能力、本体都没提就退回；建议里也不出现；会被翻译的业务说法不比", () => {
  assert.deepEqual(residueTerms("需要时对照 Google Analytics 和 Shopify 的数据", "分析门店活动"), ["Google Analytics", "Shopify"]);
  assert.deepEqual(residueTerms("看 Shopify 的订单", "我们用 Shopify 开店"), []);
  assert.deepEqual(residueTerms("Analyze orders and ROAS by campaign", "Analiza los pedidos por campaña"), [], "pedidos → orders 不算残留");
  assert.throws(
    () => normalizeSubmission(sub({ instructions: INSTR + "\n需要时对照 Google Analytics 的流量。" }), catalog, "zh", { request: "分析各城市门店活动的单客成本" }),
    (e: any) => e.code.includes("residue") && /Google Analytics/.test(e.message),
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
  assert.match(sys, /When the request gives the agent a name .*use exactly that name, unchanged, and also copy it into userGivenName/);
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
