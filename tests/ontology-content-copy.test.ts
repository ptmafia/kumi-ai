// 概览、数据接入、主行动区、新建 Agent 的默认指令、状态标签按本体实际的内容生成（真实模型走查 8：从零搭建的本体处处是 DTC 文案）。
// 三种情况：模板起步（DTC，全是平台来源 + 营销活动）、从零搭建（只有上传的达人、合作）、两者混合。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentDefaults, dataModeOf, dataOriginLine, draftPrefill, groupingPhrase, publishWhy, reviewWhy } from "../src/features/ontology/contentModel.ts";
import type { ChangeOp, MetricDef, ObjectTypeDef, OntologyDef } from "../shared/ontology/types.ts";

const dtc = JSON.parse(readFileSync(new URL("./fixtures/ontology/dtc-core.json", import.meta.url), "utf8")) as OntologyDef;
const native = (name: string, title: string): ObjectTypeDef => ({ name, title, kind: "entity", origin: "native", primaryKey: ["_auto"], titleProperty: "name", properties: [{ name: "name", title: "名称", type: "text" } as never], storage: "native" as never });
const metric = (name: string, title: string): MetricDef => ({ name, title, type: "ratio", numerator: "cost", denominator: "engagements", dimensions: ["influencer.platform"] }) as unknown as MetricDef;
const scratch: OntologyDef = {
  ...dtc,
  types: [native("influencer", "达人"), native("collaboration", "合作")],
  links: [{ name: "collab_influencer", title: "属于", from: "collaboration", to: "influencer", cardinality: "many_to_one", basis: "foreign_key" } as never],
  constraints: [],
  guidance: [],
  measures: [],
  metrics: [metric("cost_per_engagement", "单次互动成本"), metric("cpm", "千次曝光成本")],
  actions: [],
};
const mixed: OntologyDef = { ...dtc, types: [...dtc.types, native("influencer", "达人")], metrics: [...dtc.metrics, metric("cost_per_engagement", "单次互动成本")] };
const DTC_WORDS = /ROAS|双 11|广告活动|营销活动|订单|新客|平台对账/;

test("数据状态标签：只有平台来源是只实时查询，只有上传的数据是导入到 Kumi，两者都有写清两种", () => {
  assert.equal(dataModeOf({ ...dtc, types: dtc.types.filter((x) => x.origin === "source") }).key, "live");
  assert.equal(dataModeOf(scratch).key, "stored");
  assert.equal(dataModeOf(scratch).label, "导入到 Kumi");
  assert.equal(dataModeOf(mixed).key, "mixed");
  assert.equal(dataModeOf({ ...scratch, types: [] }).key, null);
  // 场景用的公共类型也算
  assert.equal(dataModeOf({ ...scratch, types: [], uses: ["influencer"] }, scratch).key, "stored");
});

test("分组规则的说法只在定义里有「团队维护的类型 ← 别的类型」的手动关联时出现", () => {
  assert.equal(groupingPhrase(dtc), "把广告活动归到营销活动");
  assert.equal(groupingPhrase(scratch), null);
  assert.equal(groupingPhrase(mixed), "把广告活动归到营销活动");
});

test("主行动区：发布说明与交给构建助手的预填，从零搭建时不出现 DTC 的说法", () => {
  assert.match(publishWhy(dtc), /把广告活动归到营销活动/);
  assert.doesNotMatch(publishWhy(scratch), DTC_WORDS);
  assert.match(draftPrefill(dtc), /把广告活动归到营销活动/);
  assert.doesNotMatch(draftPrefill(scratch), DTC_WORDS);
  assert.doesNotMatch(draftPrefill(scratch), /模板/);
  assert.match(draftPrefill(mixed), /营销起步模板/);
});

