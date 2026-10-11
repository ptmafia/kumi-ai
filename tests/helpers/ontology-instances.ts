// 对象层测试共用的定义（计划 M1-5）：公共本体（营销活动 native、广告活动 live、预算行 native 自动主键）+ 两个场景（各自扩展营销活动）。
// 槽位按发布时的规则分配（assignSlots），与真实发布一致。
import { assignSlots } from "../../shared/ontology/slots.ts";
import type { ObjectTypeDef, OntologyDef } from "../../shared/ontology/types.ts";
import type { InstanceRuntime } from "../../server/ontology/catalog.ts";

const slotted = (t: ObjectTypeDef) => assignSlots(undefined, t);

export const INITIATIVE: ObjectTypeDef = slotted({
  name: "marketing_initiative",
  title: "营销活动",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["code"],
  titleProperty: "name",
  properties: [
    { name: "code", title: "编号", type: "identifier" },
    { name: "name", title: "名称", type: "text", required: true, maxLength: 100 },
    {
      name: "status",
      title: "状态",
      type: "single_select",
      options: [{ value: "draft" }, { value: "active" }, { value: "paused" }, { value: "ended" }],
      transitions: {
        allowed: { draft: ["active"], active: ["paused", "ended"], paused: ["active", "ended"] },
        guards: [{ to: "active", check: "start_date != null && count(link.initiative_campaigns) > 0", message: "先关联至少一个广告活动" }],
      },
    },
    { name: "start_date", title: "开始日期", type: "date", index: true },
    { name: "end_date", title: "结束日期", type: "date" },
    { name: "budget", title: "预算", type: "currency" },
    { name: "slug", title: "短名", type: "text", unique: true, maxLength: 60 },
  ],
  uniques: [["name", "start_date"]],
});

export const CAMPAIGN: ObjectTypeDef = slotted({
  name: "campaign",
  title: "广告活动",
  kind: "entity",
  origin: "source",
  storage: "live",
  primaryKey: ["platform", "external_id"],
  titleProperty: "name",
  properties: [
    { name: "platform", title: "平台", type: "text" },
    { name: "external_id", title: "外部 ID", type: "identifier" },
    { name: "name", title: "名称", type: "text" },
  ],
  sources: [{ id: "meta", integration: "meta-ads", action: "list_campaigns", input: {}, items: "/data", map: { platform: { const: "meta" }, external_id: "/id", name: "/name" } }],
});

export const BUDGET_LINE: ObjectTypeDef = slotted({
  name: "budget_line",
  title: "预算行",
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["_auto"],
  titleProperty: "note",
  properties: [
    { name: "amount", title: "金额", type: "number", index: true },
    { name: "note", title: "备注", type: "text" },
  ],
});

export const CORE: OntologyDef = {
  types: [INITIATIVE, CAMPAIGN, BUDGET_LINE],
  links: [
    { name: "initiative_campaigns", from: "marketing_initiative", to: "campaign", title: "包含", inverseTitle: "属于", cardinality: "one_to_many", basis: "manual" },
    { name: "budget_owner", from: "budget_line", to: "marketing_initiative", title: "归属", inverseTitle: "预算", cardinality: "many_to_one", basis: "manual", required: true },
  ],
  constraints: [
    { name: "dates_ordered", on: "marketing_initiative", check: "end_date == null || end_date >= start_date", severity: "error", message: "结束日期不能早于开始日期" },
    { name: "budget_cap", on: "marketing_initiative", check: "budget == null || budget <= 1000", severity: "warn", message: "预算超过 1000" },
    { name: "max_campaigns", on: "marketing_initiative", check: "count(link.initiative_campaigns) <= 2", severity: "error", message: "一个营销活动最多关联 2 个广告活动" },
  ],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
};

const scenario = (slug: string): OntologyDef => ({
  types: [
    slotted({
      name: `${slug}.target`,
      title: "目标",
      kind: "entity",
      origin: "native",
      storage: "stored",
      primaryKey: ["name"],
      titleProperty: "name",
      properties: [{ name: "name", title: "名称", type: "text" }],
    }),
  ],
  links: [],
  constraints: [{ name: "tier_known", on: "marketing_initiative", check: "tier == null || tier in ['gold', 'silver', 'bronze']", severity: "error", message: "等级只能是 gold / silver / bronze" }],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
  uses: ["marketing_initiative"],
  extends: { marketing_initiative: { properties: [{ name: "tier", title: "等级", type: "text", index: true, slot: "t1" }] } },
});

export function instanceRuntime(): InstanceRuntime {
  return {
    core: { id: "onto_core", v: 1, def: CORE },
    scenarios: [
      { id: "onto_promo", slug: "promo", v: 1, def: scenario("promo") },
      { id: "onto_other", slug: "other", v: 1, def: scenario("other") },
    ],
    settings: { timezone: "Asia/Shanghai" },
  };
}
