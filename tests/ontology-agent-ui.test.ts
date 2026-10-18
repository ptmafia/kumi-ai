// Agent 绑定本体的界面纯函数（计划 M1-7）：编辑页「本体」一节（可选本体、动作选项、移除本体连带去掉它的动作、上限）、
// 会话步骤名（「查找了「双 11」· 1 个营销活动」「查询了 广告活动 · 14 条 · 实时」「计算了 ROAS（平台口径 v1）· 按渠道」）、
// 会话页头的本体一行、能力计数。
import test from "node:test";
import assert from "node:assert/strict";
import { actionOptionsOf, ontologyOptions, orphanActions, toggleAction, toggleOntology, versionLabel, ontologyLimitReason } from "../src/features/agents/ontologyBinding.ts";
import { ontologyStepName, isOntologyStepTool } from "../shared/ontology/labels.ts";
import { agentCapabilities, agentOntologyLine } from "../src/app/agentInfo.ts";
import { createLabeler } from "../src/features/conversation/labels.ts";
import { stepSummary } from "../src/features/conversation/stepSummary.ts";
import { argsSummary } from "../src/features/conversation/model.ts";

const resources = [
  { id: "ontology_s", kind: "ontology", name: "大促复盘", data: { layer: "scenario", slug: "promo", v: 3, description: "双 11、618 复盘" } },
  { id: "ontology_c", kind: "ontology", name: "公共本体", data: { layer: "core", slug: "core", v: 7 } },
  { id: "ontology_d", kind: "ontology", name: "草稿场景", data: { layer: "scenario", slug: "draft", v: 0 } },
  { id: "tool_1", kind: "tool", name: "x", data: {} },
] as any[];

test("可选本体：公共本体在前，其余按名字；版本标签；没发布的写「未发布」", () => {
  const o = ontologyOptions(resources);
  assert.deepEqual(o[0], { id: "ontology_c", name: "公共本体", description: "", layer: "core", slug: "core", v: 7 });
  assert.deepEqual(o.slice(1).map((x) => x.id).sort(), ["ontology_d", "ontology_s"]);
  assert.equal(versionLabel(o[0]), "v7");
  assert.equal(versionLabel(o.find((x) => x.id === "ontology_d")!), "未发布");
});

test("动作选项用全名（场景加前缀）；移除本体连带去掉它的动作；上限 5 个本体、30 个动作", () => {
  const acts = actionOptionsOf({
    id: "ontology_s",
    name: "大促复盘",
    data: { layer: "scenario", slug: "promo", published: { actions: [{ name: "tag", title: "打标签", kind: "internal", op: "update", parameters: {}, approval: { when: "true", note: "预算超过 1 万" } }] } as any },
  });
  assert.deepEqual(acts, [{ name: "promo.tag", title: "打标签", ontologyId: "ontology_s", ontologyName: "大促复盘", approval: "预算超过 1 万" }]);
  let b = toggleOntology({ ids: [], actions: [] }, "ontology_s");
  b = toggleAction(b, "promo.tag");
  assert.deepEqual(b, { ids: ["ontology_s"], actions: ["promo.tag"] });
  assert.deepEqual(toggleOntology(b, "ontology_s", (id) => (id === "ontology_s" ? ["promo.tag"] : [])), { ids: [], actions: [] });
  const full = { ids: ["a", "b", "c", "d", "e"], actions: [] };
  assert.equal(toggleOntology(full, "f"), full);
  assert.equal(ontologyLimitReason(full, "f"), "最多绑定 5 个本体");
  assert.equal(ontologyLimitReason(full, "a"), null);
  assert.deepEqual(orphanActions({ ids: [], actions: ["promo.tag", "promo.gone"] }, acts), ["promo.gone"]);
});

