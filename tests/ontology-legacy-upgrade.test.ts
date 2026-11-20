/**
 * 旧定义读取时规范化（真实模型走查 9 阻断 1）：走查 8 发布的公共本体里，验证规则是旧写法（type: exclusion / note，缺 check / severity / message），
 * 5 个指标缺 grains / perspective / format——新的发布检查一共报 21 个问题，公共本体任何新改动都发不出去。
 * 读取时能确定的补上、旧验证规则能转的转（排除 → 度量 filter，note → 说明），转不了的当说明保留并提示「待处理」，不挡发布；
 * 发布检查的问题文案用标题和业务话（不出现字段名、英文名）。三库都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import type { MetricDef, OntologyAssetData, OntologyDef, PropertyDef } from "../shared/ontology/types.ts";
import { upgradeDef } from "../shared/ontology/upgrade.ts";
import { shapeIssues } from "../shared/ontology/structure-check.ts";
import { titledIssues } from "../shared/ontology/issue-titles.ts";
import { translate } from "../shared/i18n/index.ts";
import { definitionHash } from "../shared/ontology/version.ts";

const prop = (name: string, title: string, type: PropertyDef["type"], extra: Partial<PropertyDef> = {}): PropertyDef => ({ name, title, type, ...extra });

/** 走查 8 的达人公共本体：合作（事件）→ 达人；度量、指标、验证规则都是合规的新写法 */
function influencerCore(): OntologyDef {
  return {
    types: [
      { name: "influencer", title: "达人", kind: "entity", origin: "native", primaryKey: ["nickname"], titleProperty: "nickname", properties: [prop("nickname", "昵称", "text", { required: true }), prop("platform", "平台", "text")], storage: "live" },
      {
        name: "collaboration",
        title: "合作",
        kind: "event",
        origin: "native",
        primaryKey: ["collab_id"],
        titleProperty: "collab_id",
        timeProperty: "publish_date",
        properties: [prop("collab_id", "合作编号", "text", { required: true }), prop("influencer_name", "达人昵称", "text"), prop("cost", "费用", "currency", { currency: "CNY" }), prop("engagements", "互动数", "number"), prop("impressions", "曝光", "number"), prop("publish_date", "发布日期", "date")],
        storage: "live",
      },
    ],
    links: [{ name: "collab_influencer", from: "collaboration", to: "influencer", title: "合作的达人", inverseTitle: "达人的合作", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["influencer_name"], to: ["nickname"] } }],
    constraints: [],
    guidance: [],
    measures: [
      { name: "collab_cost", on: "collaboration", agg: "sum", property: "cost", title: "合作费用" },
      { name: "collab_engagements", on: "collaboration", agg: "sum", property: "engagements", title: "互动数" },
      { name: "collab_impressions", on: "collaboration", agg: "sum", property: "impressions", title: "曝光" },
    ],
    metrics: (
      [
        ["cost_per_engagement", "单次互动成本", "ratio", { numerator: "collab_cost", denominator: "collab_engagements", currency: "CNY", format: "currency" }],
        ["cpm", "千次曝光成本", "ratio", { numerator: "collab_cost", denominator: "collab_impressions", currency: "CNY", format: "currency" }],
        ["collab_spend", "合作费用合计", "simple", { measure: "collab_cost", currency: "CNY", format: "currency" }],
        ["total_engagements", "互动数合计", "simple", { measure: "collab_engagements", format: "number" }],
        ["total_impressions", "曝光合计", "simple", { measure: "collab_impressions", format: "number" }],
      ] as const
    ).map(([name, title, type, extra]) => ({ name, title, description: `${title}，营销看投放效果用`, type, dimensions: ["influencer", "influencer.platform"], grains: ["day", "week", "month"], timezone: "Asia/Shanghai", perspective: "ours", ...extra }) as MetricDef),
    actions: [],
  };
}

/** 走查 8 留下的 v2 形状：指标去掉 grains / perspective / format，验证规则是 exclusion / note 旧写法 */
function legacyShape(def: OntologyDef): OntologyDef {
  const d = structuredClone(def) as any;
  for (const m of d.metrics) {
    delete m.grains;
    delete m.perspective;
    delete m.format;
  }
  d.constraints = [
    { name: "test_rows_excluded", type: "exclusion", on: "collaboration", condition: "influencer_name in ['路人甲', '小白测试号']", description: "测试账号的合作不算进效果统计" },
    { name: "unmatched_kept", type: "note", on: "collaboration", description: "对不上达人的合作保留在记录里，统计时归到「未关联」" },
  ];
  return d;
}

test("upgradeDef：走查 9 的 21 个形状问题全部补上；新写法原样返回；幂等", () => {
  const legacy = legacyShape(influencerCore());
  assert.equal(shapeIssues(legacy).length, 21, "规范化之前就是走查 9 那 21 个问题");
  const up = upgradeDef(legacy, { timezone: "Asia/Shanghai", currency: "CNY" });
  assert.deepEqual(shapeIssues(up), []);
  const m = (n: string) => up.metrics.find((x) => "name" in x && x.name === n) as MetricDef;
  assert.deepEqual(m("cpm").grains, ["day", "week", "month"]);
  assert.equal(m("cpm").perspective, "ours");
  assert.equal(m("cpm").format, "currency", "有币种 → 金额");
  assert.equal(m("total_engagements").format, "number", "计数 → 数字");
  assert.equal(m("collab_spend").format, "currency");
  // 排除 → 度量 filter；note → 说明
  assert.deepEqual(up.constraints, []);
  for (const x of up.measures) assert.equal(x.filter, "!(influencer_name in ['路人甲', '小白测试号'])", x.name);
  assert.ok(up.guidance.some((g) => g.name === "unmatched_kept" && /未关联/.test(g.text) && !g.legacy));
  assert.ok(up.guidance.some((g) => g.name === "test_rows_excluded" && !g.legacy));
  // 幂等、新写法恒等
  assert.deepEqual(upgradeDef(up, { timezone: "Asia/Shanghai" }), up);
  const fresh = influencerCore();
  assert.equal(upgradeDef(fresh), fresh, "合规的定义原样返回（同一个对象）");
});

