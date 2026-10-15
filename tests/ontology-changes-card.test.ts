// 本体变更清单的纯函数（计划 M2-5）：条目（分类、必须评审、自动应用、前后对比、依据、标题）、分组、
// 缺业务说明的拦截、提议与评审记录（内容改了就作废）、评审项按分组、评审汇总 → 每组结论、拦发布的条目。
import test from "node:test";
import assert from "node:assert/strict";
import { applyChanges, diffDefs, normalizeChange } from "../shared/ontology/diff.ts";
import {
  blockingItems,
  changeCounts,
  changeHash,
  changeItem,
  changeReviewItems,
  changeRows,
  draftChangeItems,
  groupItems,
  groupVerdicts,
  missingDescriptions,
  missingDescriptionsText,
  needsDecision,
  pendingOverview,
  proposalsOf,
  pruneReviewed,
  withProposals,
} from "../shared/ontology/changes.ts";
import { reviewItemsOf, isReviewableCard } from "../shared/reviews.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

const base = (): OntologyDef => ({
  types: [
    {
      name: "campaign", title: "广告活动", description: "在广告平台上投放的一个广告活动", kind: "entity", origin: "source", storage: "live", primaryKey: ["id"], titleProperty: "name",
      properties: [
        { name: "id", title: "活动编号", type: "identifier", description: "平台给的编号" },
        { name: "name", title: "活动名称", type: "text", description: "在平台上起的名字" },
      ],
    },
    {
      name: "initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "团队给的编号" },
        { name: "name", title: "名称", type: "text", description: "活动名称" },
      ],
    },
  ],
  links: [],
  constraints: [],
  guidance: [],
  measures: [{ name: "spend", on: "campaign", agg: "sum", property: "id", title: "花费" }],
  metrics: [
    { name: "spend", title: "花费", description: "广告平台报告的花费合计", type: "simple", measure: "spend", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "platform", format: "currency" },
  ],
  actions: [],
});

const metricUpdate = (): ChangeOp =>
  normalizeChange({ op: "update", kind: "metric", name: "spend", value: { ...(base().metrics[0] as object), title: "广告花费", description: "各平台自报的花费合计（含税）" }, reason: "周报里叫广告花费", evidence: { reportColumn: "广告花费", preview: 1102000, coverage: 0.85, profile: "meta:get_insights" } });
const propAdd = (): ChangeOp => normalizeChange({ op: "add", kind: "property", type: "campaign", name: "status", value: { name: "status", title: "投放状态", type: "text", description: "在投 / 暂停" } });

test("条目：分类、必须评审、自动应用、前后对比、依据、标题；分组顺序先口径后结构", () => {
  const pub = base();
  const after = applyChanges(pub, [metricUpdate(), propAdd()]);
  const changes = diffDefs(pub, after);
  const items = changes.map((c) => changeItem(c, { published: pub, before: pub, after, layer: "core", autoApplyOn: true }));
  const m = items.find((i) => i.kind === "metric")!;
  assert.equal(m.classification, "review");
  assert.equal(m.mustReview, true);
  assert.equal(m.autoApply, undefined);
  assert.equal(m.title, "广告花费");
  assert.deepEqual(m.rows.map((r) => r.field), ["field::名称", "field::业务说明"]);
  assert.equal(m.rows[0].before, "花费");
  assert.equal(m.rows[0].after, "广告花费");
  const p = items.find((i) => i.kind === "property")!;
  assert.equal(p.classification, "auto");
  assert.equal(p.mustReview, false);
  assert.equal(p.autoApply, true, "已发布、自动应用开着：只新增的属性会自动应用");
  assert.equal(p.owner, "广告活动");
  assert.equal(p.title, "投放状态");
  assert.deepEqual(p.rows, [{ field: "field::业务说明", before: null, after: "在投 / 暂停" }]);
  // 依据（按提交的变更带过来）
  const withEvidence = changeItem(metricUpdate(), { published: pub, before: pub, after, layer: "core" });
  assert.deepEqual(withEvidence.evidence, { profile: "meta:get_insights", coverage: 0.85, reportColumn: "广告花费", preview: "1102000" });
  assert.equal(withEvidence.reason, "周报里叫广告花费");
  // 没发布过：不会自动应用
  assert.equal(changeItem(propAdd(), { published: null, before: pub, after, layer: "core", autoApplyOn: false }).autoApply, undefined);
  const groups = groupItems(items);
  assert.deepEqual(groups.map((g) => g.section), ["metric", "structure"]);
  assert.deepEqual(changeCounts(items), { total: 2, mustReview: 1, autoApply: 1, owner: 0, blocking: 0, reviewed: 0, rejected: 0 });
});

