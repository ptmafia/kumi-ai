// 走查 12「度量」与 G6：卡片里度量不单列成一类东西——标「计算方式」、归在用它的指标下面；指标带口径句；
// 改口径的前后对比写度量的显示名（不是 points_earned → points_earned_matched）；引用公共类型不再写「值 store」。
import test from "node:test";
import assert from "node:assert/strict";
import { applyChanges, normalizeChange } from "../shared/ontology/diff.ts";
import { CHANGE_FIELD_LABEL, CHANGE_KIND_NOUN, changeItem, changeRows, groupItems } from "../shared/ontology/changes.ts";
import type { ChangeOp, OntologyDef } from "../shared/ontology/types.ts";

const def = (): OntologyDef => ({
  types: [
    {
      name: "points_record", title: "积分流水", description: "每一笔积分的获得或兑换", kind: "event", origin: "native", storage: "stored", primaryKey: ["id"], titleProperty: "id",
      properties: [
        { name: "id", title: "流水号", type: "identifier", description: "流水号" },
        { name: "points", title: "积分", type: "number", description: "积分数" },
      ],
    },
  ],
  links: [],
  constraints: [],
  guidance: [],
  measures: [
    { name: "points_earned", on: "points_record", agg: "sum", property: "points", title: "获得积分" },
    { name: "points_redeemed", on: "points_record", agg: "sum", property: "points", title: "兑换积分" },
  ],
  metrics: [{ name: "redeem_rate", title: "积分兑换率", description: "兑换掉的积分占发放积分的比例", type: "ratio", numerator: "points_redeemed", denominator: "points_earned", dimensions: [], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "percent" }],
  actions: [],
});

const ctx = (published: OntologyDef, after: OntologyDef) => ({ published, before: published, after, layer: "core" as const });

test("「度量」在卡片上叫「计算方式」", () => {
  assert.equal(CHANGE_KIND_NOUN.measure, "changes::计算方式");
  assert.equal(CHANGE_FIELD_LABEL.measure, "field::计算方式");
});

test("G6：改口径的分子 / 分母写度量的显示名，不写标识", () => {
  const pub = def();
  const changes: ChangeOp[] = [
    normalizeChange({ op: "add", kind: "measure", name: "points_earned_matched", value: { name: "points_earned_matched", on: "points_record", agg: "sum", property: "points", filter: "matched", title: "获得积分（对得上会员）", description: "只算对得上会员的" } }),
    normalizeChange({ op: "update", kind: "metric", name: "redeem_rate", before: pub.metrics[0], value: { ...(pub.metrics[0] as object), denominator: "points_earned_matched" } } as never),
  ];
  const after = applyChanges(pub, changes);
  const item = changeItem(changes[1], ctx(pub, after));
  const den = item.rows.find((r) => r.field === CHANGE_FIELD_LABEL.denominator)!;
  assert.deepEqual(den.words, { before: ["获得积分"], after: ["获得积分（对得上会员）"] });
});

test("G6：引用公共类型那条不再列「值 store」", () => {
  assert.deepEqual(changeRows({ op: "add", kind: "uses", value: "store" } as never), []);
});

test("指标带口径句；度量记下用它的指标，分组时排在那个指标下面", () => {
  const pub = def();
  const changes: ChangeOp[] = [
    normalizeChange({ op: "add", kind: "measure", name: "orders", value: { name: "orders", on: "points_record", agg: "count", title: "流水笔数", description: "笔数" } }),
    normalizeChange({ op: "add", kind: "metric", name: "avg_points", value: { name: "avg_points", title: "每笔积分", description: "平均每笔流水的积分", type: "ratio", numerator: "points_earned", denominator: "orders", dimensions: [], grains: ["month"], timezone: "Asia/Shanghai", perspective: "ours", format: "number" } }),
  ];
  const after = applyChanges(pub, changes);
  const items = changes.map((c) => changeItem(c, ctx(pub, after)));
  const metric = items[1];
  assert.equal(metric.detail?.formula?.message, "{title} = {numerator} ÷ {denominator}");
  assert.deepEqual(metric.detail?.formula?.params, { title: "每笔积分", numerator: "获得积分", denominator: "流水笔数" });
  assert.deepEqual(items[0].usedBy, [{ name: "avg_points", title: "每笔积分" }]);
  const g = groupItems(items).find((x) => x.items.some((i) => i.kind === "metric"))!;
  assert.deepEqual(g.items.map((i) => i.kind), ["metric", "measure"], "计算方式排在指标下面");
  assert.equal(g.items[1].under, metric.id);
});
