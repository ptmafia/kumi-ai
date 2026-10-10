// 跨源关系覆盖率（计划 M2-3 score_links）：数字可以复现；规范化（网址参数、前缀、数字、大小写）；对不上的高频值打码；
// 覆盖率低时给可以直接粘贴的修复写法。
import test from "node:test";
import assert from "node:assert/strict";
import { scoreLinks, normalizeLinkValue, valueShape, LINK_FIXES } from "../shared/ontology/build/links-score.ts";

// 10 笔订单：7 笔的落地页带 utm_id；其中 5 笔对得上 Meta 的广告活动编号；1 笔写的是活动名称；1 笔是邮箱（误填）
const ORDERS = [
  { id: 1, landing: "https://shop.example.com/?utm_source=meta&utm_id=2385001" },
  { id: 2, landing: "https://shop.example.com/?utm_source=meta&utm_id=2385001" },
  { id: 3, landing: "https://shop.example.com/p?utm_id=2385002&x=1" },
  { id: 4, landing: "https://shop.example.com/?utm_id=2385003" },
  { id: 5, landing: "https://shop.example.com/?utm_id=%202385003%20" },
  { id: 6, landing: "https://shop.example.com/?utm_id=Double11_Retarget" },
  { id: 7, landing: "https://shop.example.com/?utm_id=a%40example.com" },
  { id: 8, landing: "https://shop.example.com/" },
  { id: 9, landing: null },
  { id: 10 },
];
const CAMPAIGNS = [{ campaign: { id: "2385001" } }, { campaign: { id: "2385002" } }, { campaign: { id: "2385003" } }, { campaign: { id: "2385004" } }];

test("订单 utm_id 对 Meta 广告活动：带值 70%，其中 71.43% 对得上，格式一致 71.43%；对不上的值打码", () => {
  const s = scoreLinks(ORDERS, "landing", CAMPAIGNS, "/campaign/id", { normalize: { urlParam: "utm_id" }, titles: { a: "订单", b: "Meta 的广告活动", field: "utm_id" }, platform: "meta" });
  assert.equal(s.rows, 10);
  assert.equal(s.withValue, 7);
  assert.equal(s.presence, 0.7);
  assert.equal(s.matched, 5);
  assert.equal(s.coverage, 0.7143);
  assert.equal(s.overall, 0.5);
  assert.equal(s.formatConsistency, 0.7143);
  assert.deepEqual(s.unmatchedTop, [
    { value: "Double11_Retarget", count: 1 },
    { value: "a***@example.com", count: 1 },
  ]);
  assert.deepEqual(s.notes[0], { message: "{n} 条{a}里 {presence} 带了{field}，其中 {coverage} 能对上{b}", params: { n: 10, a: "订单", presence: "70%", field: "utm_id", coverage: "71%", b: "Meta 的广告活动" } });
  assert.ok(s.notes.some((n) => n.message.startsWith("{field}的写法不统一")));
  assert.deepEqual(s.fixes, [], "全部记录里 50% 对得上，不算低");
  // 同样的输入同样的数字
  assert.deepEqual(scoreLinks(ORDERS, "landing", CAMPAIGNS, "/campaign/id", { normalize: { urlParam: "utm_id" } }).coverage, s.coverage);
});

test("覆盖率低时给 Meta / Google Ads 的修复写法", () => {
  const few = ORDERS.slice(5);
  const s = scoreLinks(few, "landing", CAMPAIGNS, "/campaign/id", { normalize: { urlParam: "utm_id" }, platform: "google_ads" });
  assert.equal(s.matched, 0);
  assert.deepEqual(s.fixes, [LINK_FIXES.google_ads]);
  assert.match(s.fixes[0].paste, /\{campaignid\}/);
  assert.match(LINK_FIXES.meta!.paste, /utm_id=\{\{campaign\.id\}\}/);
  assert.ok(s.notes.some((n) => n.message.startsWith("覆盖率低于")));
});

test("规范化与边界：前缀、只留数字、大小写；两边都空", () => {
  assert.equal(normalizeLinkValue("act_1001", { stripPrefix: ["act_"] }), "1001");
  assert.equal(normalizeLinkValue("#1001", { digitsOnly: true }), "1001");
  assert.equal(normalizeLinkValue(" Meta ", { lower: true }), "meta");
  assert.equal(normalizeLinkValue("", {}), null);
  assert.equal(normalizeLinkValue({}, {}), null);
  assert.equal(normalizeLinkValue("https://x.com/?a=1", { urlParam: "utm_id" }), null);
  assert.equal(valueShape("2385"), "digits");
  assert.equal(valueShape("double11"), "slug");
  assert.equal(valueShape("Double11"), "mixed");
  assert.equal(valueShape("双 11"), "text");
  const none = scoreLinks([], "a", CAMPAIGNS, "/campaign/id");
  assert.equal(none.coverage, 0);
  assert.equal(none.notes[0].message, "{a}没有数据，算不了覆盖率");
  const noB = scoreLinks(ORDERS, "landing", [], "/campaign/id", { normalize: { urlParam: "utm_id" } });
  assert.equal(noB.notes[0].message, "{b}没有数据，算不了覆盖率");
  // 账户编号：一边带 act_，一边不带
  const acc = scoreLinks([{ a: "act_1001" }, { a: "act_1002" }], "a", [{ id: "1001" }], "id", { normalize: { stripPrefix: ["act_"] } });
  assert.equal(acc.coverage, 0.5);
});
