/**
 * 定义差异（计划 M1-1）：applyChanges(a, diffDefs(a, b)) 等于 b；change id 稳定；服务端字段不进差异；场景变更拆出公共本体部分。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { applyChanges, applySettingChanges, changeId, diffDefs, normalizeChange, splitCoreChanges, ChangeApplyError } from "../shared/ontology/diff.ts";
import { canonicalJson } from "../shared/ontology/hash.ts";
import { emptyDef, type MetricDef, type OntologyDef } from "../shared/ontology/types.ts";
import { coreDef, scenarioDef, mut, prop } from "./helpers/ontology-defs.ts";

/** 顺序不算语义、可选数组空与没有等价：按名字排序后比较 */
function canon(d: OntologyDef): string {
  const byName = (xs: unknown[] | undefined) =>
    [...(xs ?? [])].sort((a, b) => {
      const k = (x: unknown) => String((x as { name?: string; reuse?: string; id?: string }).name ?? (x as { reuse?: string }).reuse ?? (x as { id?: string }).id);
      return k(a) < k(b) ? -1 : 1;
    });
  const o = structuredClone(d) as unknown as Record<string, unknown>;
  for (const k of ["types", "links", "constraints", "guidance", "measures", "metrics", "actions", "groupingRules", "identityRules"]) {
    const v = byName(o[k] as unknown[]);
    if (v.length) o[k] = v;
    else delete o[k];
  }
  for (const t of (o.types as { properties: unknown[]; sources?: unknown[] }[]) ?? []) {
    t.properties = byName(t.properties);
    if (t.sources) t.sources = byName(t.sources);
  }
  if (Array.isArray(o.uses)) o.uses = [...o.uses].sort();
  return canonicalJson(o);
}
const roundTrip = (a: OntologyDef, b: OntologyDef) => assert.equal(canon(applyChanges(a, diffDefs(a, b))), canon(b));

test("没有变化 → 没有变更", () => {
  assert.deepEqual(diffDefs(coreDef(), coreDef()), []);
});

test("从空到完整：全是 add，应用后深等（追加时连顺序都一样）", () => {
  const cs = diffDefs(null, coreDef());
  assert.ok(cs.every((c) => c.op === "add"));
  assert.deepEqual(applyChanges(emptyDef(), cs), { ...coreDef() });
  roundTrip(emptyDef(), scenarioDef());
});

test("各类改动的往返：类型外壳、属性、来源、同义词、说明、关系、验证规则、度量、指标、动作、分组、身份规则、uses、extends", () => {
  const a = coreDef();
  const b = mut(a, (d) => {
    d.description = "DTC 营销（含日本）";
    const c = d.types[0];
    c.title = "广告活动（投放计划）";
    c.synonyms = ["投放计划", "广告计划"];
    c.description = "一个广告平台上的一条投放活动";
    c.properties[3].options!.push({ value: "deleted" });
    c.properties[1].synonyms = ["平台 ID"];
    c.properties[2].description = "活动名称";
    c.properties.splice(4, 1);
    c.properties.push(prop("daily_budget", "currency", { currency: "CNY" }));
    c.sources![0].input.fields = "id,name,status,daily_budget";
    c.sources!.push({ ...c.sources![0], id: "google_campaigns", integration: "google-ads", action: "search" });
    d.types.splice(2, 1); // 去掉营销活动
    d.links.splice(1, 1);
    d.constraints = [];
    d.guidance[0].text = "日本市场的金额单位是 JPY";
    d.guidance.push({ name: "tz", text: "按东京时间" });
    d.measures[0].filter = "platform == 'meta'";
    (d.metrics[0] as MetricDef).synonyms = ["投产比", "广告支出回报"];
    (d.metrics[0] as MetricDef).timezone = "Asia/Tokyo";
    d.metrics.splice(1, 1);
    d.actions = [];
    d.groupingRules = [];
    d.identityRules = [{ name: "email", on: "person" }];
  });
  roundTrip(a, b);
  roundTrip(b, a);
  roundTrip(scenarioDef(), mut(scenarioDef(), (d) => {
    d.uses = ["campaign", "ad_spend_daily"];
    d.extends!.campaign.properties.push(prop("promo_budget", "currency"));
    d.extends!.campaign.properties[0].options!.push({ value: "c" });
    d.extends!.ad_spend_daily = { properties: [prop("promo_flag", "boolean")] };
    d.metrics = [{ ...(coreDef().metrics[0] as MetricDef), overrides: "platform_roas", reason: "14 天" }];
  }));
  roundTrip(scenarioDef(), mut(scenarioDef(), (d) => {
    delete d.extends;
    delete d.uses;
  }));
});

test("变更的粒度：属性、同义词、说明分开出；同义词是整组 update；类型更新只带外壳", () => {
  const a = coreDef();
  const b = mut(a, (d) => {
    d.types[0].synonyms!.push("广告计划");
    d.types[0].title = "活动";
    d.types[0].properties[0].description = "广告平台";
  });
  const cs = diffDefs(a, b);
  const kinds = cs.map((c) => `${c.kind}:${c.op}:${c.name}`).sort();
  assert.deepEqual(kinds, ["description:add:property/campaign/platform", "synonym:update:type/campaign", "type:update:campaign"]);
  const t = cs.find((c) => c.kind === "type")!;
  assert.equal((t.value as Record<string, unknown>).properties, undefined);
  assert.equal((t.value as Record<string, unknown>).synonyms, undefined);
  const s = cs.find((c) => c.kind === "synonym")!;
  assert.deepEqual(s.before, ["投放计划"]);
  assert.deepEqual(s.value, ["投放计划", "广告计划"]);
  assert.equal(s.group, "structure");
  assert.equal(diffDefs(a, mut(a, (d) => (d.metrics[0] as MetricDef).timezone = "UTC"))[0].group, "metric");
});

