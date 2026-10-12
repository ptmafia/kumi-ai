// 概览页的主行动区（计划 M2-9 第 1 条）：第一屏只回答三件事——这套本体是什么、现在能不能用、下一步做什么；
// 按状态给出唯一的主按钮（检查并发布 / 去接数据 / 去问问题），其余是次要按钮。单一主助手 S1-4：发布后 Kumi 就能用，不再绑定 Agent。
import test from "node:test";
import assert from "node:assert/strict";
import { askableQuestions, connectPrefill, fixPrefill, gapItems, heroPlan, readinessLine, withData } from "../src/features/ontology/overviewModel.ts";
import type { DataAccessItem } from "../src/features/ontology/templateModel.ts";

const item = (o: Partial<DataAccessItem>): DataAccessItem => ({ key: "platform:shopify", kind: "platform", platform: "shopify", label: "Shopify", status: "missing_integration", next: null, questions: [], later: [], ...o });
const shopify = item({ questions: ["这批新客的复购怎么样？", "本月订单数和客单价是多少？"] });
const upload = item({ key: "upload:marketing_initiative", kind: "upload", platform: undefined, label: "营销活动", status: "empty", questions: ["双 11 各渠道 ROAS（平台口径）"] });
const ga4Later = item({ key: "platform:ga4", platform: "ga4", label: "GA4", questions: [], later: ["上周网站的访问从哪些来源来？"] });

test("还没发布：能发布的人主按钮是「检查并发布」，次要是「让 Kumi 完善」", () => {
  assert.deepEqual(heroPlan({ status: "draft", canEdit: true, canPublish: true, gaps: 2 }), { primary: "publish", secondary: ["assistant"] });
  assert.deepEqual(heroPlan({ status: "dirty", canEdit: true, canPublish: true, gaps: 0 }), { primary: "publish", secondary: ["assistant"] });
});

test("编辑者不能发布公共本体：主按钮交给 Kumi；成员在有修改时仍能问已发布的版本", () => {
  assert.deepEqual(heroPlan({ status: "draft", canEdit: true, canPublish: false, gaps: 0 }), { primary: "assistant", secondary: [] });
  assert.deepEqual(heroPlan({ status: "dirty", canEdit: false, canPublish: false, gaps: 0 }), { primary: "ask", secondary: [] });
  assert.deepEqual(heroPlan({ status: "draft", canEdit: false, canPublish: false, gaps: 0 }), { primary: null, secondary: [] });
});

test("单一主助手 S1-4：已发布就能问——主按钮总是「去问问题」（Kumi），不再有「绑定到 Agent」；还缺数据时次要「去接数据」", () => {
  assert.deepEqual(heroPlan({ status: "published", canEdit: true, canPublish: true, gaps: 2 }), { primary: "ask", secondary: ["connect"] });
  assert.deepEqual(heroPlan({ status: "published", canEdit: true, canPublish: true, gaps: 0 }), { primary: "ask", secondary: [] });
  assert.deepEqual(heroPlan({ status: "published", canEdit: false, canPublish: false, gaps: 3 }), { primary: "ask", secondary: [] });
  for (const status of ["draft", "dirty", "published", "empty"] as const)
    for (const canEdit of [true, false]) {
      const p = heroPlan({ status, canEdit, canPublish: canEdit, gaps: 1 });
      assert.ok(![p.primary, ...p.secondary].includes("bind" as never), `${status}`);
    }
});

test("空的本体没有主行动区的按钮", () => {
  assert.deepEqual(heroPlan({ status: "empty", canEdit: true, canPublish: true, gaps: 0 }), { primary: null, secondary: [] });
});

test("缺口：只算接上后能多回答题的项（同意存储后才可答的不算）", () => {
  assert.deepEqual(gapItems([shopify, upload, ga4Later]).map((x) => x.key), ["platform:shopify", "upload:marketing_initiative"]);
  assert.deepEqual(gapItems(null), []);
});