test("分组规则的条目标题：写了标题用标题；没写时用「目标类型「编号」」，不露出规则标识", () => {
  const pub: OntologyDef = { ...base(), links: [{ name: "initiative_campaigns", from: "initiative", to: "campaign", title: "包含", inverseTitle: "属于", cardinality: "one_to_many", basis: "manual", description: "营销活动包含哪些广告活动" } as never] };
  const rule = (title?: string): ChangeOp => normalizeChange({ op: "add", kind: "groupingRule", name: "double11_campaigns", value: { name: "double11_campaigns", ...(title ? { title } : {}), link: "initiative_campaigns", target: { type: "initiative", key: "2611" }, match: { property: "name", prefix: "双11" } } });
  for (const [c, want] of [[rule("双 11 的广告活动"), "双 11 的广告活动"], [rule(), "营销活动「2611」"]] as const) {
    const after = applyChanges(pub, [c]);
    const it = diffDefs(pub, after).map((x) => changeItem(x, { published: pub, before: pub, after, layer: "core" }))[0];
    assert.equal(it.kind, "groupingRule");
    assert.equal(it.title, want);
    assert.doesNotMatch(it.title, /double11_campaigns/);
  }
});

test("需要所有者同意：团队维护的类型加联系方式属性；所有者同意过的不再归 owner，但仍必须评审", () => {
  const pub = base();
  const c = normalizeChange({ op: "add", kind: "property", type: "initiative", name: "owner_email", value: { name: "owner_email", title: "负责人邮箱", type: "email", pii: "contact", description: "活动负责人的邮箱" } });
  const after = applyChanges(pub, [c]);
  const it = changeItem(c, { published: pub, before: pub, after, layer: "core" });
  assert.equal(it.classification, "owner");
  assert.equal(it.pii, true);
  assert.equal(needsDecision(it), true);
  const ok = changeItem(c, { published: pub, before: pub, after, layer: "core", piiConsented: (t, p) => t === "initiative" && p === "owner_email" });
  assert.equal(ok.classification, "review");
  assert.equal(ok.mustReview, true);
});

test("前后对比：只列变了的字段，业务字段在前，技术字段标 tech", () => {
  const rows = changeRows({ op: "update", kind: "metric", before: { title: "A", expr: "x", zzz: 1 }, value: { title: "B", expr: "x", zzz: 2 } });
  assert.deepEqual(rows, [
    { field: "field::名称", before: "A", after: "B" },
    { field: "zzz", tech: true, before: "1", after: "2" },
  ]);
  assert.deepEqual(changeRows({ op: "update", kind: "synonym", before: ["a"], value: ["a", "b"] }), [{ field: "field::同义词", before: '["a"]', after: '["a","b"]' }]);
});