test("步骤名：参数阶段与结果阶段", () => {
  assert.equal(isOntologyStepTool("compute_metric"), true);
  assert.equal(ontologyStepName("query_table", {}, undefined), null);
  assert.equal(ontologyStepName("resolve_entity", { text: "双 11" }, undefined), "查找「双 11」");
  assert.equal(ontologyStepName("resolve_entity", { text: "双 11" }, JSON.stringify({ candidates: [{ _oid: "o1", typeTitle: "营销活动" }] })), "查找了「双 11」· 1 个营销活动");
  assert.equal(ontologyStepName("resolve_entity", { text: "双 11" }, JSON.stringify({ candidates: [{ typeTitle: "营销活动" }, { typeTitle: "广告活动" }] })), "查找了「双 11」· 2 个候选");
  assert.equal(ontologyStepName("resolve_entity", { text: "x" }, JSON.stringify({ candidates: [] })), "查找了「x」 · 没有找到");
  // confident（唯一精确命中）：写选了哪个，不写候选数（M1-11 走查：「5 个候选」让人以为还要选）
  const confident = JSON.stringify({ confident: true, candidates: [{ _oid: "o1", typeTitle: "营销活动", title: "双 11" }, { typeTitle: "广告活动", title: "双11 Meta m1" }] });
  assert.equal(ontologyStepName("resolve_entity", { text: "双 11" }, confident), "查找了「双 11」· 营销活动「双 11」");
  assert.equal(ontologyStepName("resolve_entity", { text: "双 11" }, confident, "en"), 'Looked for "双 11" · marketing initiative "双 11"'.replace("marketing initiative", "营销活动"));
  const rows = Array.from({ length: 14 }, (_, i) => ({ _oid: `c${i}` }));
  assert.equal(ontologyStepName("query_objects", { type: "campaign" }, "[step:call_1]\n" + JSON.stringify({ typeTitle: "广告活动", mode: "live", rows })), "查询了 广告活动 · 14 条 · 实时");
  assert.equal(ontologyStepName("query_objects", { type: "marketing_initiative" }, JSON.stringify({ typeTitle: "营销活动", mode: "stored", rows: rows.slice(0, 1), truncated: true })), "查询了 营销活动 · 1 条 · 团队维护 · 已截断");
  assert.equal(ontologyStepName("compute_metric", { metric: "platform_roas" }, undefined), "计算指标", "还没出结果时不露本体里的指标名");
  const metric = { title: "ROAS（平台口径）", version: 1, perspective: "platform", scope: "core" };
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric, groupBy: ["platform"] })), "计算了 ROAS（平台口径） v1 · 按渠道");
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: { ...metric, title: "ROAS" }, groupBy: ["platform"] })), "计算了 ROAS（平台口径 v1） · 按渠道");
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: { title: "花费", version: 2, perspective: "platform", scope: "core" }, groupBy: ["date", "marketing_initiative"], grain: "week", truncated: true })), "计算了 花费（平台口径 v2） · 按周、按营销活动 · 已截断");
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: { title: "ROAS", version: 1, perspective: "platform", scope: "core" } }), "en"), "Calculated ROAS (Platform-reported v1)");
  // 走查 6a：分组维度先用结果里的 groupByTitles，再用内置叫法；都没有时不露字段名（「按community」「按store.city」）
  const m2 = { title: "GMV", version: 1, perspective: "ours", scope: "core" };
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: m2, groupBy: ["community"], groupByTitles: { community: "社群" } })), "计算了 GMV（自有口径 v1） · 按社群");
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: m2, groupBy: ["marketing_initiative"], groupByTitles: { marketing_initiative: "大促活动" } })), "计算了 GMV（自有口径 v1） · 按大促活动");
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: m2, groupBy: ["marketing_initiative"] })), "计算了 GMV（自有口径 v1） · 按营销活动");
  for (const g of ["store.city", "title", "community"]) {
    const name = ontologyStepName("compute_metric", {}, JSON.stringify({ metric: m2, groupBy: [g], groupByTitles: { [g]: g } }))!;
    assert.equal(name, "计算了 GMV（自有口径 v1）", name);
  }
  assert.equal(ontologyStepName("compute_metric", {}, JSON.stringify({ metric: m2, groupBy: ["date", "store.city"], grain: "day" })), "计算了 GMV（自有口径 v1） · 按天");
  assert.equal(ontologyStepName("describe_ontology", { metric: "roas" }, JSON.stringify({ metric: { title: "ROAS" } })), "查看「ROAS」的定义");
  assert.equal(ontologyStepName("describe_ontology", {}, undefined), "查看本体定义");
});

test("会话里的步骤：类型「本体」、参数不重复显示、展开后的一句话就是步骤名", () => {
  const label = createLabeler(resources);
  assert.deepEqual(label("compute_metric", { metric: "spend" }), { kind: "ontology", kindLabel: "本体", name: "计算指标" });
  assert.equal(argsSummary("compute_metric", { metric: "spend", periodKind: "rolling", period: "last_7_days" }), "");
  assert.equal(stepSummary({ name: "计算了 花费（平台口径 v1） · 按渠道", status: "done", result: "{}", toolName: "compute_metric" }), "计算了 花费（平台口径 v1） · 按渠道");
});

test("会话页头：本体一行（场景在前、只绑场景时补上公共本体、未发布写明）；能力计数带本体", () => {
  const agent = (ontology: any) => ({ id: "a", kind: "agent", name: "A", data: { ontology } }) as any;
  assert.equal(agentOntologyLine(agent({ ids: ["ontology_s"], actions: [] }), resources), "本体：大促复盘 v3 · 公共本体 v7 · 实时查询");
  assert.equal(agentOntologyLine(agent({ ids: ["ontology_c", "ontology_s"], actions: [] }), resources), "本体：大促复盘 v3 · 公共本体 v7 · 实时查询");
  assert.equal(agentOntologyLine(agent({ ids: ["ontology_d"], actions: [] }), resources), "本体：草稿场景（未发布） · 公共本体 v7 · 实时查询");
  assert.equal(agentOntologyLine(agent({ ids: [], actions: [] }), resources), null);
  assert.equal(agentOntologyLine(agent(undefined), resources), null);
  assert.equal(agentCapabilities(agent({ ids: ["ontology_s", "ontology_c"], actions: [] })).ontologies, 2);
});

test("起草的能力目录：只列发布过的本体（只读，不算「会写」）", async () => {
  const { allowedCapabilities } = await import("../shared/agent-draft.ts");
  const o = allowedCapabilities(resources).filter((c) => c.kind === "ontology");
  assert.deepEqual(o.map((c) => [c.id, !!c.writes]).sort(), [["ontology_c", false], ["ontology_s", false]]);
});
