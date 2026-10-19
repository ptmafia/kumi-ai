// 真实模型走查 9（一般项）：从走查的三份样例数据长出类型——
// - 中文列名不再生成 field_1：按词表切词换成英文，词表里没有的用拼音；
// - 店长、联系人这类人名列标个人信息、类型是「文本」（不是「编号」）；
// - 「成交单数」这类计数列不认成金额；
// - 没有日期列、列名带「本周 / 本月」的：提示加一个周期日期，不静默长成长期存在的东西。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { growType, propertyNameOf } from "../shared/ontology/build/grow-type.ts";
import { profileTable } from "../shared/ontology/build/profile.ts";

const csv = (file: string) => {
  const lines = readFileSync(new URL(`./fixtures/ontology/real-walk-9/${file}`, import.meta.url), "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const columns = lines[0].split(",");
  return { columns, rows: lines.slice(1).map((l) => Object.fromEntries(l.split(",").map((v, i) => [columns[i], v]))) };
};
const grow = (file: string, name: string, title: string) => growType({ table: csv(file), name, title, sourceLabel: file, locale: "zh", currency: "CNY" });
const props = (g: ReturnType<typeof growType>) => Object.fromEntries(g.properties.map((p) => [p.column, p]));

test("中文列名生成有意义的英文名（不再是 field_N），词表里没有的用拼音", () => {
  const leads = props(grow("leads.csv", "lead", "线索"));
  assert.equal(leads["公司"].property, "company");
  assert.equal(leads["阶段"].property, "stage");
  assert.equal(leads["负责销售"].property, "sales_owner");
  assert.equal(leads["来源渠道"].property, "source_channel");
  assert.equal(leads["创建日期"].property, "created_date");
  assert.equal(props(grow("opportunities.csv", "opportunity", "商机"))["预计成交日期"].property, "expected_deal_date");
  const events = props(grow("store-events.csv", "store_event", "门店活动"));
  assert.equal(events["到店人数"].property, "visitors");
  assert.equal(events["成交单数"].property, "deal_orders");
  assert.equal(events["成交金额"].property, "deal_amount");
  assert.equal(events["活动费用"].property, "campaign_cost");
  for (const file of ["stores.csv", "store-events.csv", "leads.csv", "opportunities.csv", "communities.csv"])
    for (const p of grow(file, "x", "X").properties) assert.doesNotMatch(p.property, /^field_\d+$/, `${file}「${p.column}」→ ${p.property}`);
  // 词表里没有的字用拼音
  assert.equal(propertyNameOf("核销码"), "hexiaoma");
  assert.equal(propertyNameOf("会员等级说明"), "member_dengjishuoming");
  // 以前的名字不变
  assert.equal(propertyNameOf("粉丝数"), "followers");
  assert.equal(propertyNameOf("联系人微信"), "contact_wechat");
  assert.equal(propertyNameOf("日期"), "record_date");
});

test("人名列（店长、联系人）标个人信息、类型是文本，不是编号；负责销售这类团队成员不标个人信息", () => {
  const stores = props(grow("stores.csv", "store", "门店"));
  assert.equal(stores["店长"].type, "text");
  assert.equal(stores["店长"].pii, "personal");
  const leads = props(grow("leads.csv", "lead", "线索"));
  assert.equal(leads["联系人"].type, "text");
  assert.equal(leads["联系人"].pii, "personal");
  assert.equal(leads["邮箱"].pii, "contact");
  assert.equal(leads["负责销售"].pii, undefined, "按销售拆要看得到名字");
  // 画像里也一样：先认个人信息再定类型
  const prof = profileTable(csv("stores.csv")).columns.find((c) => c.column === "店长")!;
  assert.equal(prof.propertyType, "text");
});

test("计数列不认成金额：成交单数是数字，成交金额、活动费用是金额", () => {
  const events = props(grow("store-events.csv", "store_event", "门店活动"));
  assert.equal(events["成交单数"].type, "number");
  assert.equal(events["到店人数"].type, "number");
  assert.equal(events["成交金额"].type, "currency");
  assert.equal(events["活动费用"].type, "currency");
  assert.equal(props(grow("communities.csv", "community", "社群"))["本周下单数"].type, "number");
});

test("没有日期列、声明了 periodGrain 的列（「本周发言数」）：提示加一个周期日期（按周存），有日期列的不提示（WP11：不按周期词认，审计 #66）", () => {
  const g = growType({ table: csv("communities.csv"), name: "community", title: "社群", sourceLabel: "communities.csv", locale: "zh", currency: "CNY", columns: [{ column: "本周发言数", periodGrain: "week" }, { column: "本周下单数", periodGrain: "week" }] });
  assert.equal(g.kind.kind, "entity");
  assert.deepEqual(g.period, { columns: ["本周发言数", "本周下单数"], grain: "week" });
  assert.ok(g.notes.some((n) => /覆盖上一次的数/.test(n.message)));
  assert.deepEqual(Object.values(g.periodProps), ["week", "week"]);
  assert.equal(grow("communities.csv", "community", "社群").period, undefined, "没声明不按列名猜");
  assert.equal(grow("store-events.csv", "store_event", "门店活动").period, undefined);
  assert.equal(grow("stores.csv", "store", "门店").period, undefined);
});