test("缺业务说明：只拦这批带来的（新加的、改到的、说明被删的），原来就缺、这次没碰的不拦", () => {
  const before = base();
  (before.types[0].properties[1] as { description?: string }).description = undefined; // 原来就缺
  const add = normalizeChange({ op: "add", kind: "link", name: "initiative_campaigns", value: { name: "initiative_campaigns", from: "initiative", to: "campaign", title: "包含", inverseTitle: "属于", cardinality: "one_to_many", basis: "manual" } });
  const metric = normalizeChange({ op: "add", kind: "metric", name: "cpc", value: { name: "cpc", title: "单次点击成本", description: "", type: "simple", measure: "spend", dimensions: [], grains: ["day"], timezone: "UTC", perspective: "platform", format: "currency" } });
  const removeDesc = normalizeChange({ op: "remove", kind: "description", name: "type/initiative", before: "团队策划的一次营销活动，例如双 11" });
  const after = applyChanges(before, [add, metric, removeDesc]);
  const missing = missingDescriptions(before, after, [add, metric, removeDesc]);
  assert.deepEqual(missing.map((m) => `${m.kind}:${m.name}`).sort(), ["link:initiative_campaigns", "metric:cpc", "type:initiative"]);
  const text = missingDescriptionsText(missing);
  assert.match(text, /还没有业务说明/);
  assert.match(text, /关系「包含」/);
  assert.match(text, /value\.description/);
  // 改到一个原来就缺说明的属性：也要补
  const touch = normalizeChange({ op: "update", kind: "property", type: "campaign", name: "name", value: { name: "name", title: "活动名", type: "text" } });
  const after2 = applyChanges(before, [touch]);
  assert.deepEqual(missingDescriptions(before, after2, [touch]).map((m) => m.name), ["campaign.name"]);
  // 补说明：通过
  const fix = normalizeChange({ op: "add", kind: "description", name: "property/campaign/name", value: "在平台上起的名字" });
  assert.deepEqual(missingDescriptions(before, applyChanges(before, [fix]), [fix]), []);
});

test("提议与评审记录：按内容哈希，改过之后作废；只有 Agent 提出、必须评审、没通过的拦发布", () => {
  const pub = base();
  const m = metricUpdate();
  const draft = applyChanges(pub, [m]);
  const open = new Set(diffDefs(pub, draft).map((c) => c.id));
  const d = diffDefs(pub, draft)[0];
  draft.build = withProposals({ step: 6 }, [d], { at: 1, by: "u1", via: "assistant", sessionId: "s1" }, open);
  assert.equal((draft.build as { step: number }).step, 6, "构建进度保留");
  assert.equal(proposalsOf(draft.build)[d.id].hash, changeHash(d));
  let blocking = blockingItems({ published: pub, draft, layer: "core" });
  assert.equal(blocking.length, 1);
  assert.equal(blocking[0].title, "广告花费");
  // 通过（哈希对得上）：不再拦
  draft.reviewed = { [d.id]: { by: "u2", at: 2, verdict: "approve", hash: changeHash(d) } };
  assert.equal(blockingItems({ published: pub, draft, layer: "core" }).length, 0);
  const items = draftChangeItems({ published: pub, draft, layer: "core" });
  assert.equal(items[0].review?.verdict, "approve");
  assert.equal(needsDecision(items[0]), false);
  // 内容又改了：提议记录和评审结论都作废——人改的不拦，但也不算评审过
  const again = applyChanges(draft, [normalizeChange({ op: "update", kind: "metric", name: "spend", value: { ...(draft.metrics[0] as object), title: "花费（含税）" } })]);
  const it2 = draftChangeItems({ published: pub, draft: again, layer: "core" })[0];
  assert.equal(it2.review, undefined);
  assert.equal(it2.proposed, undefined);
  assert.equal(it2.blocking, undefined);
  // 退回：要人处理
  draft.reviewed = { [d.id]: { by: "u2", at: 2, verdict: "reject", hash: changeHash(d), comment: "含税不对" } };
  const it3 = draftChangeItems({ published: pub, draft, layer: "core" })[0];
  assert.equal(it3.review?.comment, "含税不对");
  assert.equal(it3.blocking, true);
  assert.equal(needsDecision(it3), true);
  // 清理：不在差异里的记录去掉
  assert.equal(pruneReviewed(draft.reviewed, new Set()), undefined);
  assert.deepEqual(Object.keys(proposalsOf(withProposals(draft.build, [], { at: 3, by: "u1", via: "agent" }, new Set()))), []);
});

