/**
 * 变更分类（计划 §A.7 classifyChange 规则逐类）、mustReview、指标版本只在口径字段变化时 +1、定义哈希。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { classifyChange, mustReview, nameLooksPersonal, samplesLookPersonal } from "../shared/ontology/classify.ts";
import { diffDefs, normalizeChange } from "../shared/ontology/diff.ts";
import { bumpMetricVersions, definitionHash } from "../shared/ontology/version.ts";
import type { ChangeOp, MetricDef, OntologyDef } from "../shared/ontology/types.ts";
import { coreDef, scenarioDef, mut, prop, campaignType, initiativeType } from "./helpers/ontology-defs.ts";

const pub = coreDef();
const cls = (c: Omit<ChangeOp, "id" | "group"> & Partial<ChangeOp>, published: OntologyDef | null = pub, layer: "core" | "scenario" = "core") => classifyChange(normalizeChange(c), published, layer);
const only = (a: OntologyDef, b: OntologyDef) => {
  const cs = diffDefs(a, b);
  assert.equal(cs.length, 1, JSON.stringify(cs));
  return cs[0];
};

test("auto：加可选的非个人信息属性", () => {
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "objective", value: prop("objective", "text") }), "auto");
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "budget", value: prop("budget", "currency"), evidence: { samples: ["100", "200"] } }), "auto");
  // 必填、唯一、名字像个人信息、样本像个人信息、标了 pii → review
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "objective", value: prop("objective", "text", { required: true }) }), "review");
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "code", value: prop("code", "text", { unique: true }) }), "review");
  for (const n of ["email", "contact_phone", "mobile", "shipping_address", "birthday", "openid", "first_name", "customerName"])
    assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: n, value: prop(n, "text") }), "review", n);
  assert.equal(cls({ op: "add", kind: "property", type: "person", name: "name", value: prop("name", "text") }, null), "review", "人类型上的 name");
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "owner", value: prop("owner", "text"), evidence: { samples: ["a@b.com"] } }), "review");
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "owner", value: prop("owner", "text"), evidence: { preview: ["13800138000"] } }), "review");
  assert.equal(cls({ op: "add", kind: "property", type: "campaign", name: "owner", value: prop("owner", "text", { pii: "personal" }) }), "review", "来源类型上的个人信息属性：评审");
  // 扩展属性同理
  assert.equal(cls({ op: "add", kind: "extension", type: "campaign", name: "promo_tier", value: prop("promo_tier", "text") }, scenarioDef(), "scenario"), "auto");
});

test("auto：加同义词；删同义词 review", () => {
  const c = only(pub, mut(pub, (d) => d.types[0].synonyms!.push("广告计划")));
  assert.equal(classifyChange(c, pub, "core"), "auto");
  const m = only(pub, mut(pub, (d) => (d.metrics[0] as MetricDef).synonyms!.push("回报率")));
  assert.equal(classifyChange(m, pub, "core"), "auto", "指标的同义词也是 auto");
  const r = only(pub, mut(pub, (d) => (d.types[0].synonyms = [])));
  assert.equal(classifyChange(r, pub, "core"), "review");
});

test("auto：补空着的说明（≤ 300 字）；改已有说明、超长、删除 review", () => {
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.types[0].properties[0].description = "广告平台"))), pub, "core"), "auto");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.types[0].description = "长".repeat(301)))), pub, "core"), "review");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.description = "改了"))), pub, "core"), "review");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => delete d.description)), pub, "core"), "review");
});

test("auto：说明 / 验证规则只改了触发词（P1 E3）；连带改了别的、新增、删除仍 review", () => {
  const g = only(pub, mut(pub, (d) => (d.guidance[0].triggers = ["日元", "JPY"])));
  assert.equal(g.kind, "guidance");
  assert.equal(classifyChange(g, pub, "core"), "auto", "加触发词");
  const withT = mut(pub, (d) => (d.guidance[0].triggers = ["日元"]));
  assert.equal(classifyChange(only(withT, mut(withT, (d) => (d.guidance[0].triggers = ["日元", "円"]))), withT, "core"), "auto", "改触发词");
  // 收窄（Semantica 建议 4）：触发词去掉、换成少的 → review（问到原来的词不再提醒）
  assert.equal(classifyChange(only(withT, mut(withT, (d) => delete d.guidance[0].triggers)), withT, "core"), "review", "去掉触发词");
  const two = mut(pub, (d) => (d.guidance[0].triggers = ["日元", "円"]));
  assert.equal(classifyChange(only(two, mut(two, (d) => (d.guidance[0].triggers = ["日元"]))), two, "core"), "review", "触发词收窄成真子集");
  assert.equal(classifyChange(only(two, mut(two, (d) => (d.guidance[0].triggers = ["日元", "JPY"]))), two, "core"), "review", "换掉一个触发词");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => ((d.guidance[0].triggers = ["日元"]), (d.guidance[0].text = "改了")))), pub, "core"), "review", "连带改了正文");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.guidance[0].metric = "platform_roas"))), pub, "core"), "review", "改挂在哪里");
  const c = only(pub, mut(pub, (d) => (d.constraints[0].triggers = ["日期"])));
  assert.equal(c.kind, "constraint");
  assert.equal(classifyChange(c, pub, "core"), "auto", "验证规则只加触发词");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => ((d.constraints[0].triggers = ["日期"]), (d.constraints[0].severity = "warn")))), pub, "core"), "review");
  assert.equal(cls({ op: "add", kind: "guidance", name: "new_note", value: { name: "new_note", text: "x", triggers: ["a"] } }), "review", "新增说明");
});

test("auto：单选属性加选项（只放宽）；去选项、改别的 review", () => {
  assert.equal(classifyChange(only(pub, mut(pub, (d) => d.types[0].properties[3].options!.push({ value: "deleted" }))), pub, "core"), "auto");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => d.types[0].properties[3].options!.pop())), pub, "core"), "review");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.types[0].properties[3].options!.push({ value: "x" }), (d.types[0].properties[3].required = true)))), pub, "core"), "review");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.types[0].properties[2].maxLength = 10))), pub, "core"), "review", "收紧");
});

test("收窄一律 review（Semantica 建议 4）：选项、关系端点、基数、同义词、触发词收成真子集，字段从有值改成空", () => {
  const review = (label: string, b: OntologyDef, a: OntologyDef = pub) => {
    const cs = diffDefs(a, b);
    assert.ok(cs.length > 0, label);
    for (const c of cs) assert.equal(classifyChange(c, a, "core"), "review", `${label}：${c.kind}/${c.op}`);
  };
  review("单选选项收窄", mut(pub, (d) => (d.types[0].properties[3].options = d.types[0].properties[3].options!.slice(0, 1))));
  review("关系端点收窄（换成另一个类型）", mut(pub, (d) => (d.links[1].to = "ad_spend_daily")));
  review("基数收窄（一对多 → 一对一）", mut(pub, (d) => (d.links[1].cardinality = "one_to_one")));
  review("外键关系基数收窄", mut(pub, (d) => (d.links[0].cardinality = "one_to_one")));
  review("同义词收窄", mut(pub, (d) => (d.types[0].synonyms = d.types[0].synonyms!.slice(0, 1))), mut(pub, (d) => d.types[0].synonyms!.push("广告计划")));
  review("指标维度收窄", mut(pub, (d) => ((d.metrics[1] as MetricDef).dimensions = ["platform"])));
  review("指标说明从有值改成空", mut(pub, (d) => ((d.metrics[0] as MetricDef).description = "")));
  review("本体说明从有值改成空", mut(pub, (d) => (d.description = "")));
  review("属性说明从有值改成空", mut(pub, (d) => (d.types[0].properties[2].description = "")), mut(pub, (d) => (d.types[0].properties[2].description = "活动名称")));
  review("来源映射少了一个键", mut(pub, (d) => delete (d.types[0].sources![0].map as Record<string, unknown>).status));
  review("验证规则只剩部分触发词", mut(pub, (d) => (d.constraints[0].triggers = ["日期"])), mut(pub, (d) => (d.constraints[0].triggers = ["日期", "结束"])));
});

test("auto：加外键关系且两端都已发布；手动关联、端点未发布 review", () => {
  const fk = { name: "spend_campaign2", from: "ad_spend_daily", to: "campaign", title: "t", inverseTitle: "i", cardinality: "many_to_one" as const, basis: "foreign_key" as const, foreignKey: { from: ["platform", "campaign_id"], to: ["platform", "external_id"] } };
  assert.equal(cls({ op: "add", kind: "link", name: fk.name, value: fk }), "auto");
  assert.equal(cls({ op: "add", kind: "link", name: fk.name, value: { ...fk, to: "order" } }), "review");
  assert.equal(cls({ op: "add", kind: "link", name: fk.name, value: fk }, null), "review", "从未发布");
  assert.equal(cls({ op: "add", kind: "link", name: fk.name, value: { ...fk, basis: "manual" } }), "review");
  assert.equal(cls({ op: "update", kind: "link", name: "spend_campaign", value: { ...fk, basis: "id_rule" } }), "review", "关系依据改动");
  // 场景：引用（uses）的公共类型视为已发布
  const sfk = { ...fk, name: "target_campaign", from: "big_promo.target", to: "campaign" };
  assert.equal(cls({ op: "add", kind: "link", name: sfk.name, value: sfk }, scenarioDef(), "scenario"), "auto");
});

test("owner：来源类型改成落盘、团队维护的类型加 contact / personal 属性、改 piiAccess", () => {
  assert.equal(cls({ op: "add", kind: "type", name: "orders", value: { ...campaignType(), name: "orders", storage: "stored" } }), "owner");
  assert.equal(classifyChange(only(pub, mut(pub, (d) => (d.types[0].storage = "stored"))), pub, "core"), "owner");
  assert.equal(cls({ op: "add", kind: "property", type: "marketing_initiative", name: "owner_email", value: prop("owner_email", "email", { pii: "contact" }) }), "owner");
  assert.equal(cls({ op: "update", kind: "property", type: "marketing_initiative", name: "name", value: prop("name", "text", { pii: "personal" }), before: prop("name", "text") }), "owner");
  assert.equal(cls({ op: "add", kind: "type", name: "member", value: { ...initiativeType(), name: "member", properties: [prop("key", "text"), prop("phone", "phone", { pii: "contact" })] } }), "owner");
  assert.equal(cls({ op: "add", kind: "extension", type: "campaign", name: "manager", value: prop("manager", "text", { pii: "personal" }) }, scenarioDef(), "scenario"), "owner");
  assert.equal(cls({ op: "update", kind: "setting", name: "piiAccess", value: ["u1"] }), "owner");
  assert.equal(cls({ op: "update", kind: "setting", name: "autoApply", value: false }), "review");
});

test("review：指标、度量、验证规则、动作、身份规则、分组规则、来源映射、类型、任何删除", () => {
  const reviewOnly: [string, OntologyDef][] = [
    ["metric", mut(pub, (d) => ((d.metrics[0] as MetricDef).timezone = "UTC"))],
    ["metric add", mut(pub, (d) => d.metrics.push({ ...(d.metrics[1] as MetricDef), name: "spend2" }))],
    ["measure", mut(pub, (d) => (d.measures[0].filter = "platform == 'meta'"))],
    ["constraint", mut(pub, (d) => d.constraints.push({ ...d.constraints[0], name: "c2" }))],
    ["action", mut(pub, (d) => (d.actions[0].title = "建"))],
    ["identity", mut(pub, (d) => (d.identityRules = [{ name: "email" }]))],
    ["grouping", mut(pub, (d) => (d.groupingRules![0].match.prefix = "11_"))],
    ["source", mut(pub, (d) => (d.types[0].sources![0].map.name = "/title"))],
    ["source add", mut(pub, (d) => d.types[0].sources!.push({ ...d.types[0].sources![0], id: "g" }))],
    ["type add", mut(pub, (d) => d.types.push({ ...initiativeType(), name: "budget" }))],
    ["remove property", mut(pub, (d) => d.types[0].properties.pop())],
    ["remove type", mut(pub, (d) => d.types.pop())],
    ["guidance", mut(pub, (d) => (d.guidance[0].text = "x"))],
    ["pii change", mut(pub, (d) => (d.types[0].properties[2].pii = "personal"))],
  ];
  for (const [label, b] of reviewOnly) for (const c of diffDefs(pub, b)) assert.equal(classifyChange(c, pub, "core"), "review", label);
});

test("mustReview：指标 / 身份 / 分组 / 动作分组，以及涉及个人信息的", () => {
  const m = (c: Omit<ChangeOp, "id" | "group">) => mustReview(normalizeChange(c));
  assert.ok(m({ op: "add", kind: "metric", name: "x" }));
  assert.ok(m({ op: "add", kind: "measure", name: "x" }));
  assert.ok(m({ op: "add", kind: "identityRule", name: "x" }));
  assert.ok(m({ op: "add", kind: "groupingRule", name: "x" }));
  assert.ok(m({ op: "add", kind: "action", name: "x" }));
  assert.ok(m({ op: "add", kind: "property", type: "campaign", name: "x", value: prop("x", "text", { pii: "personal" }) }));
  assert.ok(m({ op: "update", kind: "property", type: "campaign", name: "x", value: prop("x", "text"), before: prop("x", "text", { pii: "contact" }) }));
  assert.ok(m({ op: "update", kind: "setting", name: "piiAccess", value: [] }));
  assert.ok(!m({ op: "add", kind: "property", type: "campaign", name: "x", value: prop("x", "text") }));
  assert.ok(!m({ op: "add", kind: "guidance", name: "x" }));
  assert.ok(nameLooksPersonal("member_name") && !nameLooksPersonal("campaign_name") && !nameLooksPersonal("name", "campaign"));
  assert.ok(samplesLookPersonal(["+81 90 1234 5678"]) && !samplesLookPersonal(["00123", "act_123456789"]));
});

test("指标版本：口径字段变了 +1；只改标题、说明、同义词、格式、粒度不加；新指标为 1；derived 跟着被引用的指标", () => {
  const a = mut(coreDef(), (d) => {
    (d.metrics[0] as MetricDef).version = 2;
    d.metrics.push({ ...(d.metrics[1] as MetricDef), name: "double_spend", type: "derived", measure: undefined, expr: "spend_total * 2", version: 1 });
  });
  const same = (fn: (d: OntologyDef) => void) => bumpMetricVersions(a, mut(a, fn));
  assert.deepEqual(same(() => {}), { platform_roas: 2, spend_total: 1, double_spend: 1 });
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).title = "ROAS")).platform_roas, 2);
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).description = "x")).platform_roas, 2);
  assert.equal(same((d) => (d.metrics[0] as MetricDef).synonyms!.push("x")).platform_roas, 2);
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).format = "number")).platform_roas, 2);
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).grains = ["day"])).platform_roas, 2);
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).timezone = "UTC")).platform_roas, 3);
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).currency = "JPY")).platform_roas, 3);
  assert.equal(same((d) => (d.metrics[0] as MetricDef).dimensions.pop()).platform_roas, 3);
  assert.equal(same((d) => ((d.metrics[0] as MetricDef).attribution = { model: "last" })).platform_roas, 3);
  // 度量的过滤变了：用到它的指标都 +1
  const f = same((d) => (d.measures[0].filter = "platform == 'meta'"));
  assert.deepEqual(f, { platform_roas: 3, spend_total: 2, double_spend: 2 });
  assert.equal(same((d) => ((d.metrics[2] as MetricDef).expr = "spend_total * 3")).double_spend, 2);
  assert.equal(same((d) => d.metrics.push({ ...(d.metrics[1] as MetricDef), name: "new_one" })).new_one, 1);
  assert.deepEqual(bumpMetricVersions(null, coreDef()), { platform_roas: 1, spend_total: 1 });
});

test("definitionHash：键顺序无关、16 位；构建元数据不算", () => {
  const h = definitionHash(coreDef());
  assert.match(h, /^[0-9a-f]{16}$/);
  const reordered = JSON.parse(JSON.stringify(coreDef(), Object.keys(coreDef()).reverse())) as OntologyDef;
  assert.equal(definitionHash({ ...reordered, ...coreDef() }), h);
  assert.equal(definitionHash({ ...coreDef(), build: { step: 6 }, profiles: { a: {} }, reviewed: { x: { by: "u", at: 1, verdict: "approve" } } }), h);
  assert.notEqual(definitionHash(mut(coreDef(), (d) => (d.guidance[0].text = "x"))), h);
});

test("分群（N1）：新增 auto（确认即生效）；改、删 review；diff / apply 往返，availability 不进差异", async () => {
  const { applyChanges } = await import("../shared/ontology/diff.ts");
  const seg = { name: "high_potential", title: "高潜活动", on: "campaign", where: "metric('platform_roas') > 3" };
  const a = pub;
  const b = mut(pub, (d) => (d.segments = [seg]));
  const add = only(a, b);
  assert.equal(add.kind, "segment");
  assert.equal(add.op, "add");
  assert.equal(add.group, "metric");
  assert.equal(classifyChange(add, a, "core"), "auto");
  assert.equal(mustReview(add), false, "新增分群不标「必须评审」");
  const c = mut(b, (d) => (d.segments![0].where = "metric('platform_roas') > 2"));
  const upd = only(b, c);
  assert.equal(upd.op, "update");
  assert.equal(classifyChange(upd, b, "core"), "review");
  assert.equal(mustReview(upd), true);
  const rm = only(b, a);
  assert.equal(rm.op, "remove");
  assert.equal(classifyChange(rm, b, "core"), "review");
  // 服务端写回的 availability 不算变化，应用变更时保留
  const withAvail = mut(b, (d) => (d.segments![0].availability = { live: false, reason: "x" }));
  assert.deepEqual(diffDefs(b, withAvail), []);
  const applied = applyChanges(withAvail, [upd]);
  assert.equal(applied.segments![0].where, "metric('platform_roas') > 2");
  assert.deepEqual(applied.segments![0].availability, { live: false, reason: "x" });
  assert.deepEqual(applyChanges(b, [rm]).segments ?? [], []);
  assert.deepEqual(applyChanges(a, [add]).segments, [seg]);
});
