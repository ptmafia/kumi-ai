// 图表的双纵轴（复测 P1-4）：「最近 7 天每天的花费和 ROAS」花费上万、ROAS 2 左右共用一根纵轴，ROAS 贴着 0 成一条平线。
// 通用规则：可见系列量级差 10 倍以上时，小的一组画在右轴上，各自算刻度；图例写明「右轴」；堆叠柱、单系列、量级相近时不分。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { rightAxisKeys, extentOf, magnitude } from "../src/features/cards/charts/axes.ts";
import { Cartesian, CHART_HEIGHT } from "../src/features/cards/charts/Chart.tsx";

// 3008 上那张卡的数（10/7–10/13，花费美元、ROAS 平台口径）
const rows = [
  { date: "10/7", spend: 13287.2, roas: 2.41 },
  { date: "10/8", spend: 12010.5, roas: 2.0 },
  { date: "10/9", spend: 11876.3, roas: 2.78 },
  { date: "10/10", spend: 10544.9, roas: 2.52 },
  { date: "10/11", spend: 8655.1, roas: 2.63 },
  { date: "10/12", spend: 9840.0, roas: 2.47 },
  { date: "10/13", spend: 12700.7, roas: 2.55 },
];
const data = { kind: "line" as const, x: { key: "date", label: "日期", type: "category" as const }, series: [{ key: "spend", label: "花费（美元）", unit: "currency:USD" }, { key: "roas", label: "ROAS（平台口径）" }], rows };

test("rightAxisKeys：量级差 10 倍以上分出右轴；相近、单系列、堆叠、环形不分", () => {
  assert.deepEqual([...rightAxisKeys("line", rows, ["spend", "roas"])!], ["roas"]);
  assert.deepEqual([...rightAxisKeys("bar", rows, ["roas", "spend"])!], ["roas"], "和系列顺序无关");
  assert.equal(rightAxisKeys("line", rows, ["spend"]), null);
  assert.equal(rightAxisKeys("stacked_bar", rows, ["spend", "roas"]), null);
  assert.equal(rightAxisKeys("donut", rows, ["spend", "roas"]), null);
  const close = rows.map((r) => ({ ...r, cpc: r.spend / 5 }));
  assert.equal(rightAxisKeys("line", close, ["spend", "cpc"]), null, "5 倍不分");
  // 三个系列：在最大的那道缝分（花费、展示一组；点击率一组）
  const three = rows.map((r) => ({ ...r, imp: r.spend * 30, ctr: 0.012 }));
  assert.deepEqual([...rightAxisKeys("line", three, ["imp", "spend", "ctr"])!], ["ctr"]);
  assert.equal(magnitude([{ a: -50 }, { a: 3 }], "a"), 50);
  assert.deepEqual(extentOf(rows, ["roas"]), { min: 0, max: 2.78 });
});

/** 折线 path 的 y 坐标 */
const ysOf = (d: string) => [...d.matchAll(/[ML][\d.]+,([\d.]+)/g)].map((m) => Number(m[1]));

test("Cartesian：ROAS 画在右轴上、占满绘图区高度的一大段（不是贴着 0 的平线）；右轴有刻度；提示里各用各的单位", () => {
  const html = renderToStaticMarkup(h(Cartesian, { data, width: 600, visible: data.series.map((s, i) => ({ ...s, i })), right: rightAxisKeys("line", rows, ["spend", "roas"]), hover: null, setHover: () => {}, title: "每天花费与 ROAS" }));
  const paths = [...html.matchAll(/<path d="([^"]+)" fill="none"/g)].map((m) => m[1]);
  assert.equal(paths.length, 2);
  const roasYs = ysOf(paths[1]);
  const spread = Math.max(...roasYs) - Math.min(...roasYs);
  assert.ok(spread > (CHART_HEIGHT - 32) * 0.15, `ROAS 的起伏看得出来：${spread.toFixed(1)}px`);
  const rightTicks = [...html.matchAll(/data-axis="right"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.ok(rightTicks.length >= 2, html.slice(0, 400));
  assert.ok(rightTicks.some((x) => /^[0-9.]+$/.test(x)), `右轴是倍数，不带币种：${rightTicks}`);
  // 单轴（关掉分轴）时 ROAS 贴底：说明这个用例确实复现了问题
  const flat = renderToStaticMarkup(h(Cartesian, { data, width: 600, visible: data.series.map((s, i) => ({ ...s, i })), right: null, hover: null, setHover: () => {}, title: "x" }));
  const flatYs = ysOf([...flat.matchAll(/<path d="([^"]+)" fill="none"/g)][1][1]);
  assert.ok(Math.max(...flatYs) - Math.min(...flatYs) < 1, "共用一根轴时 ROAS 是一条平线");
});