test("评审项按分组（含拆出去的公共本体变更）；评审汇总 → 每组结论（有人退回就退回，整体意见算进每组）", () => {
  const pub = base();
  const after = applyChanges(pub, [metricUpdate(), propAdd()]);
  const items = diffDefs(pub, after).map((c) => changeItem(c, { published: pub, before: pub, after, layer: "core" }));
  const data = { ontologyId: "o1", ontologyName: "公共本体", layer: "core" as const, target: "core", groups: groupItems(items), counts: changeCounts(items) };
  assert.deepEqual(changeReviewItems(data), [
    { id: "metric", title: "changes::口径" },
    { id: "structure", title: "changes::结构" },
  ]);
  assert.equal(isReviewableCard("ontology_changes"), true);
  assert.deepEqual(reviewItemsOf({ type: "ontology_changes", data } as never).map((x) => x.id), ["metric", "structure"]);
  const v = groupVerdicts({
    items: [
      { id: "metric", approve: 2, reject: 0, comments: [] },
      { id: "structure", approve: 1, reject: 1, comments: [{ reviewer: "老板", verdict: "reject", comment: "状态先别加" }] },
      { id: "grouping", approve: 0, reject: 0, comments: [] },
    ],
    overall: [],
  });
  assert.deepEqual(v.get("metric"), { verdict: "approve" });
  assert.deepEqual(v.get("structure"), { verdict: "reject", comment: "老板：状态先别加" });
  assert.equal(v.has("grouping"), false, "没人表态的组不算");
  const all = groupVerdicts({ items: [{ id: "metric", approve: 0, reject: 0, comments: [] }], overall: [{ reviewer: "老板", verdict: "approve" }] });
  assert.deepEqual(all.get("metric"), { verdict: "approve" });
});

test("界面模型：数据包设置显示业务名与取值的业务话；原来没填的写「默认（…）」；不露技术名（演示走查）", async () => {
  const { itemTitle, settingSide } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  const base = changeItem(normalizeChange({ op: "update", kind: "setting", name: "values.meta_conversion_action", value: "omni_purchase" }), { published: null, before: null, after: null, layer: "core" });
  const i = {
    ...base,
    title: "Meta 购买转化的统计口径",
    section: "metric" as const,
    setting: { key: "meta_conversion_action", label: "Meta 购买转化的统计口径", default: "omni_purchase", words: { omni_purchase: "全渠道购买" }, impact: "和默认值一样，只是写明：数字不变", unchanged: true as const },
  };
  assert.equal(itemTitle(i), "设置 · Meta 购买转化的统计口径");
  assert.equal(settingSide(i, "before"), "默认（全渠道购买）");
  assert.equal(settingSide(i, "after"), "全渠道购买");
  assert.doesNotMatch(itemTitle(i) + settingSide(i, "before") + settingSide(i, "after"), /meta_conversion_action|omni_purchase/);
});

test("界面模型：标记（必须评审 / 会自动应用 / 已自动应用 / 需要所有者同意 / 评审结论）、依据一行、计数一行、取消勾选", async () => {
  const { itemPills, evidenceText, countsLine, itemTitle, toggleSkip, reviewItemTitle } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  const pub = base();
  const after = applyChanges(pub, [metricUpdate(), propAdd()]);
  const items = diffDefs(pub, after).map((c) => changeItem(c, { published: pub, before: pub, after, layer: "core", autoApplyOn: true }));
  const m = items.find((i) => i.kind === "metric")!;
  const p = items.find((i) => i.kind === "property")!;
  assert.deepEqual(itemPills(m).map((x) => x.text), ["必须评审"]);
  assert.deepEqual(itemPills(p).map((x) => x.text), ["确认后直接生效"]);
  assert.deepEqual(itemPills(p, { saved: true, autoApplied: true }).map((x) => x.text), ["已自动应用"]);
  assert.deepEqual(itemPills(p, { saved: true, autoApplied: false }).map((x) => x.text), ["没能自动应用，留在草稿里"]);
  assert.deepEqual(itemPills({ ...m, review: { verdict: "reject", by: "u", at: 1, comment: "不对" } }).map((x) => [x.text, x.hint]), [["评审退回", "不对"]]);
  assert.deepEqual(itemPills({ ...p, classification: "owner", ownerNeed: "consent", autoApply: undefined }).map((x) => x.text), ["需要所有者同意存储"]);
  assert.equal(evidenceText({ reportColumn: "预算", preview: "¥50,000", coverage: 0.85 }), "覆盖率 85% · 周报列 预算 · 预览 ¥50,000");
  assert.equal(countsLine(changeCounts(items)), "2 条变更 · 1 条必须评审 · 1 条确认后直接生效");
  assert.equal(itemTitle(p), "属性 · 广告活动 · 投放状态");
  assert.deepEqual(toggleSkip({ changes: [] }, 2), { changes: [], skip: [2] });
  assert.deepEqual(toggleSkip({ changes: [], skip: [2] }, 2), { changes: [] });
  assert.equal(reviewItemTitle("core:metric", "changes::口径"), "公共本体 · 口径");
});

