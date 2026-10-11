// 真实模型走查 10 阻断 2（R10-2）：只绑场景时，场景引用的公共类型上的公共指标也看得到；可答性检查与运行时同一套范围。
import test from "node:test";
import assert from "node:assert/strict";
import { coreMetricsInScope, missingUsesFor } from "../shared/ontology/scope.ts";
import { answerability, REASON_CORE_OUT_OF_SCOPE } from "../shared/ontology/answerability.ts";
import { coreDef } from "./helpers/ontology-defs.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

const scenario = (uses: string[], metrics: OntologyDef["metrics"] = []): OntologyDef => ({ types: [], links: [], constraints: [], guidance: [], measures: [], metrics, actions: [], uses });

test("度量全落在 uses 引用的公共类型上的公共指标看得到；没引用的看不到；显式复用的照样看得到", () => {
  const core = coreDef();
  assert.deepEqual([...coreMetricsInScope(scenario(["ad_spend_daily"]), core)].sort(), ["platform_roas", "spend_total"]);
  assert.deepEqual([...coreMetricsInScope(scenario(["campaign"]), core)], []);
  assert.deepEqual([...coreMetricsInScope(scenario(["campaign"], [{ reuse: "spend_total" }]), core)], ["spend_total"]);
  assert.deepEqual(missingUsesFor(scenario(["campaign"]), core, "platform_roas"), ["ad_spend_daily"]);
});

test("derived 指标按引用的指标展开", () => {
  const core = coreDef();
  core.metrics.push({ name: "roas_x2", title: "双倍", description: "x", type: "derived", expr: "platform_roas * 2", format: "ratio" } as never);
  assert.ok(coreMetricsInScope(scenario(["ad_spend_daily"]), core).has("roas_x2"));
  assert.ok(!coreMetricsInScope(scenario([]), core).has("roas_x2"));
});

test("可答性：场景没引用指标用到的公共类型时答不了，原因写要先引用哪个类型；引用了就能答", () => {
  const core = coreDef();
  const cases = [{ id: "q1", input: "上周花了多少", ontologyRefs: { types: [], metrics: ["spend_total"] } }];
  const scope = (def: OntologyDef) => ({ layer: "scenario" as const, slug: "promo", core });
  const off = scenario(["campaign"]);
  const r1 = answerability(off, scope(off), cases, {});
  assert.equal(r1.cases[0].status, "unanswerable");
  assert.equal(r1.cases[0].reasons[0].message, REASON_CORE_OUT_OF_SCOPE);
  assert.equal(r1.cases[0].reasons[0].params.types, "每日花费");
  const on = scenario(["ad_spend_daily"]);
  assert.equal(answerability(on, scope(on), cases, {}).cases[0].status, "answerable");
});

test("概览一句话：场景引用的公共类型和场景自己的类型同名时只写一次", async () => {
  const { ontologySummary } = await import("../src/features/ontology/readable.ts");
  const core = coreDef();
  const sc = scenario(["campaign"]);
  sc.types = [{ ...core.types[0], name: "promo.campaign" }];
  const first = ontologySummary(sc, core)[0] as unknown as { params: Record<string, unknown> };
  assert.equal(first.params.n, 1, JSON.stringify(first));
  assert.equal(first.params.types, "广告活动");
});

test("同名、同标题、主键和属性大半相同的类型认得出是公共本体的那一份", async () => {
  const { coreTwinOf } = await import("../shared/ontology/scope.ts");
  const core = coreDef();
  assert.equal(coreTwinOf(core, { name: "promo.campaign", title: "x", primaryKey: ["a"], properties: [] })?.name, "campaign");
  assert.equal(coreTwinOf(core, { name: "promo.plan", title: "广告活动", primaryKey: ["a"], properties: [] })?.name, "campaign");
  const props = core.types[0].properties;
  assert.equal(coreTwinOf(core, { name: "promo.ads", title: "广告", primaryKey: ["platform", "external_id"], properties: props })?.name, "campaign");
  assert.equal(coreTwinOf(core, { name: "promo.budget", title: "预算", primaryKey: ["key"], properties: [{ name: "key", title: "k", type: "text" }, { name: "amount", title: "a", type: "number" }] }), null);
});

test("分群条件里能写的公共指标和运行时同一套范围：场景引用了度量所在的公共类型，没写 reuse 也能用（合并 P1 分群）", async () => {
  const { validateDef } = await import("../shared/ontology/validate.ts");
  const { lintExpr } = await import("../shared/ontology/expr.ts");
  const core = coreDef();
  const seg = { name: "hot", title: "高 ROAS", description: "ROAS 高于 3 的广告活动", on: "campaign", where: "metric('platform_roas') > 3" };
  const issuesOf = (uses: string[]) => {
    const sc = scenario(uses);
    sc.segments = [seg] as never;
    return validateDef(sc, { layer: "scenario", slug: "promo", core, checkExpr: lintExpr as never }).filter((i) => i.path.startsWith("segments."));
  };
  assert.deepEqual(issuesOf(["campaign", "ad_spend_daily"]).map((i) => i.code), []);
  // 没引用度量所在的类型：看不到这个指标，条件里写它被退回
  assert.ok(issuesOf(["campaign"]).length > 0);
});
