/**
 * 卡片口径出处（计划 M1-8，设计 §4.5）：
 *   - 来源标签的各种组合：实时只含 Meta、实时含多个来源、场景口径、平台口径、团队维护；
 *   - compute_metric 的结果 → 卡片出处带结构化口径（metric），卡片底部「来源：」按界面语言渲染，悬停看口径一句话；
 *   - 结果被截断、含多个币种时卡片上有提示；标了自有口径指标名却引用别的步骤的出处加「平台口径」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { metricDrawerTarget, sourceLabel, sourceNotes } from "../src/features/cards/sources.ts";
import { resolveCard } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { CardDetails, CardSourceMetric } from "../shared/cards/types.ts";
import { metricSourceLabel } from "../shared/ontology/labels.ts";
import { metricSourceOf } from "../server/engine/cards/sources.ts";

const base: CardSourceMetric = { name: "platform_roas", title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta", "Google Ads"] };

test("来源标签：实时只含 Meta / 含多个来源、场景口径、自有口径、团队维护；三种语言", () => {
  assert.equal(metricSourceLabel(base), "ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta、Google Ads");
  assert.equal(metricSourceLabel({ ...base, title: "花费", platforms: ["Meta"] }), "花费 · 平台口径 v1 · 实时 · 只含 Meta");
  assert.equal(metricSourceLabel({ ...base, title: "ROAS", perspective: "ours", scope: "promo", scenarioTitle: "大促复盘", version: 3 }), "ROAS · 大促复盘口径 v3 · 实时 · 含 Meta、Google Ads");
  assert.equal(metricSourceLabel({ ...base, title: "ROAS", perspective: "ours", version: 2 }), "ROAS · 自有口径 v2 · 实时 · 含 Meta、Google Ads");
  assert.equal(metricSourceLabel({ ...base, title: "预算", perspective: "ours", mode: "stored", platforms: [] }), "预算 · 自有口径 v1 · 团队维护");
  assert.equal(metricSourceLabel({ ...base, title: "Spend", platforms: ["Meta"] }, "en"), "Spend · Platform-reported v1 · Live · Meta only");
  assert.match(metricSourceLabel(base, "ja"), /媒体報告値 v1/);
});

test("compute_metric 的结果 → 出处的口径（字段对应 provenance）；截断、多币种带上", () => {
  const value = {
    metric: { name: "platform_roas", version: 1, title: "ROAS（平台口径）", summary: "平台自报的转化价值 ÷ 花费", perspective: "platform", scope: "core" },
    provenance: { title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "core", mode: "live", fetchedAt: 1700000000000, platforms: ["Meta", "Google Ads"] },
    truncated: true,
    ontology: { id: "ontology_core1", v: 3 },
    totals: [{ value: 2, currency: "CNY" }, { value: 3, currency: "USD" }],
    rows: [],
  };
  assert.deepEqual(metricSourceOf(value), { ...base, ontologyId: "ontology_core1", ontologyV: 3, fetchedAt: 1700000000000, summary: "平台自报的转化价值 ÷ 花费", truncated: true, currencies: ["CNY", "USD"] });
  assert.equal(metricSourceOf({ rows: [] }), null);
});

function details(metric: CardSourceMetric | undefined, platformReported = false): CardDetails {
  const p = parseCardSpec({ type: "kpi", title: "双 11 ROAS", data: { items: [{ label: "Meta ROAS", value: { $ref: "call_m#/rows/0/value" } }] } });
  if (!p.ok) throw new Error(p.error);
  const r = resolveCard(p.spec, (id) => (id === "call_m" ? { stepId: id, label: "ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta、Google Ads", ok: true, text: "", value: { rows: [{ value: 3 }] }, ...(metric ? { metric } : {}) } : undefined));
  if (platformReported) r.card.sources[0].platformReported = true;
  return { kind: "card", v: 1, ...r };
}
const render = (d: CardDetails) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1", onOpenStep: () => {} } }, h(CardView, { details: d })));

test("卡片底部「来源：」按界面语言写口径，悬停看口径一句话；截断、多币种另起一行提示", () => {
  const d = details({ ...base, summary: "平台自报的转化价值 ÷ 花费" });
  assert.equal(d.card.sources[0].metric?.name, "platform_roas", "出处带结构化口径");
  const html = render(d);
  assert.match(html, /来源：.*ROAS（平台口径） · 平台口径 · 实时 · 含 Meta、Google Ads/, "界面的「来源：」不写版本号（乔布斯评审 P2-3），给模型的 source 照旧带");
  assert.match(html, /title="平台自报的转化价值 ÷ 花费"/);
  // 英文、日文：同一个出处按界面语言渲染
  assert.equal(sourceLabel(d.card.sources[0], "en"), "ROAS（平台口径） · Platform-reported · Live · includes Meta, Google Ads");
  assert.match(sourceLabel(d.card.sources[0], "ja"), /^ROAS（平台口径） · 媒体報告値 · /);
  const warn = render(details({ ...base, truncated: true, currencies: ["CNY", "USD"] }));
  assert.match(warn, /ROAS（平台口径） 的数据被截断（实时查询有上限），数字偏小/);
  assert.match(warn, /ROAS（平台口径） 含多个币种（CNY、USD），按币种分别计算，没有合计/);
  const en = sourceNotes(details({ ...base, truncated: true, currencies: ["CNY", "USD"] }).card.sources, "en");
  assert.deepEqual(en, ["ROAS（平台口径）: data was truncated (live queries have a limit), so the numbers are low", "ROAS（平台口径） includes several currencies (CNY, USD); each is computed separately with no combined total"]);
  assert.equal(sourceNotes(details({ ...base, truncated: true }).card.sources, "ja").length, 1);
  // 没有截断、单币种：没有提示
  assert.deepEqual(sourceNotes(details(base).card.sources), []);
});

test("标了自有口径指标名却引用平台自报字段：出处加「平台口径」；不是指标的出处照旧", () => {
  const d = details(undefined, true);
  assert.equal(sourceLabel(d.card.sources[0]), "ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta、Google Ads · 平台口径", "没有结构化口径的旧出处照原样写服务端给的标签");
  assert.equal(sourceLabel({ stepId: "x", label: "读取报表" }), "读取报表");
  assert.equal(sourceLabel({ stepId: "x", label: "读取报表", platformReported: true }), "读取报表 · 平台口径");
  assert.equal(sourceLabel({ stepId: "x", label: "Read report", platformReported: true }, "en"), "Read report · Platform-reported");
});

test("点「来源：」里的指标出处：打开只读的指标抽屉（按本体 id 和本体里的指标名）；不是指标的出处仍然跳到步骤", () => {
  assert.deepEqual(metricDrawerTarget({ stepId: "c", label: "x", metric: { ...base, ontologyId: "ontology_core1", ontologyV: 3 } }), { ontology: "ontology_core1", name: "platform_roas", version: 1, ontologyV: 3 });
  // 场景口径：运行时的指标名带场景前缀，抽屉里用场景里的名字
  assert.deepEqual(metricDrawerTarget({ stepId: "c", label: "x", metric: { ...base, name: "promo.roas", scope: "promo", ontologyId: "ontology_sc1" } }), { ontology: "ontology_sc1", name: "roas", version: 1 });
  // 旧卡片没有本体 id：公共本体的指标按 core 打开；场景的没法定位，退回跳到步骤
  assert.deepEqual(metricDrawerTarget({ stepId: "c", label: "x", metric: base }), { ontology: "core", name: "platform_roas", version: 1 });
  assert.equal(metricDrawerTarget({ stepId: "c", label: "x", metric: { ...base, name: "promo.roas", scope: "promo" } }), null);
  assert.equal(metricDrawerTarget({ stepId: "c", label: "读取报表" }), null);
  assert.equal(metricDrawerTarget({ stepId: "c", label: "读取报表", platformReported: true }), null);
});

test("工具步骤的出处名按界面语言写（「查询对象」→ Query objects），字典里没有的原样", () => {
  assert.equal(sourceLabel({ stepId: "s", label: "查询对象" }, "en"), "Query objects");
  assert.equal(sourceLabel({ stepId: "s", label: "我的工具" }, "en"), "我的工具");
});

test("出处里的本体动作（服务端存「本体动作 · 动作名」）：框架文字按界面语言，动作名原样（N9a-2）", () => {
  assert.equal(sourceLabel({ stepId: "s1", label: "本体动作 · 改预算" }, "zh"), "本体动作 · 改预算");
  assert.doesNotMatch(sourceLabel({ stepId: "s1", label: "本体动作 · 改预算" }, "en"), /本体动作/);
  assert.match(sourceLabel({ stepId: "s1", label: "本体动作 · 改预算" }, "en"), /改预算/);
});