test("三语：分组名、标记、卡片标题、拒绝发布的原因都有英文和日文", async () => {
  const { translate } = await import("../shared/i18n/index.ts");
  await import("../shared/i18n/locales/index.ts");
  for (const [k, en, ja] of [
    ["changes::口径", "Definitions", "定義"],
    ["必须评审", "Must review", "要レビュー"],
    ["确认后直接生效", "Takes effect when you approve", "承認するとすぐ反映"],
    ["需要所有者同意存储", "Needs owner's consent to store", "保存にオーナーの同意が必要"],
  ] as const) {
    if (k !== "必须评审") assert.equal(translate("en", k), en);
    if (k !== "必须评审") assert.equal(translate("ja", k), ja);
    assert.notEqual(translate("en", k), k, k);
  }
  assert.equal(translate("en", "本体变更 · {name}", { name: "Core" }), "Ontology changes · Core");
  assert.equal(translate("ja", "本体变更 · {name}", { name: "コア" }), "オントロジーの変更 · コア");
});

test("待处理只算真要人处理的：人自己做的口径修改（套模板、导入定义、手改）不算，Agent 提出、还没通过的才算（与发布门槛一致）", () => {
  const pub = base();
  const m = metricUpdate();
  const draft = applyChanges(pub, [m]);
  // 人自己改的：必须评审，但不拦发布，也不进待处理
  const mine = draftChangeItems({ published: pub, draft, layer: "core" })[0];
  assert.equal(mine.mustReview, true);
  assert.equal(needsDecision(mine), false);
  assert.equal(pendingOverview({ published: pub, draft, layer: "core" }).count, 0);
  // 同一条由 Agent 提出：进待处理
  const d = diffDefs(pub, draft)[0];
  draft.build = withProposals({ step: 6 }, [d], { at: 1, by: "u1", via: "assistant", sessionId: "s1" }, new Set([d.id]));
  const proposed = draftChangeItems({ published: pub, draft, layer: "core" })[0];
  assert.equal(needsDecision(proposed), true);
  assert.equal(pendingOverview({ published: pub, draft, layer: "core" }).count, 1);
});

test("分群（P1 N1）：确认卡「现在命中谁」与「谁在用它」的句子；全部会自动应用时主按钮「保存并生效」", async () => {
  const { segmentHitLine, segmentUsageLine, appliesOnConfirm } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  assert.equal(segmentHitLine({ count: 4, sample: ["春季拉新 A", "B", "C", "D"] }), "现在有 4 个：春季拉新 A、B、C、D");
  assert.equal(segmentHitLine({ count: 9, sample: ["A", "B", "C", "D", "E"] }), "现在有 9 个：A、B、C、D、E……");
  assert.equal(segmentHitLine({ count: 1, sample: ["A"] }), "现在有 1 个：A");
  assert.equal(segmentHitLine({ count: 0, sample: [] }), "现在没有符合的");
  assert.equal(segmentHitLine({ count: 500, truncated: true, sample: ["A"] }), "现在至少有 500 个（只看了花费最高的 500 个）：A……");
  assert.equal(segmentHitLine({ error: { message: "来源没连接" } }), "现在算不了：来源没连接");
  assert.equal(segmentUsageLine({ op: "update", usage: { rules: 2, apps: 1 } }), "有 2 条自动规则、1 个应用在用它，改了会影响它们");
  assert.equal(segmentUsageLine({ op: "remove", usage: { rules: 1, apps: 0 } }), "有 1 条自动规则在用它，删了以后它们会停下");
  assert.equal(segmentUsageLine({ op: "update", usage: { rules: 0, apps: 0 } }), "", "没人用时不写");
  const item = (id: string, arg: number, autoApply: boolean) => ({ id, arg, ...(autoApply ? { autoApply: true } : {}) }) as any;
  const d = (items: any[]) => ({ groups: [{ section: "metric", items }] }) as any;
  assert.equal(appliesOnConfirm(d([item("a", 0, true)])), true);
  assert.equal(appliesOnConfirm(d([item("a", 0, true), item("b", 1, false)])), false);
  assert.equal(appliesOnConfirm(d([item("a", 0, true), item("b", 1, false)]), { skip: [1] }), true, "取消勾选了要评审的那条");
  assert.equal(appliesOnConfirm(d([])), false);
});

