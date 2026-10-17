/**
 * 首页「今天」没取到的数据（fix/today-partial）：写明是哪一类、哪个平台、为什么；多个合成一行（最多点名 2 个，其余写「等」）；
 * 整类都取不到时写会影响哪几类提醒；展开 / 悬停有完整列表。纯函数 shared/today.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { todayGapOf, todayGapsView, type TodayGap } from "../shared/today.ts";

const tr = (l: Locale) => (s: string, p?: Record<string, string | number | null | undefined>) => translate(l, s, p);
const g = (o: Partial<TodayGap> & Pick<TodayGap, "check">): TodayGap => ({ platform: null, reason: "error", whole: false, ...o });

test("认出平台与原因：超时 / 限流 / 授权失效 / 其他出错；平台按来源名认（Shopify、Meta、Google Ads、GA4、Ptengine），认不出不写", () => {
  assert.deepEqual(todayGapOf("stock", "Shopify：platform_error"), g({ check: "stock", platform: "Shopify" }));
  assert.deepEqual(todayGapOf("anomaly", { source: "Meta", code: "rate_limited" }), g({ check: "anomaly", platform: "Meta", reason: "rate_limited" }));
  assert.deepEqual(todayGapOf("anomaly", new Error("今天的检测超时")), g({ check: "anomaly", reason: "timeout" }));
  assert.deepEqual(todayGapOf("stock", "shopify: The operation was aborted due to timeout"), g({ check: "stock", platform: "Shopify", reason: "timeout" }));
  assert.deepEqual(todayGapOf("goal", { source: "Google Ads", code: "auth_failed" }), g({ check: "goal", platform: "Google Ads", reason: "auth" }));
  assert.deepEqual(todayGapOf("goal", "Meta：not_connected"), g({ check: "goal", platform: "Meta", reason: "auth" }));
  assert.deepEqual(todayGapOf("rule", new Error("db locked")), g({ check: "rule" }));
  // 平台给的 HTTP 状态
  assert.equal(todayGapOf("anomaly", { source: "Meta", code: "platform_error", status: 429 }).reason, "rate_limited");
  assert.equal(todayGapOf("anomaly", { source: "Meta", code: "platform_error", detail: { status: 504, timeout: true } }).reason, "timeout");
});

test("一项：一行只说「Shopify 库存这次没取到，下个整点再看」（不写「平台超时」这类机器话）；原因与会影响哪一类提醒在展开的列表里", () => {
  const v = todayGapsView([g({ check: "stock", platform: "Shopify", reason: "timeout" })], tr("zh"));
  assert.equal(v.line, "Shopify 库存这次没取到，下个整点再看");
  assert.deepEqual(v.full, ["Shopify 库存：平台这次响应太慢"]);
  const whole = todayGapsView([g({ check: "stock", platform: "Shopify", reason: "timeout", whole: true })], tr("zh"));
  assert.equal(whole.line, "Shopify 库存这次没取到，下个整点再看");
  assert.deepEqual(whole.full, ["Shopify 库存：平台这次响应太慢，这次没法提醒「主推商品库存」"]);
  // 没有平台
  assert.equal(todayGapsView([g({ check: "goal" })], tr("zh")).line, "目标进度这次没取到，下个整点再看");
});

test("多项合成一行：最多点名 2 个，其余写「等 N 项」；同一类同一平台同一原因只算一次；完整列表一条不少", () => {
  const gaps = [
    g({ check: "stock", platform: "Shopify", reason: "timeout", whole: true }),
    g({ check: "anomaly", platform: "Meta", reason: "rate_limited" }),
    g({ check: "anomaly", platform: "Meta", reason: "rate_limited" }),
    g({ check: "goal", platform: "Meta", reason: "rate_limited", whole: true }),
  ];
  const v = todayGapsView(gaps, tr("zh"));
  // 按提醒的先后（库存 → 目标 → 异常）点名：最要紧的先说
  assert.equal(v.line, "Shopify 库存、Meta 目标进度等 3 项这次没取到，下个整点再看");
  assert.deepEqual(v.full, ["Shopify 库存：平台这次响应太慢，这次没法提醒「主推商品库存」", "Meta 目标进度：平台这会儿请求太多，这次没法提醒「目标进度」", "Meta 关键指标：平台这会儿请求太多"]);
  const two = todayGapsView(gaps.slice(0, 2), tr("zh"));
  assert.equal(two.line, "Shopify 库存、Meta 关键指标这次没取到，下个整点再看");
  assert.equal(todayGapsView([], tr("zh")).line, null);
});

test("英文、日文也写明平台与原因，不留语境前缀", () => {
  const gaps = [g({ check: "stock", platform: "Shopify", reason: "timeout", whole: true }), g({ check: "anomaly", platform: "Meta", reason: "rate_limited" })];
  for (const l of ["en", "ja"] as const) {
    const v = todayGapsView(gaps, tr(l));
    assert.match(v.line!, /Shopify/);
    assert.match(v.line!, /Meta/);
    assert.doesNotMatch(v.line! + v.full.join(""), /today::|[库存指标数据平台超时限流这次没取到]{3}/, `${l}: ${v.line}`);
  }
});