test("upgradeDef：比率无币种 → 百分比；有 check 的验证规则补 severity / message；转不了的旧验证规则当说明并标 legacy", () => {
  const d = influencerCore() as any;
  d.metrics.push({ name: "engagement_rate", title: "互动率", description: "互动 ÷ 曝光", type: "ratio", numerator: "collab_engagements", denominator: "collab_impressions", dimensions: [], timezone: "Asia/Shanghai" });
  d.constraints = [
    { name: "cost_not_negative", on: "collaboration", check: "cost >= 0", description: "费用不能是负数" },
    { name: "weird", type: "exclusion", on: "collaboration", condition: "这不是表达式 ((", description: "排除奇怪的数据" },
    { name: "unknown_kind", type: "whatever", title: "随便一条" },
  ];
  const up = upgradeDef(d as OntologyDef, { timezone: "Asia/Shanghai", currency: "CNY" });
  assert.equal((up.metrics.at(-1) as MetricDef).format, "percent");
  assert.deepEqual(up.constraints, [{ name: "cost_not_negative", on: "collaboration", check: "cost >= 0", severity: "warn", message: "费用不能是负数", description: "费用不能是负数" }]);
  const legacy = up.guidance.filter((g) => g.legacy).map((g) => g.name);
  assert.deepEqual(legacy, ["weird", "unknown_kind"]);
  assert.ok(up.measures.every((m) => !m.filter), "条件解析不了时不加 filter");
});

test("发布检查的问题用标题和业务话：不出现字段名、英文名", () => {
  const legacy = legacyShape(influencerCore());
  const shown = titledIssues(shapeIssues(legacy), legacy).map((i) => translate("zh", i.message, i.params as never));
  for (const s of shown) {
    assert.doesNotMatch(s, /grains|perspective|format|check|severity|message|cost_per_engagement|test_rows_excluded/, s);
  }
  assert.ok(shown.some((s) => s.includes("单次互动成本") && s.includes("日、周还是月")), shown.join("\n"));
  for (const loc of ["en", "ja"] as const) {
    for (const i of shapeIssues(legacy)) assert.notEqual(translate(loc, i.message), translate("zh", i.message), `${loc} 缺译：${i.message}`);
  }
});

await setupTestDb("ontology-legacy-upgrade");
after(teardownTestDb);
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { repo } = await import("../server/db/data-source.ts");
const { AssetOntologies } = await import("../server/db/entities.ts");

const ws = "ws_onto_legacy";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_ol_owner", name: "OL" });
const data = async (): Promise<OntologyAssetData> => (await getOntology(owner, "core")).data;

test("走查 8 的已发布内容不再挡发布：读出来就补好，加一个新类型能发布，旧验证规则的提醒不挡", async () => {
  await saveDraft(owner, "core", { definition: influencerCore(), expectedDraftHash: (await data()).draftHash });
  const first = await publishCheck(owner, "core");
  assert.deepEqual(first.problems, [], JSON.stringify(first.problems));
  await publish(owner, "core");
  // 把已发布和草稿都改回走查 8 的旧形状（库里原样存），草稿再加一个门店类型
  const a = await getOntology(owner, "core");
  const old = legacyShape((await data()).published!);
  (old.constraints as unknown[]).push({ name: "odd_rule", type: "exclusion", on: "collaboration", condition: "按运营的判断", description: "运营觉得奇怪的数据" });
  const draft = structuredClone(old);
  draft.types.push({ name: "store", title: "门店", kind: "entity", origin: "native", primaryKey: ["store_name"], titleProperty: "store_name", properties: [prop("store_name", "门店名", "text", { required: true })], storage: "live" });
  // 定义正文在对象存储里（迁移 1758000080900）：旧形状存进去、表里换 sha
  const { putBlob } = await import("../server/blobs/store.ts");
  const pubRef = await putBlob(ws, JSON.stringify(old));
  const dr = await putBlob(ws, JSON.stringify(draft));
  await repo(AssetOntologies).update({ id: a.locatorId! }, { publishedSha: pubRef.sha, publishedSize: pubRef.size, draftSha: dr.sha, draftSize: dr.size, draftHash: definitionHash(draft) });

  const check = await publishCheck(owner, "core");
  assert.deepEqual(check.problems, [], JSON.stringify(check.problems));
  const legacyWarn = check.warnings.find((w) => w.code === "legacy_constraint");
  assert.ok(legacyWarn, JSON.stringify(check.warnings));
  assert.match(translate("zh", legacyWarn!.message, legacyWarn!.params as never), /运营觉得奇怪的数据/);
  // 规范化在已发布和草稿上一样，不会冒出「改了 21 个指标」这样的假变更
  assert.deepEqual(
    check.plan.changes.map((c) => `${c.kind}:${c.name}`),
    ["type:store"],
  );
  const r = await publish(owner, "core");
  assert.equal(r.v, 2);
  const pub = (await data()).published!;
  assert.ok((pub.metrics as MetricDef[]).every((m) => m.grains?.length && m.perspective && m.format));
  assert.ok(pub.measures.every((m) => m.filter?.includes("路人甲")), "旧的排除写法转成了度量 filter");
});