test("服务端维护的字段（槽位、指标版本、可计算性）不进差异，应用时沿用", () => {
  const a = mut(coreDef(), (d) => {
    d.types[0].properties[2].slot = "t1";
    d.types[0].uniqueSlots = ["u1"];
    d.types[0].uniques = [["platform", "name"]];
    (d.metrics[0] as MetricDef).version = 3;
    (d.metrics[0] as MetricDef).availability = { live: true };
  });
  const b = mut(a, (d) => {
    delete d.types[0].properties[2].slot;
    delete d.types[0].uniqueSlots;
    delete (d.metrics[0] as MetricDef).version;
    delete (d.metrics[0] as MetricDef).availability;
  });
  assert.deepEqual(diffDefs(a, b), []);
  const c = mut(b, (d) => {
    d.types[0].properties[2].required = false;
    d.types[0].title = "x";
    (d.metrics[0] as MetricDef).description = "改了说明";
  });
  const applied = applyChanges(a, diffDefs(a, c));
  assert.equal(applied.types[0].properties[2].slot, "t1");
  assert.deepEqual(applied.types[0].uniqueSlots, ["u1"]);
  assert.equal((applied.metrics[0] as MetricDef).version, 3);
  assert.deepEqual((applied.metrics[0] as MetricDef).availability, { live: true });
  assert.equal(applied.types[0].properties[2].required, false);
});

test("change id 稳定：同样的 kind + type + name + op 得到同样的 id；normalizeChange 补 id 与分组", () => {
  const a = coreDef();
  const b = mut(a, (d) => (d.guidance[0].text = "x"));
  assert.equal(diffDefs(a, b)[0].id, diffDefs(a, b)[0].id);
  assert.equal(diffDefs(a, b)[0].id, changeId("guidance", undefined, "jpy", "update"));
  assert.match(diffDefs(a, b)[0].id, /^[0-9a-f]{12}$/);
  const n = normalizeChange({ op: "add", kind: "metric", name: "roas", value: {} });
  assert.equal(n.group, "metric");
  assert.equal(n.id, changeId("metric", undefined, "roas", "add"));
});

test("applyChanges 不改输入；改不存在的类型抛 ChangeApplyError（带参数）", () => {
  const a = coreDef();
  const before = JSON.stringify(a);
  applyChanges(a, diffDefs(a, mut(a, (d) => d.types[0].properties.push(prop("x", "text")))));
  assert.equal(JSON.stringify(a), before);
  assert.throws(
    () => applyChanges(a, [normalizeChange({ op: "add", kind: "property", type: "ghost", name: "x", value: prop("x", "text") })]),
    (e: unknown) => e instanceof ChangeApplyError && e.params.type === "ghost",
  );
});

test("设置变更：applySettingChanges；定义上的 applyChanges 忽略设置", () => {
  const s = { autoApply: true, values: { meta_account_id: "act_1" }, timezone: "UTC", currency: "USD" };
  const cs = [
    normalizeChange({ op: "update", kind: "setting", name: "autoApply", value: false }),
    normalizeChange({ op: "add", kind: "setting", name: "values.shop", value: "acme" }),
    normalizeChange({ op: "remove", kind: "setting", name: "values.meta_account_id" }),
  ];
  assert.deepEqual(applySettingChanges(s, cs), { autoApply: false, values: { shop: "acme" }, timezone: "UTC", currency: "USD" });
  assert.deepEqual(applyChanges(coreDef(), cs), coreDef());
});

test("splitCoreChanges：场景变更集里改公共本体定义的拆出来", () => {
  const c = coreDef();
  const cs = [
    normalizeChange({ op: "add", kind: "property", type: "campaign", name: "objective", value: prop("objective", "text") }),
    normalizeChange({ op: "update", kind: "synonym", type: "campaign", name: "type/campaign", value: ["投放计划", "计划"], before: ["投放计划"] }),
    normalizeChange({ op: "update", kind: "metric", name: "platform_roas", value: { ...(c.metrics[0] as MetricDef), timezone: "UTC" } }),
    normalizeChange({ op: "add", kind: "type", name: "order", value: { name: "order", origin: "source" } }),
    normalizeChange({ op: "add", kind: "identityRule", name: "email", value: { name: "email" } }),
    // 留在场景的：
    normalizeChange({ op: "add", kind: "extension", type: "campaign", name: "promo_budget", value: prop("promo_budget", "currency") }),
    normalizeChange({ op: "add", kind: "uses", name: "ad_spend_daily" }),
    normalizeChange({ op: "add", kind: "metric", name: "platform_roas", value: { ...(c.metrics[0] as MetricDef), overrides: "platform_roas", reason: "x" } }),
    normalizeChange({ op: "add", kind: "type", name: "big_promo.budget", value: { name: "big_promo.budget", origin: "native" } }),
    normalizeChange({ op: "add", kind: "link", name: "big_promo.budget_campaigns", value: {} }),
    normalizeChange({ op: "add", kind: "metric", name: "big_promo.gmv", value: {} }),
  ];
  const { core, scenario } = splitCoreChanges(cs, c);
  assert.deepEqual(core.map((x) => x.name), ["objective", "type/campaign", "platform_roas", "order", "email"]);
  assert.equal(scenario.length, 6);
});
