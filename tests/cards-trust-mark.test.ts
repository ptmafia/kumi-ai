// 卡片上的认证标记（T 可信与可控，设计 §1.2）：来源行每个本体指标后一个小标记——已认证 / 默认口径；「默认口径」不再混在来源文字里；
// 「怎么算的」最上面一行「认证」：谁、何时认证为团队口径，或默认口径还没确认；三种语言。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { ExplainPanel } from "../src/features/cards/ExplainPanel.tsx";
import { sourceLabel, trustMark } from "../src/features/cards/sources.ts";
import { certificationText } from "../src/features/cards/explain.ts";
import { setBasisConfirmed } from "../src/features/cards/basisState.ts";
import { resolveCard } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { CardDetails, CardSourceMetric, CardSourceInfo } from "../shared/cards/types.ts";

const base: CardSourceMetric = { name: "platform_roas", title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], ontologyId: "o1" };
const at = Date.UTC(2026, 9, 20, 4, 0);
const certified: CardSourceMetric = { ...base, certified: { by: "王小明", at } };
const dflt: CardSourceMetric = { ...base, defaultBasis: true };
const src = (m: CardSourceMetric): CardSourceInfo => ({ stepId: "call_m", label: "ROAS", metric: m });

test("trustMark：已认证 / 默认口径 / 默认口径确认过之后不再标 / 没有信息不标", () => {
  setBasisConfirmed(false);
  assert.equal(trustMark(src(certified), "zh")?.kind, "certified");
  assert.match(trustMark(src(certified), "zh")!.title, /王小明 · .*认证为团队口径/);
  assert.equal(trustMark(src(dflt), "zh")?.kind, "default");
  assert.equal(trustMark(src(dflt), "zh")?.title, "按数据包的通行算法算的，团队还没确认");
  assert.equal(trustMark(src(base), "zh"), null);
  assert.equal(trustMark({ stepId: "s", label: "查询对象" }, "zh"), null);
  setBasisConfirmed(true);
  assert.equal(trustMark(src(dflt), "zh"), null);
  setBasisConfirmed(false);
});

test("trustMark：认证人离开了 / 系统身份不写人", () => {
  assert.doesNotMatch(trustMark(src({ ...base, certified: { by: null, left: true, at } }), "zh")!.title, /null|undefined/);
  assert.match(trustMark(src({ ...base, certified: { by: null, left: true, at } }), "zh")!.title, /已离开的成员/);
  assert.match(trustMark(src({ ...base, certified: { by: null, at } }), "zh")!.title, /^.*认证为团队口径$/);
});

test("sourceLabel 不再把「默认口径」写进来源文字（改成标记）", () => {
  setBasisConfirmed(false);
  assert.doesNotMatch(sourceLabel(src(dflt), "zh"), /默认口径/);
  assert.match(sourceLabel(src(dflt), "zh"), /ROAS（平台口径） · 实时 · 只含 Meta/);
});

test("certificationText：三种语言", () => {
  assert.match(certificationText(certified, "zh")!, /^王小明 · .* 认证为团队口径$/);
  assert.match(certificationText(certified, "en")!, /^Certified as the team definition by 王小明 on /);
  assert.match(certificationText(certified, "ja")!, /^王小明 が .* にチームの定義として認定$/);
  assert.equal(certificationText(dflt, "zh"), "按数据包的通行算法算的，团队还没确认");
  assert.equal(certificationText(dflt, "en"), "Uses the data pack's standard formula; the team hasn't confirmed it yet");
  assert.equal(certificationText(base, "zh"), null);
});

function details(m: CardSourceMetric): CardDetails {
  const p = parseCardSpec({ type: "kpi", title: "ROAS · 最近 7 天", data: { items: [{ label: "ROAS", value: { $ref: "call_m#/total/value" } }] } });
  if (!p.ok) throw new Error(p.error);
  const r = resolveCard(p.spec, (id) => (id === "call_m" ? { stepId: id, label: "ROAS", ok: true, text: "", value: { total: { value: 2.52 } }, metric: m } : undefined));
  return { kind: "card", v: 1, ...r };
}
const render = (d: CardDetails) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1", onOpenStep: () => {} } }, h(CardView, { details: d })));

test("来源行：已认证画绿色勾 + 「已认证」，默认口径画「默认口径」，悬停写清是什么", () => {
  setBasisConfirmed(false);
  const a = render(details(certified));
  assert.match(a, /data-trust-mark="certified"[^>]*title="王小明 · [^"]*认证为团队口径"/);
  assert.match(a, />已认证</);
  const b = render(details(dflt));
  assert.match(b, /data-trust-mark="default"[^>]*title="按数据包的通行算法算的，团队还没确认"/);
  assert.match(b, />默认口径</);
  assert.doesNotMatch(render(details(base)), /data-trust-mark/);
});

test("「怎么算的」：有认证信息时最上面一行「认证」；没有时照旧三行", () => {
  const rows = (m: CardSourceMetric) => [...renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: [src(m)] })).matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((x) => x[1]);
  assert.deepEqual(rows(certified), ["认证", "口径", "数据"]);
  assert.deepEqual(rows(dflt), ["认证", "口径", "数据"]);
  assert.deepEqual(rows(base), ["口径", "数据"]);
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: [src(certified)] }));
  assert.match(html, /已认证/);
  assert.match(html, /王小明 .* 认证为团队口径/);
});