test("确认卡对营销人员友好（走查 8）：新类型列属性（名称、类型、主键、个人信息）；度量写成业务话；关系是完整的句子；上传文件的依据写「来自你上传的」", async () => {
  const { itemTitle, measureText, evidenceText } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  const pub = base();
  const talent = { name: "talent", title: "达人", description: "合作的博主", kind: "entity", origin: "native", storage: "stored", primaryKey: ["handle"], titleProperty: "nick",
    properties: [
      { name: "handle", title: "账号", type: "identifier", description: "平台账号" },
      { name: "nick", title: "昵称", type: "text", description: "显示名" },
      { name: "phone", title: "手机号", type: "phone", pii: "contact", description: "联系电话" },
    ] };
  const collab = { name: "collaboration", title: "合作", description: "一次达人合作", kind: "entity", origin: "native", storage: "stored", primaryKey: ["id"], titleProperty: "id",
    properties: [{ name: "id", title: "编号", type: "identifier", description: "合作编号" }, { name: "cost", title: "费用", type: "currency", description: "合作费用" }] };
  const link = { name: "collab_talent", from: "collaboration", to: "talent", title: "属于", inverseTitle: "有", cardinality: "many_to_one", basis: "manual", description: "合作对应达人" };
  const measure = { name: "cost_sum", on: "", agg: "sum", property: "collaboration.cost", title: "费用合计" };
  const mid = applyChanges(pub, [
    normalizeChange({ op: "add", kind: "type", name: "talent", value: talent }),
    normalizeChange({ op: "add", kind: "type", name: "collaboration", value: collab }),
    normalizeChange({ op: "add", kind: "link", name: "collab_talent", value: link }),
    normalizeChange({ op: "add", kind: "measure", name: "cost_sum", value: measure }),
  ] as ChangeOp[]);
  const items = diffDefs(pub, mid).map((c) => changeItem(c, { published: pub, before: pub, after: mid, layer: "core" }));
  const ty = items.find((i) => i.kind === "type" && i.name === "talent")!;
  assert.deepEqual(ty.detail?.properties, [{ title: "账号", type: "identifier", key: true }, { title: "昵称", type: "text" }, { title: "手机号", type: "phone", pii: true }]);
  const ln = items.find((i) => i.kind === "link")!;
  assert.equal(itemTitle(ln), "关系 · 每个合作属于一个达人");
  // 度量改写法：作用于补上、属性去掉类型前缀——写成业务话，原始字段进技术细节
  const after = applyChanges(mid, [normalizeChange({ op: "update", kind: "measure", name: "cost_sum", value: { ...measure, on: "collaboration", property: "cost" }, before: measure })] as ChangeOp[]);
  const upd = diffDefs(mid, after).map((c) => changeItem(c, { published: mid, before: mid, after, layer: "core" })).find((i) => i.kind === "measure")!;
  assert.equal(measureText(upd.detail?.measure?.before), "「合作」的「费用」求和");
  assert.equal(measureText(upd.detail?.measure?.after), "「合作」的「费用」求和");
  assert.ok(upd.rows.every((r) => r.tech), JSON.stringify(upd.rows));
  assert.ok(!upd.rows.some((r) => r.field === "作用于"));
  assert.equal(evidenceText({ profile: "达人名单.csv", coverage: 1 }), "来自你上传的「达人名单.csv」 · 覆盖率 100%");
});