test("待处理的说明从这次的修改里推出来：只写真有的那几类", () => {
  const op = (group: ChangeOp["group"], kind: ChangeOp["kind"] = "metric"): ChangeOp => ({ id: group + kind, op: "add", kind, name: "x", group });
  assert.equal(reviewWhy([op("metric"), op("structure", "type")], scratch), "助手提的指标口径要先评审通过才能发布：在下面「待处理」里「全部通过」，或「发起评审」请同事看。");
  assert.match(reviewWhy([op("grouping", "groupingRule"), op("identity", "identityRule"), op("action", "action")], dtc), /把广告活动归到营销活动的规则、身份识别规则、动作/);
  assert.doesNotMatch(reviewWhy([op("metric")], scratch), DTC_WORDS);
  // 只有个人信息字段要评审
  assert.match(reviewWhy([{ ...op("structure", "property"), value: { name: "phone", title: "手机号", type: "text", pii: "contact" } }], scratch), /个人信息字段/);
  assert.match(reviewWhy([], scratch), /助手提的修改/);
});

test("数据从哪来：只有上传的数据时写「数据来源：你上传的文件」；有平台来源时不写这一句", () => {
  assert.equal(dataOriginLine(scratch), "这套本体的数据来源：你上传的文件。");
  assert.equal(dataOriginLine(dtc), null);
  assert.equal(dataOriginLine(mixed), null);
});

test("数据从哪来：Kumi 表单 / 落地页写入的类型不说成上传的文件", () => {
  const forms: OntologyDef = { ...scratch, types: [native("form_response", "表单回复"), native("lead", "线索")] };
  assert.equal(dataOriginLine(forms), "这套本体的数据来源：Kumi 表单。");
  const pages: OntologyDef = { ...scratch, types: [native("landing_page", "落地页"), native("landing_page_daily_stats", "落地页每日数据")] };
  assert.equal(dataOriginLine(pages), "这套本体的数据来源：Kumi 落地页。");
  const all: OntologyDef = { ...scratch, types: [...forms.types, ...pages.types, ...scratch.types] };
  assert.equal(dataOriginLine(all), "这套本体的数据来源：Kumi 表单、Kumi 落地页、你上传的文件。");
  // 场景引用的公共类型也算
  assert.equal(dataOriginLine({ ...scratch, types: [], uses: ["lead"] }, forms), "这套本体的数据来源：Kumi 表单。");
});

test("新建 Agent 的默认说明、指令按本体的类型和指标生成；从零搭建时没有 ROAS、双 11", () => {
  const s = agentDefaults(scratch, null, ["上个月各平台达人的单次互动成本是多少？", "b", "c", "d", "e"]);
  assert.doesNotMatch(s.prompt + s.description, DTC_WORDS);
  assert.match(s.prompt, /达人、合作/);
  assert.match(s.prompt, /单次互动成本/);
  assert.match(s.prompt, /你上传的数据|团队上传/);
  assert.match(s.prompt, /标题/);
  assert.match(s.description, /单次互动成本/);
  assert.deepEqual(s.starters, ["上个月各平台达人的单次互动成本是多少？", "b", "c", "d"]);
  const d = agentDefaults(dtc, null, []);
  assert.match(d.prompt, /ROAS/);
  assert.match(d.prompt, /Meta/);
  const m = agentDefaults(mixed, null, []);
  assert.match(m.prompt, /达人/);
  assert.match(m.prompt, /Shopify/);
  assert.match(m.prompt, /团队/);
  // 没有基准问题时开场问题按定义举例
  assert.ok(agentDefaults(scratch, null, []).starters.length > 0);
});

test("待处理里有要所有者同意保存的条目：说明写按钮上的「同意保存」，不写「全部通过」（走查 11 G1）", () => {
  const pii: ChangeOp = { id: "p", op: "add", kind: "type", name: "member", group: "structure", value: { name: "member", title: "会员", properties: [{ name: "phone", title: "手机", type: "phone", pii: "contact" }] } } as never;
  const only = reviewWhy([pii], scratch, { consent: 1, blocking: 1 });
  assert.match(only, /「同意保存」/);
  assert.doesNotMatch(only, /全部通过/);
  const mixed = reviewWhy([pii, { id: "m", op: "add", kind: "metric", name: "x", group: "metric" }], scratch, { consent: 1, blocking: 2 });
  assert.match(mixed, /「同意保存」/);
  assert.match(mixed, /「全部通过」/);
});
