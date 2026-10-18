// 「怎么算的」「我替你做了这些选择」的界面（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：
// 默认收起、展开四行里只有口径 · 范围 · 数据（没有独立核对就不写「核对」）、技术标识只在最底下一行、没取全时出处行变提醒色并写明取到多少；
// 选择块每条写半句来源、能改时带「改」（aria-expanded），改的选项替用户发一句「按这个重算」；三种语言。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { ExplainPanel } from "../src/features/cards/ExplainPanel.tsx";
import { dataText, formulaText, incompleteText, scopeParts, techLine } from "../src/features/cards/explain.ts";
import { sourceNotes } from "../src/features/cards/sources.ts";
import { Assumptions } from "../src/features/conversation/Assumptions.tsx";
import { distinctParts, turnAssumptions } from "../src/features/conversation/assumptionView.ts";
import { resolveCard } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { CardDetails, CardSourceMetric } from "../shared/cards/types.ts";
import type { MetricExplain } from "../shared/ontology/trust.ts";
import type { Step } from "../src/features/conversation/types.ts";

const explain: MetricExplain = {
  formula: { kind: "ratio", numerator: "转化价值（平台自报）", denominator: "花费" },
  period: { from: "2026-10-08", to: "2026-10-14", arg: "last_7_days" },
  timezone: "Asia/Shanghai",
  grain: "day",
  groupBy: ["日期"],
  complete: true,
  rows: Array.from({ length: 7 }, (_, i) => ({ label: `2026-10-${String(8 + i).padStart(2, "0")}`, value: 2 + i / 10, numerator: 200 + i, denominator: 100 })),
  rowCount: 7,
  format: "ratio",
  parts: { numerator: "转化价值（平台自报）", denominator: "花费" },
};
const metric: CardSourceMetric = { name: "platform_roas", title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], ontologyId: "o1", ontologyV: 13, fetchedAt: Date.UTC(2026, 9, 15, 3, 58), summary: "平台自报的转化价值 ÷ 花费", explain };

function details(m: CardSourceMetric | undefined): CardDetails {
  const p = parseCardSpec({ type: "kpi", title: "ROAS（平台口径）· 最近 7 天", data: { items: [{ label: "ROAS", value: { $ref: "call_m#/total/value" } }] } });
  if (!p.ok) throw new Error(p.error);
  const r = resolveCard(p.spec, (id) => (id === "call_m" ? { stepId: id, label: "ROAS（平台口径） · 实时 · 只含 Meta", ok: true, text: "", value: { total: { value: 2.52 } }, ...(m ? { metric: m } : {}) } : undefined));
  return { kind: "card", v: 1, ...r };
}
const render = (d: CardDetails) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1", onOpenStep: () => {} } }, h(CardView, { details: d })));

test("指标卡默认收起：出处行带「怎么算的」开关（aria-expanded=false）；不是本体指标的出处没有开关", () => {
  const html = render(details(metric));
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*data-card-explain-toggle[^>]*>怎么算的<\/button>/);
  assert.doesNotMatch(html, /data-card-explain=/);
  assert.doesNotMatch(render(details(undefined)), /data-card-explain-toggle/);
});