test("确认卡不出现原值（走查 9）：维度写标题、粒度 / 口径 / 格式 / 违反时写业务话；验证规则没名字显示「（未命名验证规则）」，标题不用整段提示语", async () => {
  const { itemTitle, rowSide, untitledConstraint } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  const pub = base();
  const m0 = pub.metrics[0] as any;
  const after = applyChanges(pub, [
    normalizeChange({ op: "update", kind: "metric", name: "spend", value: { ...m0, dimensions: ["campaign", "campaign.name", "date"], grains: ["day", "week", "month"], perspective: "ours", format: "number" } }),
  ] as ChangeOp[]);
  const it = diffDefs(pub, after).map((c) => changeItem(c, { published: pub, before: pub, after, layer: "core" })).find((i) => i.kind === "metric")!;
  const shown = Object.fromEntries(it.rows.filter((r) => !r.tech).map((r) => [r.field, [rowSide(r, "before"), rowSide(r, "after")]]));
  assert.deepEqual(shown["field::可以按什么分组"], ["不拆", "广告活动、广告活动 · 活动名称、日期"]);
  assert.deepEqual(shown["field::时间粒度"], ["按日", "按日、按周、按月"]);
  assert.deepEqual(shown["field::口径"], ["平台口径", "自有口径"]);
  assert.deepEqual(shown["field::显示格式"], ["金额", "数字"]);
  for (const [, v] of Object.entries(shown)) assert.doesNotMatch(v.join(" "), /\[|"|\bours\b|\bcurrency\b|\bnumber\b|\bday\b/);

  const long = "对不上达人名单的合作（如「路人甲」「小白测试号」）保留在记录里，按达人分组时不出现、归到「未关联」；按活动或整体汇总时仍算进去。";
  const withC = applyChanges(pub, [
    normalizeChange({ op: "add", kind: "constraint", name: "unmatched_kept", value: { name: "unmatched_kept", on: "campaign", check: "name != null", severity: "warn", message: long, description: "说明" } }),
    normalizeChange({ op: "add", kind: "constraint", name: "cost_ok", value: { name: "cost_ok", on: "campaign", check: "name != null", severity: "error", message: "名称不能为空", description: "说明" } }),
    normalizeChange({ op: "add", kind: "constraint", name: "named", value: { name: "named", title: "活动要有名字", on: "campaign", check: "name != null", severity: "error", message: long, description: "说明" } }),
  ] as ChangeOp[]);
  const cs = diffDefs(pub, withC).map((c) => changeItem(c, { published: pub, before: pub, after: withC, layer: "core" }));
  const by = (n: string) => cs.find((i) => i.name === n)!;
  assert.equal(itemTitle(by("unmatched_kept")), "验证规则 · （未命名验证规则）");
  assert.ok(untitledConstraint(by("unmatched_kept")));
  assert.ok(!untitledConstraint(by("unmatched_kept"), "保留对不上的合作"));
  assert.equal(itemTitle(by("cost_ok")), "验证规则 · 名称不能为空", "短提示语可以当名字");
  assert.equal(itemTitle(by("named")), "验证规则 · 活动要有名字");
});

test("分群确认卡改了阈值：句子跟着改成新数字（P1 营销人员通读：改成 650 了标题还写 600）", async () => {
  const { sentenceWithKnobs } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  const m = { message: "segment::{cond}的{type}", params: { cond: { message: "{prop}大于 {value}", params: { prop: "日预算", value: "600" } }, type: "广告活动" } };
  const out = sentenceWithKnobs(m, [600], [650]);
  assert.deepEqual(out, { message: "segment::{cond}的{type}", params: { cond: { message: "{prop}大于 {value}", params: { prop: "日预算", value: "650" } }, type: "广告活动" } });
  assert.equal(sentenceWithKnobs(m, [600], [600]), m, "没改不动");
  const big = { message: "{v}", params: { v: "10,000" } };
  assert.deepEqual(sentenceWithKnobs(big, [10000], [15000]), { message: "{v}", params: { v: "15,000" } }, "千分位写法也认");
});

test("结果卡：全部直接生效时不说「其余写进了草稿」（P1 营销人员通读）", async () => {
  const { autoAppliedLine } = await import("../src/features/cards/bodies/ontologyChangesModel.ts");
  const c = { total: 1, mustReview: 0, autoApply: 1, owner: 0, blocking: 0, reviewed: 0, rejected: 0 };
  assert.equal(autoAppliedLine(2, c), "已生效，发布成了 v2，Agent 马上能用");
  assert.equal(autoAppliedLine(3, { ...c, total: 3, mustReview: 2 }), "只新增的已自动应用为 v3，Agent 马上能用；其余写进了草稿");
});