test("「去接数据」交给构建助手的预填：一句话写缺什么（短，像人说的话）", () => {
  const text = connectPrefill([shopify, upload]);
  assert.match(text, /接入 Shopify、上传「营销活动」/);
  assert.match(text, /在这个对话里接/);
});

test("可以这样问：去掉要先上传数据才答得出的题（定义上能答、实际还没数据）", () => {
  assert.deepEqual(askableQuestions(["双 11 各渠道 ROAS（平台口径）", "上周各渠道花了多少钱？"], [upload, shopify]), ["上周各渠道花了多少钱？"]);
  assert.deepEqual(askableQuestions(undefined, [upload]), undefined);
});

test("现在能不能用：一句话写版本、Kumi 能不能用、基准问题现在能回答几道（已发布的版本），有修改时再写发布后能回答几道", () => {
  assert.equal(readinessLine({ status: "draft", v: 0, now: null, after: { a: 9, total: 12 } }), "还没发布，Kumi 还用不了。发布后，12 道基准问题里能回答 9 道。");
  assert.equal(readinessLine({ status: "published", v: 3, now: { a: 11, total: 12 }, after: null }), "v3 已发布，Kumi 现在就能用它回答。12 道基准问题里，现在能回答 11 道。");
  assert.equal(readinessLine({ status: "published", v: 2, now: null, after: null }), "v2 已发布，Kumi 现在就能用它回答。");
  assert.equal(readinessLine({ status: "dirty", v: 3, now: { a: 4, total: 12 }, after: { a: 8, total: 12 } }), "v3 在用，有修改还没发布。12 道基准问题里，现在能回答 4 道，发布后能回答 8 道。");
  assert.equal(readinessLine({ status: "dirty", v: 3, now: { a: 4, total: 12 }, after: { a: 4, total: 12 } }), "v3 在用，有修改还没发布。12 道基准问题里，现在能回答 4 道。");
});

test("有 Agent 提出、还没通过的修改拦着发布：主按钮先去处理「待处理」，不让人点进发布再被拦", () => {
  assert.deepEqual(heroPlan({ status: "dirty", canEdit: true, canPublish: true, gaps: 0, blocking: 14 }), { primary: "review", secondary: [] });
  assert.deepEqual(heroPlan({ status: "dirty", canEdit: true, canPublish: true, gaps: 0, blocking: 0 }), { primary: "publish", secondary: ["assistant"] });
});

test("能回答几道和「还缺什么」用同一个口径：定义上能答、但还没数据的题不算现在能回答（走查 8：「15 道能回答」又说「还缺合作，接上后多回答 11 道」）", () => {
  const answerable = ["双 11 各渠道 ROAS（平台口径）", "上周各渠道花了多少钱？", "这批新客的复购怎么样？"];
  // upload 那一项的题定义上能答、还没数据；shopify 那一项里只有一道是现在定义上能答的
  assert.deepEqual(withData({ a: 3, total: 5 }, answerable, [upload, shopify]), { a: 1, total: 5 });
  assert.deepEqual(withData({ a: 3, total: 5 }, answerable, []), { a: 3, total: 5 });
  assert.equal(withData(null, answerable, [upload]), null);
  // 读不到基准问题列表时不改
  assert.deepEqual(withData({ a: 3, total: 5 }, undefined, [upload]), { a: 3, total: 5 });
});
test("「还不能发布」交给构建助手处理：预填写清是哪套本体、问题清单（去重，最多 12 条，其余写还有几条）", () => {
  const text = fixPrefill("公共本体", ["还没有「达人」这类数据", "还没有「达人」这类数据", "指标「单次互动成本」没写时区"]);
  assert.match(text, /^公共本体还不能发布/);
  assert.match(text, /1\. 还没有「达人」这类数据\n2\. 指标「单次互动成本」没写时区/);
  assert.doesNotMatch(text, /3\./);
  const many = fixPrefill("公共本体", Array.from({ length: 15 }, (_, i) => `问题 ${i + 1}`));
  assert.match(many, /12\. 问题 12/);
  assert.doesNotMatch(many, /13\. /);
  assert.match(many, /还有 3 条/);
});