test("展开：口径 · 范围 · 数据三行（不写「核对」），算法、期间、时区、每天一行、取全了；结果行前 5 行，「看全部 7 行」；技术标识只在最底下一行", () => {
  const d = details(metric);
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: d.card.sources, onOpenStep: () => {} }));
  const dts = [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((m) => m[1]);
  assert.deepEqual(dts, ["口径", "范围", "数据"]);
  assert.doesNotMatch(html, /核对/);
  assert.match(html, /ROAS（平台口径） = 转化价值（平台自报） ÷ 花费/);
  assert.match(html, /数字是平台自己报的（平台口径）。平台自报的转化价值 ÷ 花费/);
  assert.match(html, /10\/8–10\/14（7 天）；每天一行；/);
  assert.match(html, /按「日期」分组；没有别的筛选/);
  assert.match(html, /实时从 Meta 取 · .* 取的 · 取全了/);
  assert.equal((html.match(/<tr class="border-t/g) ?? []).length, 5, "先列 5 行");
  assert.match(html, /aria-expanded="false"[^>]*>看全部 7 行/);
  assert.match(html, /技术细节：指标 platform_roas · 口径 v1 · 本体 v13 · Asia\/Shanghai/);
  // 技术标识不出现在三行里
  const dl = html.slice(html.indexOf("<dl"), html.indexOf("</dl>"));
  assert.doesNotMatch(dl, /platform_roas|Asia\/Shanghai/);
  assert.match(html, /查看计算步骤/);
});

test("没取全：出处行本身是提醒色、前面写「没取全」，下面一行写取到多少；展开的「数据」行同样写明", () => {
  const cut: CardSourceMetric = { ...metric, truncated: true, explain: { ...explain, complete: false, coverage: { rows: 3300, ratio: 0.4, reason: "deadline" } } };
  const html = render(details(cut));
  assert.match(html, /data-card-sources="true" class="[^"]*text-warn-fg/);
  assert.match(html, /没取全 · /);
  assert.match(html, /ROAS（平台口径） · 没取全：时限内只取到约 40%（3,300 条），数字偏小/);
  assert.equal(dataText(cut, "zh").warn, "没取全：时限内只取到约 40%（3,300 条），数字偏小");
  assert.equal(incompleteText(cut, "en"), "Incomplete: only about 40% (3,300 rows) was fetched in time, so the numbers are low");
  // 没有 explain 的旧卡片：照旧的截断提示
  assert.deepEqual(sourceNotes([{ stepId: "a", label: "x", metric: { ...metric, truncated: true, explain: undefined } }]), ["ROAS（平台口径） 的数据被截断（实时查询有上限），数字偏小"]);
  // 取全了：不变色
  assert.doesNotMatch(render(details(metric)), /text-warn-fg/);
});

test("库存这类现在的数、按主推记录只算一件：范围写「现在的数（不按日期）」与按哪条记录；三种语言的算法", () => {
  const stock: MetricExplain = {
    formula: { kind: "agg", agg: "sum", measure: "可售库存", on: "商品款式", property: "可售数量", condition: "在售、开了库存跟踪的款式，现在还能卖的件数加起来。" },
    current: true,
    timezone: "Asia/Shanghai",
    filters: [{ title: "商品", values: ["[Regina Pro] ブーツ"] }],
    featured: { via: "auto", record: { title: "x", type: "本月主推" }, picked: [{ oid: "o1", title: "[Regina Pro] ブーツ", type: "product" }], alternatives: [] },
    complete: true,
  };
  assert.deepEqual(scopeParts(stock, "zh"), ["现在的数（不按日期）", "按「本月主推」记录只算「[Regina Pro] ブーツ」"]);
  assert.equal(formulaText(stock.formula!, "可售库存", "zh"), "可售库存 = 「商品款式」的「可售数量」之和");
  assert.equal(formulaText(stock.formula!, "Available stock", "en"), 'Available stock = sum of "可售数量" across "商品款式"');
  assert.equal(formulaText({ kind: "agg", agg: "count", measure: "缺货款数", on: "商品款式" }, "缺货款数", "ja"), "缺货款数 = 「商品款式」の件数");
  assert.equal(techLine({ ...metric, explain: stock }, "en"), "Technical details: metric platform_roas · definition v1 · Ontology v13 · Asia/Shanghai");
});

const step = (o: Partial<Step> & Pick<Step, "toolName" | "args">): Step => ({ id: o.toolName, kind: "ontology", kindLabel: "", name: "", argsSummary: "", status: "done", children: [], ...o }) as Step;
const roasStep = step({
  toolName: "compute_metric",
  args: { metric: "platform_roas", period: "last_7_days" },
  result: "[step:c1]\n" + JSON.stringify({ metric: { name: "platform_roas", format: "ratio" }, period: { from: "2026-10-08", to: "2026-10-14" }, timezone: "Asia/Shanghai", rows: [] }),
  details: { kind: "metric_trust", v: 1, period: { arg: "last_7_days", applies: true, weekStart: "monday", tzSource: "ontology" }, basis: { why: "memory", term: "ROAS", chosen: { name: "platform_roas", label: "平台口径" }, alternatives: [{ name: "attributed_roas", label: "归因口径" }] } },
});
const black = { oid: "oaaaaaaaaaaaaaaaaaaaa", title: "[Regina Pro] ブーツ", type: "product", detail: { 商品链接名: "boots-reginapro-black", 商品编号: "9101", 商品状态: "在售", 库存合计: 2583 }, handle: "boots-reginapro-black", status: "在售", stock: 2583 };
const red = { oid: "obbbbbbbbbbbbbbbbbbbb", title: "[Regina Pro] ブーツ", type: "product", detail: { 商品链接名: "boots-reginapro-blackrubyred", 商品编号: "9102", 商品状态: "在售", 库存合计: 1341 }, handle: "boots-reginapro-blackrubyred", status: "在售", stock: 1341 };
const featuredSteps = [
  step({ toolName: "resolve_entity", args: { text: "主推商品" }, result: "[step:c0]\n{}", details: { kind: "resolve_trust", v: 1, featured: { via: "pick", record: { title: "x", type: "本月主推", from: "2026-10-01", to: "2026-10-31", source: "对话录入" }, picked: [black], alternatives: [red] } } }),
  step({ toolName: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", filters: { product: black.oid } }, result: "[step:c1]\n" + JSON.stringify({ metric: { name: "stock_units" }, period: { from: "2026-10-16", to: "2026-10-16" }, rows: [] }), details: { kind: "metric_trust", v: 1, period: { arg: "today", applies: false, weekStart: "monday", tzSource: "metric" } } }),
];

test("选择块：口径（按你之前说的偏好）+ 时间（10/8–10/14，不含今天，本体设置的时区）；改的选项替用户发「按这个重算」", () => {
  const items = turnAssumptions([roasStep], "zh");
  assert.deepEqual(
    items.map((x) => [x.label, x.value, x.extra ?? ""]),
    [
      ["ROAS 口径", "平台口径", ""],
      ["时间范围", "10/8–10/14（7 天）", "，不含今天"],
    ],
  );
  assert.equal(items[0].why, "按你之前说的偏好");
  assert.match(items[1].why, /^按「最近 7 天」 · .+（本体设置的时区）$/);
  assert.equal(items[0].options.find((o) => !o.current)?.message, "「ROAS」改用「归因口径」，按这个重算");
  assert.equal(items[1].options.find((o) => o.id === "last_30_days")?.message, "把时间范围换成「最近 30 天」，按这个重算");
  assert.equal(items[1].options[0].current, true);
  const en = turnAssumptions([roasStep], "en");
  assert.equal(en[1].label, "Time range");
  assert.equal(en[1].options.find((o) => o.id === "last_week")?.message, 'Change the time range to "Last week (calendar week)" and recalculate');
  const ja = turnAssumptions([roasStep], "ja");
  assert.equal(ja[0].why, "以前に指定された好みに従って");
});

test("选择块：按主推记录认的那件，写链接名与「按「本月主推」记录 · 10/1–10/31 · 来源：对话录入」；同名的其余几件可换、也能改成全店", () => {
  const [a] = turnAssumptions(featuredSteps, "zh");
  assert.equal(a.label, "主推的是");
  assert.equal(a.value, "[Regina Pro] ブーツ");
  assert.equal(a.extra, " · boots-reginapro-black");
  assert.equal(a.why, "按「本月主推」记录 · 10/1–10/31 · 来源：对话录入");
  assert.equal(a.question, "同名的还有 1 件，要换成哪件？");
  assert.deepEqual(
    a.options.map((o) => o.label),
    ["boots-reginapro-black · 在售 · 2,583 件", "boots-reginapro-blackrubyred · 在售 · 1,341 件", "不按主推，算全店"],
  );
  assert.equal(a.options[1].message, "把主推的那件换成「[Regina Pro] ブーツ」（boots-reginapro-blackrubyred），按这个重算");
});

test("选择块的界面：标题、每条带「改」（aria-expanded=false，读屏写清改哪条）；不能发消息时没有「改」；没有选择时整块不出", () => {
  const items = turnAssumptions([roasStep, ...featuredSteps], "zh");
  const html = renderToStaticMarkup(h(Assumptions, { items, onAsk: () => {} }));
  assert.match(html, /aria-label="我替你做了这些选择"/);
  assert.equal((html.match(/aria-expanded="false"/g) ?? []).length, 3);
  assert.match(html, /aria-label="改「时间范围」"/);
  assert.match(html, /不对就改，我按新的重算/);
  const ro = renderToStaticMarkup(h(Assumptions, { items }));
  assert.doesNotMatch(ro, /aria-expanded/);
  assert.deepEqual(turnAssumptions([step({ toolName: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: "today" }, result: "{}", details: undefined })]), []);
});

test("「改」的选项只写业务名 · 状态 · 件数（静态稿「黑色 · 在售 · 2,582 件」）：标题里能区分的那段优先，区分不出来再用链接名；不露编号、没有「现在」这类残词", () => {
  assert.deepEqual(distinctParts(["[Regina Pro] ブーツ（ブラック）", "[Regina Pro] ブーツ（ブラックルビーレッド）", "[Regina Pro] ブーツ（ブラウン）"]), ["ブラック", "ブラックルビーレッド", "ブラウン"]);
  assert.deepEqual(distinctParts(["亚麻衬衫 白 M", "亚麻衬衫 黑 M"]), ["白", "黑"]);
  assert.deepEqual(distinctParts(["同名", "同名"]), ["", ""]);
  const named = (o: typeof black, title: string) => ({ ...o, title });
  const brown = { oid: "occcccccccccccccccccc", title: "x", type: "product", status: "草稿" };
  const steps = [
    step({ toolName: "resolve_entity", args: { text: "主推商品" }, result: "[step:c0]\n{}", details: { kind: "resolve_trust", v: 1, featured: { via: "pick", record: { title: "x", type: "本月主推" }, picked: [named(black, "[Regina Pro] ブーツ（ブラック）")], alternatives: [named(red, "[Regina Pro] ブーツ（ブラックレッド）"), { ...brown, title: "[Regina Pro] ブーツ（ブラウン）" }] } } }),
    featuredSteps[1],
  ];
  const [a] = turnAssumptions(steps, "zh");
  assert.deepEqual(
    a.options.map((o) => o.label),
    ["ブラック · 在售 · 2,583 件", "ブラックレッド · 在售 · 1,341 件", "ブラウン · 草稿", "不按主推，算全店"],
  );
  // 正文以商品名为主，链接名在后面
  assert.equal(a.value, "[Regina Pro] ブーツ（ブラック）");
  assert.equal(a.extra, " · boots-reginapro-black");
  for (const lang of ["zh", "en", "ja"] as const)
    for (const x of [...turnAssumptions(steps, lang), ...turnAssumptions([roasStep], lang)])
      for (const o of x.options) {
        assert.doesNotMatch(o.label, /\b9\d{3}\b|_roas|last_\d+_days|this_month|现在|current|現在/, `${lang}: ${o.label}`);
      }
  // 旧会话的对象没有 status / stock：只写能区分的那段，不拼 detail 里的编号
  const old = { oid: "oddddddddddddddddddddd", title: "[Regina Pro] ブーツ", type: "product", detail: { 商品链接名: "boots-reginapro-beige", 商品编号: "9104" } };
  const [b] = turnAssumptions([{ ...steps[0], details: { kind: "resolve_trust", v: 1, featured: { via: "pick", picked: [black], alternatives: [old] } } }, featuredSteps[1]], "zh");
  assert.equal(b.options[1].label, "boots-reginapro-beige");
  const html = renderToStaticMarkup(h(Assumptions, { items: [a], onAsk: () => {} }));
  assert.doesNotMatch(html, /现在/);
  assert.equal(turnAssumptions(steps, "en")[0].options[0].label, "ブラック · 在售 · 2,583 in stock");
});
