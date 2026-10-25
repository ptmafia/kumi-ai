/**
 * 本体模型（计划 M1-1）：形状解析、结构校验的每种错误、场景规则、槽位上限（6 / 4 / 2 / 2）、确定性 id、名字解析、lint、标准读动作。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseDef, parseSettings, parseChangeSet } from "../shared/ontology/schema.ts";
import { validateDef, regexProblem, type ExprCheck } from "../shared/ontology/validate.ts";
import { lintDef } from "../shared/ontology/lint.ts";
import { assignSlots, slotKindOf } from "../shared/ontology/slots.ts";
import { keyOf, objectId } from "../shared/ontology/ids.ts";
import { base32, canonicalJson, sha256Hex } from "../shared/ontology/hash.ts";
import { resolveName, scopedName, isValidName } from "../shared/ontology/names.ts";
import { STANDARD_ACTIONS, standardAction } from "../shared/ontology/standard-actions.ts";
import type { Issue } from "../shared/ontology/issues.ts";
import type { MetricDef, ObjectTypeDef, OntologyDef } from "../shared/ontology/types.ts";
import { coreDef, scenarioDef, mut, prop, campaignType, initiativeType, spendType } from "./helpers/ontology-defs.ts";

const core = (d: OntologyDef = coreDef(), checkExpr?: ExprCheck) => validateDef(d, { layer: "core", slug: "core", checkExpr });
const scen = (d: OntologyDef = scenarioDef(), c: OntologyDef = coreDef()) => validateDef(d, { layer: "scenario", slug: "big_promo", core: c });
const codes = (is: Issue[]) => is.map((i) => i.code);
const has = (is: Issue[], code: string) => assert.ok(codes(is).includes(code), `应有 ${code}，实际：${JSON.stringify(codes(is))}`);
const initiative = (d: OntologyDef) => d.types.find((t) => t.name === "marketing_initiative")!;
const campaign = (d: OntologyDef) => d.types.find((t) => t.name === "campaign")!;
const roas = (d: OntologyDef) => d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef;

test("parseDef：未知键剥掉、缺的数组补空、形状不对给出路径", () => {
  const r = parseDef({ types: [{ ...initiativeType(), junk: 1, properties: [{ ...prop("key", "text"), extra: true }] }], hacker: "x" });
  assert.ok(r.ok);
  assert.equal((r.value as unknown as Record<string, unknown>).hacker, undefined);
  assert.equal((r.value.types[0] as unknown as Record<string, unknown>).junk, undefined);
  assert.equal((r.value.types[0].properties[0] as unknown as Record<string, unknown>).extra, undefined);
  assert.deepEqual(r.value.links, []);
  assert.deepEqual(r.value.metrics, []);
  const bad = parseDef({ types: [{ ...initiativeType(), kind: "thing" }] });
  assert.ok(!bad.ok);
  assert.equal(bad.issues[0].code, "shape");
  assert.equal(bad.issues[0].params?.path, "types.0.kind");
  // 指标：reuse 与完整定义都能解析
  const m = parseDef({ metrics: [{ reuse: "roas" }, coreDef().metrics[0]] });
  assert.ok(m.ok);
  assert.deepEqual(m.value.metrics[0], { reuse: "roas" });
  assert.equal((m.value.metrics[1] as MetricDef).name, "platform_roas");
  // 设置有默认值；变更集的 id / group 可以缺
  const s = parseSettings({});
  assert.ok(s.ok && s.value.autoApply === true);
  assert.ok(parseChangeSet({ target: "core", changes: [{ op: "add", kind: "synonym", name: "type/campaign", value: ["x"] }] }).ok);
});

test("示例公共本体与场景都能通过校验；lint 只有提示", () => {
  assert.deepEqual(core(), []);
  assert.deepEqual(scen(), []);
  assert.ok(lintDef(coreDef()).every((i) => i.severity === "warn"));
});

test("名字：不合法、重名、系统保留", () => {
  has(core(mut(coreDef(), (d) => (d.types[0].name = "Campaign"))), "bad_name");
  has(core(mut(coreDef(), (d) => d.links.push({ ...d.links[0] }))), "duplicate");
  has(core(mut(coreDef(), (d) => d.types[0].properties.push(prop("name", "text")))), "duplicate");
  has(core(mut(coreDef(), (d) => d.types[0].properties.push(prop("_oid", "text")))), "reserved_prop");
  has(core(mut(coreDef(), (d) => d.types[0].properties.push(prop("Bad-Name", "text")))), "bad_name");
  has(core(mut(coreDef(), (d) => (d.measures[0].name = "x".repeat(41)))), "bad_name");
});

test("类型：主键、标题属性、事件时间、组合唯一", () => {
  has(core(mut(coreDef(), (d) => (initiative(d).primaryKey = []))), "pk_count");
  has(core(mut(coreDef(), (d) => (initiative(d).primaryKey = ["a", "b", "c", "d"]))), "pk_count");
  has(core(mut(coreDef(), (d) => (initiative(d).primaryKey = ["nope"]))), "pk_missing");
  has(core(mut(coreDef(), (d) => (campaign(d).primaryKey = ["_auto"]))), "pk_auto");
  assert.ok(!codes(core(mut(coreDef(), (d) => (initiative(d).primaryKey = ["_auto"])))).includes("pk_auto"));
  has(core(mut(coreDef(), (d) => (initiative(d).titleProperty = "title"))), "title_missing");
  has(core(mut(coreDef(), (d) => (d.types[1].timeProperty = null))), "time_required");
  has(core(mut(coreDef(), (d) => (d.types[1].timeProperty = "spend"))), "time_type");
  has(core(mut(coreDef(), (d) => (campaign(d).uniques = [["name", "ghost"]]))), "unique_missing");
});

test("属性：类型与标记", () => {
  const withProp = (p: ReturnType<typeof prop>) => core(mut(coreDef(), (d) => initiative(d).properties.push(p)));
  has(withProp(prop("notes", "long_text", { index: true })), "unindexable");
  has(withProp(prop("tags", "multi_select", { unique: true, options: [{ value: "a" }] })), "unindexable");
  has(withProp(prop("tier", "single_select")), "options_required");
  has(withProp(prop("tier", "single_select", { options: [{ value: "a" }, { value: "a" }] })), "option_dup");
  has(withProp(prop("st", "text", { transitions: { allowed: { a: ["b"] } } })), "transitions_type");
  has(withProp(prop("st", "single_select", { options: [{ value: "a" }], transitions: { allowed: { a: ["zzz"] } } })), "transitions_option");
  has(withProp(prop("n", "number", { min: 5, max: 1 })), "min_max");
  has(withProp(prop("code", "text", { pattern: "(a)\\1" })), "pattern_bad");
  has(withProp(prop("code", "text", { pattern: "a(?=b)" })), "pattern_bad");
  has(withProp(prop("code", "text", { pattern: "a".repeat(201) })), "pattern_bad");
  has(withProp(prop("code", "text", { pattern: "[" })), "pattern_bad");
  has(withProp(prop("religion", "text", { pii: "sensitive" })), "sensitive");
  assert.equal(regexProblem("^[A-Z]{2}\\d+$"), false);
  has(withProp(prop("code", "text", { pattern: "(a+)+$" })), "pattern_bad");
});

test("槽位上限在校验里：文本 6、数值 4、时间 2（事件时间占一个）、唯一 2", () => {
  const many = (type: ObjectTypeDef["properties"][number]["type"], n: number, extra = {}) => Array.from({ length: n }, (_, i) => prop(`p${i}`, type, { index: true, ...extra }));
  const at = (props: ObjectTypeDef["properties"], extra: Partial<ObjectTypeDef> = {}) => core(mut(coreDef(), (d) => Object.assign(initiative(d), { properties: [...initiative(d).properties, ...props] }, extra)));
  assert.ok(!codes(at(many("text", 6))).includes("too_many_indexes"));
  has(at(many("text", 7)), "too_many_indexes");
  assert.ok(!codes(at(many("number", 4))).includes("too_many_indexes"));
  has(at(many("currency", 5)), "too_many_indexes");
  assert.ok(!codes(at(many("datetime", 2))).includes("too_many_indexes"));
  has(at(many("date", 3)), "too_many_indexes");
  // 事件：时间属性占 d1，再加 2 个时间索引就超了
  has(core(mut(coreDef(), (d) => d.types[1].properties.push(prop("a", "date", { index: true }), prop("b", "date", { index: true })))), "too_many_indexes");
  assert.ok(!codes(at(many("text", 2, { unique: true, index: false }))).includes("too_many_uniques"));
  has(at(many("text", 2, { unique: true, index: false }), { uniques: [["key", "name"]] }), "too_many_uniques");
});

test("来源与存储：P0 来源类型只能实时；团队维护的类型不能有个人信息；映射与模板变量", () => {
  const stored = core(mut(coreDef(), (d) => (campaign(d).storage = "stored")));
  has(stored, "stored_unavailable");
  assert.equal(stored.find((i) => i.code === "stored_unavailable")!.message, "来源类型保持实时查询；要存进 Kumi 时在对话里确认同步就行，不用改定义");
  has(core(mut(coreDef(), (d) => initiative(d).properties.push(prop("owner_email", "email", { pii: "contact" })))), "native_pii");
  has(core(mut(coreDef(), (d) => (initiative(d).sources = campaign(d).sources))), "native_sources");
  has(core(mut(coreDef(), (d) => (campaign(d).sources = []))), "source_required");
  const src = (fn: (s: NonNullable<ObjectTypeDef["sources"]>[number]) => void) => core(mut(coreDef(), (d) => fn(campaign(d).sources![0])));
  has(src((s) => (s.items = "data")), "pointer");
  has(src((s) => (s.page!.param = "after")), "pointer");
  has(src((s) => (s.map.ghost = "/x")), "source_map_prop");
  has(src((s) => delete s.map.external_id), "source_map_pk");
  has(src((s) => (s.map.name = { path: "/name", regex: "(a)\\1" })), "pattern_bad");
  has(src((s) => (s.input.token = "{{secret.api_key}}")), "template_var");
  assert.ok(!codes(src((s) => (s.input.x = { nested: ["{{range.from}}", "{{object.name}}", "{{params.limit}}"] }))).includes("template_var"));
  has(src((s) => (s.filters = [{ property: "ghost", ops: ["eq"], param: "/filtering" }])), "source_map_prop");
  has(src((s) => (s.filters = [{ property: "name", ops: ["contains"], param: "/filtering", template: "{{object.name}}" }])), "template_var");
  assert.ok(!codes(src((s) => (s.filters = [{ property: "name", ops: ["contains"], param: "/filtering", template: "[{\"field\":\"name\",\"value\":\"{{value}}\"}]" }]))).includes("template_var"));
  has(src((s) => (s.input.v = "{{value}}")), "template_var");
  has(src((s) => (s.rangeChunkDays = 60)), "range_chunk");
});

test("关系：端点、外键必须对上目标主键", () => {
  has(core(mut(coreDef(), (d) => (d.links[0].to = "ghost"))), "unknown_type");
  has(core(mut(coreDef(), (d) => delete d.links[0].foreignKey)), "fk_required");
  has(core(mut(coreDef(), (d) => (d.links[0].foreignKey = { from: ["campaign_id"], to: ["external_id"] }))), "fk_target");
  has(core(mut(coreDef(), (d) => (d.links[0].foreignKey = { from: ["platform", "ghost"], to: ["platform", "external_id"] }))), "unknown_prop");
});

test("验证规则、说明、分组规则", () => {
  has(core(mut(coreDef(), (d) => (d.constraints[0].on = "ghost"))), "unknown_type");
  has(core(mut(coreDef(), (d) => (d.constraints[0].check = "  "))), "expr");
  has(core(mut(coreDef(), (d) => (d.constraints[0].check = "a == 1 ".repeat(200)))), "expr");
  has(core(mut(coreDef(), (d) => (d.guidance[0].text = "长".repeat(1001)))), "guidance_long");
  has(core(mut(coreDef(), (d) => (d.guidance[0].on = "ghost"))), "unknown_type");
  has(core(mut(coreDef(), (d) => (d.groupingRules![0].link = "ghost"))), "unknown_link");
  has(core(mut(coreDef(), (d) => (d.groupingRules![0].link = "spend_campaign"))), "grouping_manual");
  has(core(mut(coreDef(), (d) => (d.groupingRules![0].match.property = "ghost"))), "unknown_prop");
  has(core(mut(coreDef(), (d) => (d.groupingRules![0].match.regex = "(?<=x)y"))), "pattern_bad");
});

test("表达式检查可以注入：收到作用域（属性、关系、old、params）与期望类型", () => {
  const seen: { src: string; scope: Parameters<ExprCheck>[1]; expect?: string }[] = [];
  const hook: ExprCheck = (src, scope, expect) => {
    seen.push({ src, scope, expect });
    return src.includes("bogus") ? [{ message: "未知的函数「{name}」", params: { name: "bogus" } }] : [];
  };
  assert.deepEqual(core(coreDef(), hook), []);
  const c = seen.find((s) => s.src.startsWith("end_date"))!;
  assert.equal(c.expect, "boolean");
  assert.equal(c.scope.props.start_date, "date");
  assert.equal(c.scope.old, true);
  assert.deepEqual(Object.keys(c.scope.links!), ["initiative_campaigns"]);
  assert.equal(c.scope.links!.initiative_campaigns.utm_campaign, "text");
  const bad = core(mut(coreDef(), (d) => (d.constraints[0].check = "bogus(1)")), hook);
  assert.deepEqual(bad, [{ code: "expr", severity: "error", path: "constraints.dates_ordered.check", message: "未知的函数「{name}」", params: { name: "bogus" } }]);
  // 动作的前置条件可以用 params、object
  seen.length = 0;
  core(mut(coreDef(), (d) => (d.actions[0].preconditions = ["params.x > 0"])), hook);
  const a = seen.find((s) => s.src === "params.x > 0")!;
  assert.equal(a.scope.params, "any");
  assert.equal(a.scope.object!.name, "text");
  // derived 指标：属性是指标名，期望数值
  seen.length = 0;
  core(mut(coreDef(), (d) => d.metrics.push({ ...(d.metrics[1] as MetricDef), name: "double_spend", type: "derived", measure: undefined, expr: "spend_total * 2" })), hook);
  const dv = seen.find((s) => s.src === "spend_total * 2")!;
  assert.equal(dv.expect, "number");
  assert.equal(dv.scope.props.spend_total, "number");
});

test("度量与指标：引用、必填字段、时区、维度", () => {
  has(core(mut(coreDef(), (d) => (d.measures[0].on = "ghost"))), "unknown_type");
  has(core(mut(coreDef(), (d) => delete d.measures[0].property)), "measure_property");
  assert.ok(!codes(core(mut(coreDef(), (d) => d.measures.push({ name: "rows", on: "ad_spend_daily", agg: "count", title: "行数" })))).includes("measure_property"));
  has(core(mut(coreDef(), (d) => (d.measures[0].property = "ghost"))), "unknown_prop");
  has(core(mut(coreDef(), (d) => (d.measures[0].time = "platform"))), "time_type");
  has(core(mut(coreDef(), (d) => (roas(d).numerator = "ghost"))), "unknown_measure");
  has(core(mut(coreDef(), (d) => delete roas(d).denominator)), "metric_field");
  has(core(mut(coreDef(), (d) => (roas(d).timezone = "Mars/Base"))), "bad_timezone");
  has(core(mut(coreDef(), (d) => roas(d).dimensions.push("ghost"))), "unknown_dimension");
  has(core(mut(coreDef(), (d) => roas(d).dimensions.push("campaign.ghost"))), "unknown_dimension");
  // 维度可以经关系走两跳：花费 → 广告活动 → 营销活动
  assert.ok(!codes(core(mut(coreDef(), (d) => roas(d).dimensions.push("marketing_initiative.name", "initiative_campaigns")))).includes("unknown_dimension"));
  has(core(mut(coreDef(), (d) => (roas(d).counterpart = "ghost"))), "unknown_metric");
  has(core(mut(coreDef(), (d) => (roas(d).overrides = "x"))), "unknown_metric");
  has(core(mut(coreDef(), (d) => d.metrics.push({ reuse: "x" }))), "reuse_core");
  has(core(mut(coreDef(), (d) => d.metrics.push({ ...roas(d), name: "roas_boss", variantOf: "platform_roas" }))), "variant_fields");
  assert.ok(!codes(core(mut(coreDef(), (d) => d.metrics.push({ ...roas(d), name: "roas_boss", variantOf: "platform_roas", variantLabel: "老板版", reason: "含税" })))).includes("variant_fields"));
});

test("动作：只能改团队维护的类型；link 要手动关联；参数是 object", () => {
  has(core(mut(coreDef(), (d) => (d.actions[0].on = "campaign"))), "action_native");
  has(core(mut(coreDef(), (d) => Object.assign(d.actions[0], { op: "update", on: undefined }))), "action_on");
  has(core(mut(coreDef(), (d) => Object.assign(d.actions[0], { op: "link", link: "spend_campaign" }))), "action_link");
  assert.ok(!codes(core(mut(coreDef(), (d) => Object.assign(d.actions[0], { op: "link", link: "initiative_campaigns" })))).includes("action_link"));
  has(core(mut(coreDef(), (d) => (d.actions[0].parameters = { type: "array" }))), "action_params");
  has(core(mut(coreDef(), (d) => (d.actions[0].effects = [{ set: { ghost: "1" } }]))), "unknown_prop");
});

test("集成动作（P1）：可以作用在来源类型上，只做 update；绑定要是标准写动作、模板变量只认 object / params / setting；反向动作要在本体里", () => {
  const pause = {
    name: "pause_campaign",
    title: "暂停广告活动",
    on: "campaign",
    kind: "integration" as const,
    op: "update" as const,
    parameters: { type: "object", properties: {} },
    integration: [{ when: "platform == 'meta'", standard: "meta.update_campaign_status", input: { campaign_id: "{{object.external_id}}", status: "PAUSED" } }],
  };
  const ok = core(mut(coreDef(), (d) => d.actions.push(pause as never)));
  for (const c of ["action_native", "action_integration_op", "action_standard", "template_var", "action_inverse"]) assert.ok(!codes(ok).includes(c), `不应有 ${c}：${JSON.stringify(codes(ok))}`);
  has(core(mut(coreDef(), (d) => d.actions.push({ ...pause, op: "delete" } as never))), "action_integration_op");
  has(core(mut(coreDef(), (d) => d.actions.push({ ...pause, integration: [{ ...pause.integration[0], standard: "meta.list_campaigns" }] } as never))), "action_standard");
  has(core(mut(coreDef(), (d) => d.actions.push({ ...pause, integration: [{ ...pause.integration[0], input: { x: "{{range.from}}" } }] } as never))), "template_var");
  has(core(mut(coreDef(), (d) => d.actions.push({ ...pause, inverse: "ghost" } as never))), "action_inverse");
  // 内部动作仍然只能改团队维护的类型
  has(core(mut(coreDef(), (d) => d.actions.push({ ...pause, kind: "internal", integration: undefined } as never))), "action_native");
});

test("场景规则：不能有来源类型、扩展不能和公共本体重名、同名指标要复用或声明、验证规则只碰扩展属性", () => {
  has(scen(mut(scenarioDef(), (d) => d.types.push({ ...campaignType(), name: "big_promo.ads" }))), "scenario_source");
  has(scen(mut(scenarioDef(), (d) => d.extends!.campaign.properties.push(prop("status", "text")))), "extension_clash");
  has(scen(mut(scenarioDef(), (d) => (d.extends!.order = { properties: [prop("x", "text")] }))), "extends_uses");
  has(scen(mut(scenarioDef(), (d) => d.uses!.push("ghost"))), "unknown_type");
  // 没引用（uses）的公共类型看不到
  has(scen(mut(scenarioDef(), (d) => (d.links[0].to = "marketing_initiative"))), "unknown_type");
  // 同名指标
  has(scen(mut(scenarioDef(), (d) => (d.metrics = [{ ...coreDef().metrics[0] }]))), "metric_clash");
  has(scen(mut(scenarioDef(), (d) => (d.metrics = [{ ...(coreDef().metrics[0] as MetricDef), overrides: "platform_roas" }]))), "override_reason");
  const ok = scen(mut(scenarioDef(), (d) => (d.metrics = [{ ...(coreDef().metrics[0] as MetricDef), dimensions: ["platform"], overrides: "platform_roas", reason: "大促按 14 天" }])));
  assert.deepEqual(codes(ok), []);
  has(scen(mut(scenarioDef(), (d) => (d.metrics = [{ reuse: "ghost" }]))), "unknown_metric");
  // 场景验证规则作用在公共类型上时只能用扩展属性
  has(scen(mut(scenarioDef(), (d) => (d.constraints[0].check = "promo_tier != null && status == 'active'"))), "scenario_constraint");
  // 名字：场景里的名字带自己的前缀或不带；别的场景前缀不行
  has(scen(mut(scenarioDef(), (d) => (d.types[0].name = "other.target"))), "bad_name");
  has(validateDef(scenarioDef(), { layer: "scenario", slug: "X", core: coreDef() }), "bad_slug");
  has(scen(mut(scenarioDef(), (d) => (d.identityRules = [{ name: "email" }]))), "identity_core_only");
  has(core(mut(coreDef(), (d) => (d.uses = ["campaign"]))), "core_scenario_fields");
});

test("assignSlots：上限 6 / 4 / 2 / 2；事件时间固定 d1；唯一、index 优先，再主键、标题；已发布的不动", () => {
  const t: ObjectTypeDef = {
    ...initiativeType(),
    properties: [
      ...Array.from({ length: 8 }, (_, i) => prop(`t${i}`, "text", { index: true })),
      ...Array.from({ length: 5 }, (_, i) => prop(`n${i}`, "number", { index: true })),
      ...Array.from({ length: 3 }, (_, i) => prop(`d${i}`, "date", { index: true })),
      ...Array.from({ length: 3 }, (_, i) => prop(`u${i}`, "text", { unique: true })),
      prop("key", "text"),
      prop("name", "text"),
    ],
  };
  const out = assignSlots(undefined, t);
  const slots = out.properties.map((p) => p.slot).filter(Boolean) as string[];
  assert.equal(new Set(slots).size, slots.length, "不重复");
  assert.equal(slots.filter((s) => s.startsWith("t")).length, 6);
  assert.equal(slots.filter((s) => s.startsWith("n")).length, 4);
  assert.equal(slots.filter((s) => s.startsWith("d")).length, 2);
  assert.equal(slots.filter((s) => s.startsWith("u")).length, 2);
  // index 先占满文本槽，主键与标题就没有了
  assert.equal(out.properties.find((p) => p.name === "key")!.slot, undefined);

  // 主键、标题在有空位时也占槽；数值槽给 boolean；不能索引的类型不占
  const small = assignSlots(undefined, { ...initiativeType(), properties: [...initiativeType().properties, prop("vip", "boolean", { index: true }), prop("memo", "long_text")] });
  const slotOf = (o: ObjectTypeDef, n: string) => o.properties.find((p) => p.name === n)!.slot;
  assert.equal(slotOf(small, "vip"), "n1");
  assert.equal(slotOf(small, "key"), "t1");
  assert.equal(slotOf(small, "name"), "t2");
  assert.equal(slotOf(small, "memo"), undefined);
  assert.equal(slotKindOf("json"), null);
  assert.equal(slotKindOf("identifier"), "t");

  // 事件
  const ev = assignSlots(undefined, { ...spendType(), properties: [prop("other", "date", { index: true }), ...spendType().properties] });
  assert.equal(slotOf(ev, "date"), "d1");
  assert.equal(slotOf(ev, "other"), "d2");

  // 已发布的槽位不动：前面插入新的 index 属性，旧的仍保留原槽位；去掉 unique 释放 u 槽
  const v1 = assignSlots(undefined, { ...initiativeType(), properties: [prop("key", "text"), prop("name", "text", { index: true }), prop("code", "text", { unique: true }), prop("start_date", "date")] });
  assert.equal(slotOf(v1, "name"), "t1");
  assert.equal(slotOf(v1, "code"), "u1");
  const v2 = assignSlots(v1, {
    ...initiativeType(),
    properties: [prop("region", "text", { index: true }), prop("key", "text"), prop("name", "text", { index: true }), prop("code", "text"), prop("sku", "text", { unique: true }), prop("start_date", "date")],
  });
  assert.equal(slotOf(v2, "name"), "t1");
  assert.equal(slotOf(v2, "region"), "t3", "t2 已被主键 key 占用");
  assert.equal(slotOf(v2, "key"), "t2");
  assert.equal(slotOf(v2, "code"), undefined, "不再唯一、也没有 index：u1 释放");
  assert.equal(slotOf(v2, "sku"), "u1");
  // 组合唯一的槽位跟着组走
  const c1 = assignSlots(undefined, { ...initiativeType(), uniques: [["key", "name"]] });
  assert.deepEqual(c1.uniqueSlots, ["u1"]);
  const c2 = assignSlots(c1, { ...initiativeType(), properties: [...initiativeType().properties, prop("code", "text", { unique: true })], uniques: [["name", "key"]] });
  assert.deepEqual(c2.uniqueSlots, ["u1"]);
  assert.equal(slotOf(c2, "code"), "u2");
});

test("objectId / keyOf：确定性、前导零保留、超长取哈希、缺值为 null、自动主键", () => {
  const id = objectId("ws1", "campaign", "meta|123");
  assert.match(id, /^o[a-z2-7]{20}$/);
  assert.equal(id, objectId("ws1", "campaign", "meta|123"));
  assert.notEqual(id, objectId("ws2", "campaign", "meta|123"));
  const t = campaignType();
  assert.equal(keyOf(t, { platform: "meta", external_id: "00123" }), "meta|00123");
  assert.equal(keyOf(t, { platform: "a|b", external_id: 5 }), "a%7Cb|5");
  assert.equal(keyOf(t, { platform: "meta" }), null);
  assert.equal(keyOf(t, { platform: "meta", external_id: "" }), null);
  const long = keyOf(t, { platform: "meta", external_id: "x".repeat(300) })!;
  assert.match(long, /^h:[0-9a-f]{64}$/);
  assert.equal(keyOf({ primaryKey: ["_auto"] }, { _key: "uuid-1" }), "uuid-1");
});

test("sha256 / base32 / 规范化 JSON", () => {
  for (const s of ["", "abc", "中文\n", "a".repeat(55), "a".repeat(64), "x".repeat(1000)]) assert.equal(sha256Hex(s), createHash("sha256").update(s).digest("hex"));
  assert.equal(base32(new TextEncoder().encode("foobar")), "mzxw6ytboi");
  assert.equal(canonicalJson({ b: 1, a: { d: undefined, c: [1, undefined] } }), '{"a":{"c":[1,null]},"b":1}');
});

test("名字：场景前缀、解析引用（场景自己的、公共本体的要先 uses、复用的指标）", () => {
  assert.equal(scopedName("scenario", "big_promo", "target"), "big_promo.target");
  assert.equal(scopedName("scenario", "big_promo", "big_promo.target"), "big_promo.target");
  assert.equal(scopedName("core", "core", "campaign"), "campaign");
  assert.ok(isValidName("scenario", "big_promo", "big_promo.target"));
  assert.ok(!isValidName("core", "core", "big_promo.target"));
  const scope = { layer: "scenario" as const, slug: "big_promo", core: coreDef() };
  assert.deepEqual(resolveName(scenarioDef(), scope, "target"), { name: "big_promo.target", layer: "scenario" });
  assert.deepEqual(resolveName(scenarioDef(), scope, "campaign"), { name: "campaign", layer: "core" });
  assert.equal(resolveName(scenarioDef(), scope, "ad_spend_daily"), null);
  assert.deepEqual(resolveName(scenarioDef(), scope, "platform_roas", "metric"), { name: "platform_roas", layer: "core" });
  assert.deepEqual(resolveName(scenarioDef(), scope, "spend", "measure"), { name: "spend", layer: "core" });
  assert.equal(resolveName(coreDef(), { layer: "core", slug: "core" }, "target"), null);
});

test("lint：缺主键 / 标题、关系没依据、指标缺时区币种、含糊命名、孤立类型、指标引用、同义重复、敏感属性", () => {
  const l = (fn: (d: OntologyDef) => void) => codes(lintDef(mut(coreDef(), fn)));
  assert.ok(l((d) => (d.types[0].primaryKey = [])).includes("lint_no_pk"));
  assert.ok(l((d) => (d.types[0].titleProperty = "")).includes("lint_no_title"));
  assert.ok(l((d) => delete (d.links[1] as Partial<OntologyDef["links"][number]>).basis).includes("lint_no_basis"));
  assert.ok(l((d) => delete d.links[0].foreignKey).includes("lint_no_basis"));
  assert.ok(l((d) => (roas(d).timezone = "")).includes("lint_no_timezone"));
  assert.ok(l((d) => delete (d.metrics[1] as MetricDef).currency).includes("lint_no_currency"));
  assert.ok(l((d) => initiative(d).properties.push(prop("value", "number"))).includes("lint_vague_name"));
  assert.ok(l((d) => d.types.push({ ...initiativeType(), name: "lonely" })).includes("lint_orphan"));
  assert.ok(l((d) => (roas(d).numerator = "ghost")).includes("lint_unknown_measure"));
  assert.ok(l((d) => roas(d).dimensions.push("ghost")).includes("lint_unknown_dimension"));
  assert.ok(l((d) => (roas(d).counterpart = "ghost")).includes("lint_unknown_metric"));
  assert.ok(l((d) => d.metrics.push({ ...roas(d), name: "roas2", synonyms: [] })).includes("lint_duplicate_metric"));
  assert.ok(l((d) => d.metrics.push({ ...roas(d), name: "roas_boss", title: "老板版", synonyms: [] })).includes("lint_duplicate_metric"), "同口径也算");
  assert.ok(!l((d) => d.metrics.push({ ...roas(d), name: "roas_boss", title: "老板版", synonyms: [], variantOf: "platform_roas" })).includes("lint_duplicate_metric"));
  assert.ok(l((d) => initiative(d).properties.push(prop("health", "text", { pii: "sensitive" }))).includes("lint_sensitive"));
  // 草稿不完整也不抛错
  assert.doesNotThrow(() => lintDef({ types: [{ name: "x" }] } as unknown as OntologyDef));
});

test("标准读动作：每个平台的动作都在，分页指针以 / 开头", () => {
  assert.ok(standardAction("meta", "get_insights"));
  assert.equal(standardAction("google_ads", "search")!.rangeChunkDays, 7);
  assert.equal(standardAction("shopify", "list_orders")!.page.param, "/variables/after");
  assert.equal(standardAction("shopify", "graphql"), undefined, "Shopify 不提供通用 graphql 读动作");
  for (const a of STANDARD_ACTIONS) if (a.page.style !== "none") for (const p of [a.page.param, a.page.next, a.page.hasNext, a.page.total].filter(Boolean)) assert.match(p!, /^\//);
});

test("lint：类型、关系、指标、验证规则缺业务说明时各给一条提醒（列出标题），不阻止发布", () => {
  const d = mut(coreDef(), (x) => {
    for (const t of x.types) delete t.description;
    for (const l of x.links) delete l.description;
    for (const m of x.metrics) if ("name" in m) m.description = "";
    for (const c of x.constraints) delete c.description;
  });
  const miss = lintDef(d).filter((i) => i.code === "lint_no_description");
  assert.ok(miss.every((i) => i.severity === "warn"));
  assert.deepEqual(miss.map((i) => i.path), ["types", "links", "metrics", "constraints"].filter((k) => (d as unknown as Record<string, unknown[]>)[k].length));
  const types = miss.find((i) => i.path === "types")!;
  assert.equal(types.params?.n, d.types.length);
  assert.ok(String(types.params?.names).includes(d.types[0].title), "列出的是标题，不是标识");
  // 都写了说明：没有这条提醒；停用的类型不算
  const full = mut(d, (x) => {
    for (const t of x.types) t.description = "业务说明";
    for (const l of x.links) l.description = "业务说明";
    for (const m of x.metrics) if ("name" in m) m.description = "业务说明";
    for (const c of x.constraints) c.description = "业务说明";
    x.types.push({ ...initiativeType(), name: "old_one", retired: true, description: undefined });
  });
  assert.deepEqual(lintDef(full).filter((i) => i.code === "lint_no_description"), []);
});
