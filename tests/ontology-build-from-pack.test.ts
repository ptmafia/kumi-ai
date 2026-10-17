// 稳定性能力 3「从数据包搭本体」（fix/build-from-pack，docs/product-review/stability-build-from-pack/）：逐条看 130 次 save_ontology 退回，
// 能确定的写法服务端直接改对、不退回——引用的公共类型自动补进 uses、表达式里写成标题的指标换成名字、对不上的维度去掉、分群用到的场景指标补上维度、
// 口径名没写时用标题、只改了说明的公共条目按公共本体的用、和草稿一样的提交不算错；改不了的退回写清这个位置能写什么。三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

/** 公共本体：门店 + 门店活动（外键连到门店），活动花费 / 活动收入、两个指标（投产比的标题带括号，模型常把标题写进 metric()） */
const coreDef = (): OntologyDef =>
  ({
    types: [
      {
        name: "store", title: "门店", description: "一家门店", kind: "entity", origin: "native", storage: "stored", primaryKey: ["store_id"], titleProperty: "store_name",
        properties: [
          { name: "store_id", title: "门店编号", type: "identifier", description: "门店编号" },
          { name: "store_name", title: "门店名", type: "text", description: "门店名称" },
          { name: "city", title: "城市", type: "text", description: "门店所在城市" },
        ],
      },
      {
        name: "store_event", title: "门店活动", description: "门店办的一次活动", kind: "event", origin: "native", storage: "stored", primaryKey: ["event_id"], titleProperty: "event_name", timeProperty: "event_date",
        properties: [
          { name: "event_id", title: "活动编号", type: "identifier", description: "活动编号" },
          { name: "event_name", title: "活动名", type: "text", description: "活动名称" },
          { name: "store_id", title: "门店编号", type: "text", description: "在哪家门店" },
          { name: "event_date", title: "日期", type: "date", description: "活动日期" },
          { name: "cost", title: "花费", type: "number", description: "活动花了多少" },
          { name: "revenue", title: "收入", type: "number", description: "活动带来多少收入" },
          { name: "status", title: "状态", type: "text", description: "活动状态" },
        ],
      },
    ],
    links: [{ name: "store_event_store", title: "在", inverseTitle: "办过", description: "活动在哪家门店办", from: "store_event", to: "store", cardinality: "many_to_one", basis: "foreign_key", foreignKey: { from: ["store_id"], to: ["store_id"] } }],
    constraints: [],
    guidance: [],
    measures: [
      { name: "event_cost", title: "活动花费", description: "花费加起来", on: "store_event", agg: "sum", property: "cost", time: "event_date" },
      { name: "event_revenue", title: "活动收入", description: "收入加起来", on: "store_event", agg: "sum", property: "revenue", time: "event_date" },
    ],
    metrics: [
      { name: "event_spend", title: "活动花费", description: "门店活动一共花了多少", type: "simple", measure: "event_cost", dimensions: ["store"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" },
      { name: "event_spend_store", title: "活动花费", description: "按门店看的活动花费（和 event_spend 同名，模拟公共本体里两个同标题的指标）", type: "simple", measure: "event_cost", dimensions: ["store"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" },
      { name: "event_roi", title: "投产比（活动口径）", description: "活动收入 ÷ 活动花费", type: "ratio", numerator: "event_revenue", denominator: "event_cost", dimensions: ["store"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "ratio" },
    ],
    actions: [],
  }) as unknown as OntologyDef;

await setupTestDb("ontology-build-from-pack");
after(teardownTestDb);
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { planChangeSet } = await import("../server/ontology/change-set.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_build_from_pack", userId: "u_bfp", name: "S" });
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: coreDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");
// 场景一开始什么都没引用：模型常常直接写 on: "store_event"，忘了先 uses
const sc = await createScenario(owner, { name: "门店盯盘", slug: "watch", uses: [] });

const plan = async (changes: unknown[]) => planChangeSet(owner, { target: sc.id, changes });
const ok = (p: Awaited<ReturnType<typeof plan>>) => {
  assert.ok(p.ok, p.ok ? "" : p.refusal);
  return p as Extract<typeof p, { ok: true }>;
};
const ownMeasure = (name = "watch_cost", extra: Record<string, unknown> = {}) => ({ op: "add", kind: "measure", name, value: { name, title: "盯盘花费", description: "只算进行中的活动的花费", on: "store_event", agg: "sum", property: "cost", filter: "status == 'running'", ...extra } });
const ownMetric = (name = "watch_spend", extra: Record<string, unknown> = {}) => ({ op: "add", kind: "metric", name, value: { name, title: "盯盘花费", description: "进行中的活动一共花了多少", type: "simple", measure: "watch_cost", dimensions: ["store"], grains: ["day"], perspective: "ours", format: "number", ...extra } });

test("场景引用了还没写进 uses 的公共类型：自动补进 uses，不退回", async () => {
  const p = ok(await plan([ownMeasure(), ownMetric()]));
  assert.deepEqual([...(p.target.after.uses ?? [])].sort(), ["store", "store_event"]);
  assert.ok(p.filled.some((f) => /uses/.test(f) && /store_event/.test(f)), p.filled.join("\n"));
  assert.ok(p.notes?.some((f) => /store_event/.test(f)), "结果里告诉模型补了哪些引用");
});

test("分群条件里 metric() 写了指标的标题（唯一）：换成指标名", async () => {
  const seg = { op: "add", kind: "segment", name: "low_roi", value: { name: "low_roi", title: "投产比偏低的门店", description: "最近 7 天投产比低于 1 的门店", on: "store", where: "metric('投产比（活动口径）') < 1" } };
  const p = ok(await plan([seg]));
  const g = p.target.after.segments?.find((x) => x.name === "low_roi");
  assert.equal(g?.where, "metric('event_roi') < 1");
  assert.ok(p.notes?.some((f) => /event_roi/.test(f)), p.notes?.join("\n"));
});

test("metric() 写的标题对上几个指标（同名）：不猜，退回列出这几个的名字", async () => {
  const seg = { op: "add", kind: "segment", name: "big_spend", value: { name: "big_spend", title: "花费高的门店", description: "最近 7 天活动花费超过 1000 的门店", on: "store", where: "metric('活动花费') > 1000" } };
  const p = await plan([seg]);
  assert.equal(p.ok, false);
  if (p.ok) return;
  assert.match(p.refusal, /2 个指标的标题/);
  assert.match(p.refusal, /event_spend（活动花费）/);
  assert.match(p.refusal, /event_spend_store（活动花费）/);
});

test("指标的维度对不上属性或关系：去掉这一个维度并告知（不影响怎么算），不退回", async () => {
  const p = ok(await plan([ownMeasure(), ownMetric("watch_spend", { dimensions: ["store", "shop", "status"] })]));
  const m = p.target.after.metrics.find((x) => "name" in x && x.name === "watch_spend") as { dimensions: string[] };
  assert.deepEqual(m.dimensions.filter((d) => d !== "store_event"), ["store", "status"]);
  assert.ok(p.notes?.some((f) => /shop/.test(f)), p.notes?.join("\n"));
});

test("分群用到的场景指标还不能按分群的类型拆：同一批里的指标自动加上这个维度", async () => {
  const seg = { op: "add", kind: "segment", name: "busy_events", value: { name: "busy_events", title: "花费高的活动", description: "最近 7 天盯盘花费超过 1000 的活动", on: "store_event", where: "metric('watch_spend') > 1000" } };
  const p = ok(await plan([ownMeasure(), ownMetric("watch_spend", { dimensions: ["store"] }), seg]));
  const m = p.target.after.metrics.find((x) => "name" in x && x.name === "watch_spend") as { dimensions: string[] };
  assert.ok(m.dimensions.includes("store_event"), m.dimensions.join(","));
});

test("分群用到的公共指标不能按分群的类型拆：退回写清这个指标能按哪些类型拆、分群改成哪个类型（不再叫模型去改公共指标的维度）", async () => {
  const seg = { op: "add", kind: "segment", name: "busy_events", value: { name: "busy_events", title: "花费高的活动", description: "最近 7 天花费超过 1000 的活动", on: "store_event", where: "metric('event_spend') > 1000" } };
  const p = await plan([seg]);
  assert.equal(p.ok, false);
  if (p.ok) return;
  assert.match(p.refusal, /公共/);
  assert.match(p.refusal, /store/);
  assert.doesNotMatch(p.refusal, /在指标的维度里加上它。改法：按这句改/);
});

test("另立口径（variantOf）没写口径名：用指标的标题，不退回", async () => {
  const v = ownMetric("watch_roi", { title: "盯盘投产比", type: "ratio", measure: undefined, numerator: "event_revenue", denominator: "watch_cost", variantOf: "event_roi", format: "ratio" });
  const p = ok(await plan([ownMeasure(), { ...v, reason: "盯盘只看进行中的活动" }]));
  const m = p.target.after.metrics.find((x) => "name" in x && x.name === "watch_roi") as { variantLabel?: string };
  assert.equal(m.variantLabel, "盯盘投产比");
});

test("场景里 op: add 公共本体已有的指标、只是说明 / 同义词不同（或多写了不认识的字段）：按公共本体的用，丢掉这一条，不退回", async () => {
  const m = coreDef().metrics.find((x) => "name" in x && x.name === "event_roi") as unknown as Record<string, unknown>;
  const p = ok(await plan([{ op: "add", kind: "metric", name: "event_roi", value: { ...m, description: "每花一块钱带回多少收入", synonyms: ["ROI"], evidence: { preview: "1.8" } } }, ownMeasure(), ownMetric()]));
  assert.ok(!p.data.groups.flatMap((g) => g.items).some((i) => i.name === "event_roi"));
  assert.equal(p.data.split, undefined);
  assert.ok(p.notes?.some((f) => /投产比/.test(f)), p.notes?.join("\n"));
});

test("场景里 op: add 公共本体已有的指标、算法不同：存成这个场景的口径（overrides + reason），不改公共本体", async () => {
  const m = coreDef().metrics.find((x) => "name" in x && x.name === "event_roi") as unknown as Record<string, unknown>;
  const p = ok(await plan([ownMeasure(), { op: "add", kind: "metric", name: "event_roi", value: { ...m, denominator: "watch_cost" }, reason: "用户选了只算进行中的活动" }]));
  const got = p.target.after.metrics.find((x) => "name" in x && x.name === "event_roi") as { overrides?: string; reason?: string; denominator?: string };
  assert.equal(got?.overrides, "event_roi");
  assert.equal(got?.denominator, "watch_cost");
  assert.match(got?.reason ?? "", /进行中/);
  assert.equal(p.data.split, undefined, "不拆成公共本体变更");
});

test("一条引用里写了一组类型（value 是数组、name 是随便起的）：拆成每个类型一条引用", async () => {
  const p = ok(await plan([{ op: "add", kind: "uses", name: "daily_watch", value: ["store", "store_event"], reason: "按天看活动" }]));
  assert.deepEqual([...(p.target.after.uses ?? [])].sort(), ["store", "store_event"]);
});

test("和草稿现在一样的提交：标成「没有要保存的」（unchanged），不当成错误", async () => {
  const p = ok(await plan([ownMeasure(), ownMetric()]));
  const { saveChangeSet } = await import("../server/ontology/change-set.ts");
  await saveChangeSet(owner, { target: sc.id, changes: [ownMeasure(), ownMetric()] }, { by: owner.userId, via: "assistant" });
  void p;
  const again = await plan([ownMeasure(), ownMetric()]);
  assert.equal(again.ok, false);
  if (again.ok) return;
  assert.equal(again.unchanged, true);
});

test("表达式用了这个位置不能用的函数：退回列出这里能用的函数，度量的 filter 里写 metric() 时指向分群", async () => {
  const p = await plan([ownMeasure("bad_cost", { filter: "metric('event_roi') < 1" }), ownMeasure("bad_cost2", { filter: "event_date == current_date()" })]);
  assert.equal(p.ok, false);
  if (p.ok) return;
  assert.match(p.refusal, /分群/);
  assert.match(p.refusal, /today\(\)/);
  assert.match(p.refusal, /contains/);
});

test("口径题按「排除哪些单」分（选项没说分母是哪种）：分子分母带着同样的排除条件，不因为没选的那项写了「笔数」退回", async () => {
  const { choiceMismatches } = await import("../shared/ontology/build/choice-check.ts");
  const choices = [
    {
      question: "算订单数和客单价时，测试单和已取消的怎么处理",
      picked: { const: "both", title: "都排除（只算正常成交的单）", description: "推荐：只算正常成交的单，测试单和已取消的都排除" },
      others: [{ const: "test_only", title: "只排除测试单，已取消的算进去", description: "已取消的单也算进笔数" }],
    },
  ];
  const def = {
    ...coreDef(),
    measures: [
      { name: "paid_sales", on: "store_event", agg: "sum", property: "revenue", filter: "status != 'test' && status != 'cancelled'", title: "成交订单金额合计" },
      { name: "paid_orders", on: "store_event", agg: "count", filter: "status != 'test' && status != 'cancelled'", title: "成交订单笔数" },
    ],
    metrics: [{ name: "daily_aov", title: "每日客单价", description: "成交订单金额 ÷ 成交订单笔数", type: "ratio", numerator: "paid_sales", denominator: "paid_orders", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" }],
  } as unknown as OntologyDef;
  assert.deepEqual(choiceMismatches(choices, def, ["daily_aov"]), []);
});

test("用户选了「排除 X」、这批的指标用的是本来就带筛选的度量（公共本体的或这批之外的）：算作已生效，不退回", async () => {
  const { batchUsesFilteredMeasure } = await import("../server/ontology/change-set.ts");
  const { normalizeChange } = await import("../shared/ontology/diff.ts");
  const core = { ...coreDef(), measures: [...coreDef().measures, { name: "valid_events", on: "store_event", agg: "count", filter: "status != 'test'", title: "有效活动数" }] } as unknown as OntologyDef;
  const reuse = normalizeChange({ op: "add", kind: "metric", name: "x", value: { name: "x", title: "有效活动数", type: "simple", measure: "valid_events", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number", description: "d" } } as never);
  assert.equal(batchUsesFilteredMeasure([reuse], coreDef(), core), true);
  const plain = normalizeChange({ op: "add", kind: "metric", name: "y", value: { name: "y", title: "活动花费", type: "simple", measure: "event_cost", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "number", description: "d" } } as never);
  assert.equal(batchUsesFilteredMeasure([plain], coreDef(), core), false);
});
