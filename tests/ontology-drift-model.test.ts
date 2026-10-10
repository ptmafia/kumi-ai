// 检查变化与分组规则的纯逻辑（计划 M2-7）：比较样本与基线、修改落到定义、分类走向、并进 / 撤出草稿、分组规则命中与冲突、句子。
import test from "node:test";
import assert from "node:assert/strict";
import { applyEdits, compareSource, findingText, pendingDriftItems, propNameOf, rebaseOnDraft, unrebaseOnDraft, type SourceBaseline } from "../shared/ontology/drift.ts";
import { groupingRuleSentence, planGrouping, ruleEnds, ruleMatchProblem, ruleMatches, sourceVariants, groupableLinks, ruleNameFor } from "../shared/ontology/grouping.ts";
import { classifyChange } from "../shared/ontology/classify.ts";
import { diffDefs } from "../shared/ontology/diff.ts";
import { noteText } from "../shared/ontology/build/profile.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

function def(): OntologyDef {
  return {
    types: [
      {
        name: "campaign",
        title: "广告活动",
        kind: "entity",
        origin: "source",
        storage: "live",
        primaryKey: ["external_id"],
        titleProperty: "name",
        properties: [
          { name: "external_id", title: "活动 ID", type: "identifier" },
          { name: "name", title: "名称", type: "text" },
          { name: "status", title: "状态", type: "single_select", options: [{ value: "active" }, { value: "paused" }] },
          { name: "budget", title: "日预算", type: "number" },
        ],
        sources: [{ id: "meta_campaigns", integration: "meta-ads", action: "list_campaigns", input: {}, items: "/data", map: { external_id: "/id", name: "/name", status: { path: "/status", lower: true }, budget: "/daily_budget" }, pack: { platform: "meta", version: "1" } }],
      },
      { name: "marketing_initiative", title: "营销活动", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name", properties: [{ name: "code", title: "编号", type: "identifier" }, { name: "name", title: "名称", type: "text" }] },
    ],
    links: [{ name: "initiative_campaigns", from: "marketing_initiative", to: "campaign", title: "包含", inverseTitle: "属于", cardinality: "one_to_many", basis: "manual" }],
    constraints: [],
    guidance: [],
    measures: [],
    metrics: [],
    actions: [],
  };
}
const rec = (o: Record<string, unknown> = {}) => ({ id: "1", name: "2611_a", status: "ACTIVE", daily_budget: "1000", ...o });
const cmp = (records: unknown[], baseline: SourceBaseline | null) => {
  const d = def();
  return compareSource({ type: d.types[0], source: d.types[0].sources![0], records, baseline, platform: "Meta", at: 1 });
};

test("第一次检查只记基线；之后新字段 → 加可选属性 + 映射，分类 auto", () => {
  const first = cmp([rec()], null);
  assert.deepEqual(first.findings, []);
  assert.ok(first.baseline && "/daily_budget" in first.baseline.fields);
  const second = cmp([rec({ reach: "320" })], first.baseline);
  assert.equal(second.findings.length, 1);
  const f = second.findings[0];
  assert.equal(f.kind, "field_added");
  assert.equal(noteText(findingText(f, "applied"), "zh"), "Meta 新增了「覆盖人数」字段，已自动加进广告活动");
  const pub = def();
  const next = applyEdits(pub, f.edits!);
  assert.equal(next.types[0].sources![0].map.reach, "/reach");
  const changes = diffDefs(pub, next);
  assert.deepEqual(changes.map((c) => c.kind).sort(), ["property", "source"]);
  assert.ok(changes.every((c) => classifyChange(c, pub, "core") === "auto"), "加可选属性 + 只给新属性补映射 = auto");
  assert.deepEqual(applyEdits(next, f.edits!), next, "重复应用不变");
});

test("新字段像个人信息 → review", () => {
  const base = cmp([rec()], null).baseline;
  const f = cmp([rec({ contact_email: "a@b.com" })], base).findings[0];
  assert.equal(f.kind, "field_added");
  const pub = def();
  const changes = diffDefs(pub, applyEdits(pub, f.edits!));
  assert.ok(changes.some((c) => classifyChange(c, pub, "core") !== "auto"));
});

test("字段改名 → 改映射的提议（review）；字段消失、类型变化只提醒", () => {
  const base = cmp([rec()], null).baseline;
  const renamed = cmp([{ id: "1", name: "x", status: "ACTIVE", budget_daily: "1000" }], base).findings;
  assert.equal(renamed[0].kind, "field_renamed");
  const pub = def();
  const changes = diffDefs(pub, applyEdits(pub, renamed[0].edits!));
  assert.equal(changes.length, 1);
  assert.equal(classifyChange(changes[0], pub, "core"), "review", "改已有映射要评审");

  const gone = cmp([{ id: "1", name: "x", status: "ACTIVE" }], base).findings;
  assert.equal(gone[0].kind, "field_missing");
  assert.equal(noteText(findingText(gone[0], "pending"), "zh"), "Meta 不再返回「daily_budget」字段，广告活动的「日预算」会取不到值");

  const typed = cmp([rec({ daily_budget: "unlimited" })], base).findings;
  assert.equal(typed[0].kind, "type_changed");
  assert.match(noteText(findingText(typed[0], "pending"), "zh"), /变成了文字/);
});

test("单选属性的新取值 → 放宽选项（auto）", () => {
  const f = cmp([rec({ status: "ARCHIVED" }), rec()], null).findings;
  assert.equal(f.length, 1);
  assert.equal(f[0].kind, "new_option");
  const pub = def();
  const next = applyEdits(pub, f[0].edits!);
  assert.deepEqual(next.types[0].properties[2].options!.map((o) => o.value), ["active", "paused", "archived"]);
  const changes = diffDefs(pub, next);
  assert.equal(classifyChange(changes[0], pub, "core"), "auto");
});

test("并进草稿不覆盖草稿里的别的修改；撤出时只撤自动应用的部分", () => {
  const pub = def();
  const f = cmp([rec({ reach: "1" })], cmp([rec()], null).baseline).findings[0];
  const changes = diffDefs(pub, applyEdits(pub, f.edits!));
  const draft = def();
  draft.types[0].title = "活动（草稿改过）";
  draft.types[0].sources![0].map.name = "/title";
  const rebased = rebaseOnDraft(draft, changes);
  assert.equal(rebased.types[0].title, "活动（草稿改过）");
  assert.equal(rebased.types[0].sources![0].map.name, "/title");
  assert.equal(rebased.types[0].sources![0].map.reach, "/reach");
  assert.ok(rebased.types[0].properties.some((p) => p.name === "reach"));
  const back = unrebaseOnDraft(rebased, changes);
  assert.deepEqual(back, draft);
});

test("待处理：带变更的条目在草稿里没了就算处理完", () => {
  const pub = def();
  const draft = def();
  draft.types[0].sources![0].map.budget = "/budget_daily";
  const id = diffDefs(pub, draft)[0].id;
  draft.build = { drift: { report: { at: 1, by: "u", v: 1, sources: 1, autoApplied: null, items: [{ id: "a", kind: "field_renamed", status: "pending", text: { message: "x" }, changes: [id] }, { id: "b", kind: "source_error", status: "pending", text: { message: "y" } }, { id: "c", kind: "field_added", status: "applied", text: { message: "z" } }] } } } as never;
  assert.equal(pendingDriftItems({ draft, published: pub }).length, 2);
  const done = { ...pub, build: draft.build };
  assert.deepEqual(pendingDriftItems({ draft: done, published: pub }).map((i) => i.id), ["b"]);
  assert.equal(propNameOf("/totalPriceSet/shopMoney/amount"), "shop_money_amount");
  assert.equal(propNameOf("/reach"), "reach");
});

test("分组规则：前缀、正则、条件；冲突不建；已归到别处不动", () => {
  const d = def();
  const ends = ruleEnds(d, { link: "initiative_campaigns", target: { type: "marketing_initiative", key: "d11" } })!;
  assert.equal(ends.member.name, "campaign");
  assert.equal(ends.memberIsFrom, false);
  assert.equal(groupableLinks(d).length, 1);
  assert.ok(ruleMatches({ match: { property: "name", prefix: "2611_" } }, { name: "2611_a" }));
  assert.ok(!ruleMatches({ match: { property: "name", prefix: "2611_" } }, { name: "x2611_a" }));
  assert.ok(ruleMatches({ match: { property: "name", regex: "^26(11|12)_" } }, { name: "2612_b" }));
  assert.ok(ruleMatches({ match: { property: "name", prefix: "26", where: "status == \"active\"" } }, { name: "26x", status: "active" }));
  assert.ok(!ruleMatches({ match: { property: "name", prefix: "26", where: "status == \"active\"" } }, { name: "26x", status: "paused" }));
  assert.ok(ruleMatchProblem({ property: "name" }));
  assert.ok(ruleMatchProblem({ property: "name", regex: "(?<=a)b" }));
  assert.equal(ruleMatchProblem({ property: "name", prefix: "a" }), null);

  const rules = [
    { name: "r1", link: "initiative_campaigns", target: { type: "marketing_initiative", key: "d11" }, match: { property: "name", prefix: "2611_" } },
    { name: "r2", link: "initiative_campaigns", target: { type: "marketing_initiative", key: "brand" }, match: { property: "name", regex: "brand" } },
    { name: "r3", link: "initiative_campaigns", target: { type: "marketing_initiative", key: "gone" }, match: { property: "name", prefix: "x" } },
  ];
  const targets = new Map([
    ["d11", { key: "d11", oid: "oD11", title: "双 11" }],
    ["brand", { key: "brand", oid: "oBrand", title: "品牌" }],
    ["gone", { key: "gone", oid: null, title: "gone" }],
  ]);
  const m = (oid: string, name: string) => ({ oid, title: name, record: { name } });
  const plan = planGrouping(rules, [m("c1", "2611_a"), m("c2", "2611_brand"), m("c3", "日常"), m("c4", "2611_b"), m("c5", "2611_c")], targets, new Map([["c4", ["oD11"]], ["c5", ["oBrand"]]]), (x) => (x === "oBrand" ? "品牌" : x));
  assert.deepEqual(plan.link.map((x) => x.member.oid), ["c1"]);
  assert.deepEqual(plan.conflicts.map((x) => x.member.oid), ["c2"]);
  assert.deepEqual(plan.unmatched.map((x) => x.oid), ["c3"]);
  assert.deepEqual(plan.already.map((x) => x.member.oid), ["c4"]);
  assert.deepEqual(plan.elsewhere.map((x) => [x.member.oid, x.current]), [["c5", "品牌"]]);
  assert.deepEqual(plan.missingTargets, [{ rule: "r3", key: "gone" }]);
});

test("规则写成句子（三语）；规则名；UTM 来源的不同写法", () => {
  const s = groupingRuleSentence({ match: { property: "name", prefix: "2611_" } }, { member: "广告活动", prop: "名称", target: "营销活动", targetName: "双 11" });
  assert.equal(noteText(s, "zh"), "名称以「2611_」开头的广告活动 → 归入营销活动「双 11」");
  assert.notEqual(noteText(s, "en"), noteText(s, "zh"));
  assert.notEqual(noteText(s, "ja"), noteText(s, "zh"));
  assert.equal(ruleNameFor("double11", []), "group_double11");
  assert.equal(ruleNameFor("double11", ["group_double11"]), "group_double11_2");
  assert.deepEqual(sourceVariants(["Facebook", "fb", "facebook.com", "google", "(direct)", "FB"]), [["FB", "Facebook", "facebook.com", "fb"]]);
});
