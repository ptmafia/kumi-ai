// 复测 P1-5：卡片副标题写「对比上周」，表里只有本期的数——没做的对比不能写在卡片上。
import test from "node:test";
import assert from "node:assert/strict";
import { dropUnbackedComparison, hasComparisonData } from "../shared/cards/comparison-claim.ts";

const table = (subtitle: string, columns = [{ key: "campaign", label: "广告活动" }, { key: "roas", label: "ROAS（平台口径）" }]) => ({ type: "table" as const, title: "上周 ROAS 最低的 3 个广告活动", subtitle, data: { columns, rows: [] } });

test("副标题说了对比、卡片没有对比数据：去掉那一段，其余保留", () => {
  // 3008 上那张卡的副标题
  assert.equal(dropUnbackedComparison(table("10/7–10/13 · ROAS（平台口径）· 实时只含 Meta · 对比上周")).subtitle, "10/7–10/13 · ROAS（平台口径） · 实时只含 Meta");
  assert.equal(dropUnbackedComparison(table("环比上周")).subtitle, undefined, "整段都是对比就去掉副标题");
  assert.equal(dropUnbackedComparison(table("Oct 5–11 | vs last week")).subtitle, "Oct 5–11");
});

test("真有对比数据时不动：KPI 带 compare、表格有「变化 / 上周」列、图表有上期系列", () => {
  const withCol = table("10/5–10/11 · 对比上周", [{ key: "roas", label: "ROAS" }, { key: "roas_prev", label: "上周 ROAS" }]);
  assert.equal(dropUnbackedComparison(withCol).subtitle, "10/5–10/11 · 对比上周");
  const kpi = { type: "kpi" as const, title: "花费", subtitle: "对比上周", data: { items: [{ label: "花费", value: 1, compare: { value: 2, label: "上周" } }] } };
  assert.equal(hasComparisonData(kpi), true);
  assert.equal(dropUnbackedComparison(kpi).subtitle, "对比上周");
  const kpiNo = { ...kpi, data: { items: [{ label: "花费", value: 1 }] } };
  assert.equal(dropUnbackedComparison(kpiNo).subtitle, undefined);
  const chart = { type: "chart" as const, title: "x", subtitle: "10/1–10/7 · 对比上周", data: { kind: "line", series: [{ key: "a", label: "本周" }, { key: "b", label: "上周" }] } };
  assert.equal(dropUnbackedComparison(chart).subtitle, "10/1–10/7 · 对比上周");
  // 没说对比：原样
  const plain = table("10/5–10/11 · 平台口径");
  assert.equal(dropUnbackedComparison(plain), plain);
});
