// 真实模型走查 10-16（/tmp/kumi-trust-real）发现的问题（fix/trust-real-1016）：
// 1. 同一指标算了两次（30 天 / 7 天、黑色 / 黑红两件），「怎么算的」只解释了第一次；
// 2. 比率没取全也写「数字偏小」（界面与给模型的 answerNotes）；
// 3. 按记录认出时「改」里没有同名的其他几件；「范围」里的商品看不出是哪件；
// 4. 分组标签露出平台编号「【xn】【大组】（meta · 120247406914880009）」；
// 5. 420 宽时结果行被挤出可视区；6. 结果行日期格式、比率分子分母的币种、取数时间与缓存两种说法。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExplainPanel } from "../src/features/cards/ExplainPanel.tsx";
import { dataText, explainBlocks, incompleteText, scopeParts } from "../src/features/cards/explain.ts";
import { turnAssumptions, withAlternatives } from "../src/features/conversation/assumptionView.ts";
import { metricExplainOf, type MetricExplain } from "../shared/ontology/trust.ts";
import type { CardSourceInfo, CardSourceMetric } from "../shared/cards/types.ts";
import type { Step } from "../src/features/conversation/types.ts";

const base: CardSourceMetric = { name: "platform_roas", title: "ROAS（平台口径）", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], fetchedAt: Date.UTC(2026, 9, 15, 22, 40) };
const roas = (from: string, to: string, extra: Partial<MetricExplain> = {}): MetricExplain => ({ formula: { kind: "ratio", numerator: "转化价值（平台自报）", denominator: "花费", money: { numerator: true, denominator: true } }, period: { from, to }, timezone: "Asia/Shanghai", complete: true, summable: false, ...extra });
const src = (stepId: string, explain: MetricExplain, m: Partial<CardSourceMetric> = {}): CardSourceInfo => ({ stepId, label: "ROAS（平台口径） · 平台口径 v1 · 实时 · 只含 Meta", metric: { ...base, ...m, explain } });

test("1. 同一指标算了两次（30 天与 7 天）：各自一块，标题写明日期；黑色、黑红两件的可售库存也各一块，标题写哪件；完全一样的重复计算只留一块", () => {
  const blocks = explainBlocks([src("c30", roas("2026-09-16", "2026-10-15")), src("c7", roas("2026-10-09", "2026-10-15")), src("c30b", roas("2026-09-16", "2026-10-15"))], "zh");
  assert.deepEqual(
    blocks.map((b) => [b.source.stepId, b.heading]),
    [
      ["c30", "ROAS（平台口径） · 9/16–10/15（30 天）"],
      ["c7", "ROAS（平台口径） · 10/9–10/15（7 天）"],
    ],
  );
  const stock = (id: string, title: string, handle: string): CardSourceInfo => ({
    stepId: id,
    label: "可售库存 · 自有口径 v1 · 实时 · 只含 Shopify",
    metric: { ...base, name: "stock_units", title: "可售库存", perspective: "ours", explain: { current: true, complete: true, summable: true, filters: [{ title: "商品", values: [`${title}（${handle}）`] }] } },
  });
  const s = explainBlocks([stock("a", "[Regina Pro] ブーツ", "boots-reginapro-black"), stock("b", "[Regina Pro] ブーツ", "boots-reginapro-blackrubyred")], "zh");
  assert.deepEqual(
    s.map((b) => b.heading),
    ["可售库存 · [Regina Pro] ブーツ（boots-reginapro-black）", "可售库存 · [Regina Pro] ブーツ（boots-reginapro-blackrubyred）"],
  );
  // 界面上也是两块
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: [src("c30", roas("2026-09-16", "2026-10-15")), src("c7", roas("2026-10-09", "2026-10-15"))] }));
  assert.equal((html.match(/data-card-explain-block/g) ?? []).length, 2);
  // 只有一次计算：不加标题
  assert.deepEqual(
    explainBlocks([src("c7", roas("2026-10-09", "2026-10-15"))]).map((b) => b.heading),
    [null],
  );
});

test("2. 比率没取全：写「只算了取到的部分，可能和全量有出入」，不写「偏小」；合计类照旧「数字偏小」；三语", () => {
  const cut = { coverage: { rows: 3300, ratio: 0.4, reason: "deadline" }, complete: false };
  assert.equal(incompleteText({ ...base, truncated: true, explain: roas("2026-10-09", "2026-10-15", cut) }, "zh"), "没取全：时限内只取到约 40%（3,300 条），只算了取到的部分，可能和全量有出入");
  assert.equal(incompleteText({ ...base, truncated: true, explain: roas("2026-10-09", "2026-10-15", { ...cut, summable: true }) }, "zh"), "没取全：时限内只取到约 40%（3,300 条），数字偏小");
  assert.equal(incompleteText({ ...base, truncated: true, explain: roas("2026-10-09", "2026-10-15", cut) }, "en"), "Incomplete: only about 40% (3,300 rows) was fetched in time, calculated only from what was fetched, so it may differ from the full data");
  assert.doesNotMatch(incompleteText({ ...base, truncated: true, explain: roas("2026-10-09", "2026-10-15", cut) }, "ja")!, /小さく/);
  // 结果里的指标类型 → summable：ratio / derived 不是合计类，求和 / 计数是
  const value = (type: string) => ({ metric: { name: "x", type, format: "number" }, period: { from: "2026-10-01", to: "2026-10-07" }, rows: [] });
  assert.equal(metricExplainOf(value("ratio"), undefined)!.summable, false);
  assert.equal(metricExplainOf(value("simple"), undefined)!.summable, true);
  assert.equal(metricExplainOf(value("simple"), { kind: "metric_trust", v: 1, formula: { kind: "agg", agg: "avg", measure: "客单价", on: "订单" }, period: { arg: "last_7_days", applies: true, weekStart: "monday", tzSource: "ontology" } })!.summable, false);
});

test("2. 给模型的 answerNotes：比率没取全不让说「偏小」，合计类照旧", async () => {
  const { metricAnswerNotes } = await import("../server/ontology/tools.ts");
  const r = (type: string) =>
    ({ metric: { name: "x", type, title: "x", version: 1, perspective: "platform", scope: "core" }, provenance: { title: "x", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] }, truncated: true, coverage: { rows: 3300, ratio: 0.4, reason: "deadline" }, rows: [], total: { value: 1 } }) as never;
  const ratio = metricAnswerNotes(r("ratio")).join("\n");
  assert.match(ratio, /the ratio only covers the fetched part and may differ from the full data \(not necessarily lower; don't call it understated\)/);
  assert.doesNotMatch(ratio.replace(/don't call it understated/g, ""), /偏小|understated/);
  assert.match(metricAnswerNotes(r("simple")).join("\n"), /In your answer, say the numbers are understated/);
});

const step = (o: Partial<Step> & Pick<Step, "toolName" | "args">): Step => ({ id: o.toolName, kind: "ontology", kindLabel: "", name: "", argsSummary: "", status: "done", children: [], ...o }) as Step;
const black = { oid: "oaaaaaaaaaaaaaaaaaaaa", title: "[Regina Pro] ブーツ", type: "product", handle: "boots-reginapro-black", status: "在售", stock: 2583 };
const red = { oid: "obbbbbbbbbbbbbbbbbbbb", title: "[Regina Pro] ブーツ", type: "product", handle: "boots-reginapro-blackrubyred", status: "在售", stock: 1341 };

test("3. 按记录认出（这一轮没有同名几件）：「改」先只给全店，点开时按名字去取同名几件（lazy）；取到后选项是「链接名 · 状态 · N 件」；「范围」里商品带链接名", () => {
  const steps = [
    step({ toolName: "resolve_entity", args: { text: "主推商品" }, result: "[step:c0]\n{}", details: { kind: "resolve_trust", v: 1, featured: { via: "record", record: { title: "x", type: "本月主推" }, picked: [black], alternatives: [] } } }),
    step({ toolName: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", filters: { product: black.oid } }, result: "[step:c1]\n" + JSON.stringify({ metric: { name: "stock_units" }, period: { from: "2026-10-16", to: "2026-10-16" }, rows: [] }), details: { kind: "metric_trust", v: 1, period: { arg: "today", applies: false, weekStart: "monday", tzSource: "metric" } } }),
  ];
  const [a] = turnAssumptions(steps, "zh");
  assert.deepEqual(a.lazy, { type: "product", title: black.title, oid: black.oid });
  const full = withAlternatives(a, [red], "zh");
  assert.equal(full.lazy, undefined);
  assert.equal(full.question, "同名的还有 1 件，要换成哪件？");
  assert.deepEqual(
    full.options.map((o) => o.label),
    ["boots-reginapro-black · 在售 · 2,583 件", "boots-reginapro-blackrubyred · 在售 · 1,341 件", "不按主推，算全店"],
  );
  // 取不到：照旧只有全店
  assert.deepEqual(
    withAlternatives(a, [], "zh").options.map((o) => o.id),
    ["current", "store"],
  );
  const e: MetricExplain = { current: true, complete: true, featured: { via: "auto", record: { title: "x", type: "本月主推" }, picked: [black], alternatives: [] } };
  assert.deepEqual(scopeParts(e, "zh"), ["现在的数（不按日期）", "按「本月主推」记录只算「[Regina Pro] ブーツ（boots-reginapro-black）」"]);
});

test("4. 同名分组：商品写链接名；活动的编号是长串数字，改用各不相同的状态，分不出就「同名 · 第 N 个」（三语），不露平台编号", async () => {
  const { sameNameTails } = await import("../server/ontology/metrics.ts");
  const campaign = {
    name: "campaign",
    title: "广告活动",
    primaryKey: ["platform", "external_id"],
    titleProperty: "name",
    properties: [
      { name: "platform", type: "single_select", options: [{ value: "meta", label: "Meta" }] },
      { name: "external_id", type: "identifier" },
      { name: "name", type: "text" },
      { name: "status", type: "single_select", options: [{ value: "ACTIVE", label: "投放中" }, { value: "PAUSED", label: "已暂停" }] },
    ],
  } as never;
  const item = (id: string, ext: string, status: string) => ({ id, key: { platform: "meta", external_id: ext }, obj: { platform: "meta", external_id: ext, name: "【xn】【大组】", status } });
  const byStatus = sameNameTails(campaign, [item("o1", "120247406914880009", "ACTIVE"), item("o2", "120247472881840009", "PAUSED")], "zh");
  assert.deepEqual([...byStatus.values()], ["投放中", "已暂停"]);
  const same = sameNameTails(campaign, [item("o2", "120247472881840009", "ACTIVE"), item("o1", "120247406914880009", "ACTIVE")], "zh");
  assert.deepEqual(Object.fromEntries(same), { o1: "同名 · 第 1 个", o2: "同名 · 第 2 个" });
  assert.equal(sameNameTails(campaign, [item("o1", "1202474069148800", "ACTIVE"), item("o2", "1202474728818400", "ACTIVE")], "en").get("o1"), "same name · #1");
  for (const v of [...byStatus.values(), ...same.values()]) assert.doesNotMatch(v, /\d{6,}/);
  const product = { name: "product", title: "商品", primaryKey: ["handle"], titleProperty: "title", properties: [{ name: "handle", type: "identifier" }, { name: "title", type: "text" }] } as never;
  const p = sameNameTails(product, [{ id: "a", key: { handle: "boots-reginapro-black" } }, { id: "b", key: { handle: "boots-reginapro-brown" } }], "zh");
  assert.deepEqual([...p.values()], ["boots-reginapro-black", "boots-reginapro-brown"]);
});

const rowsExplain = (): MetricExplain => ({
  ...roas("2026-10-09", "2026-10-15"),
  groupBy: ["日期"],
  byDate: true,
  rows: [
    { label: "2026-10-09", value: 2.41, numerator: 2890.5, denominator: 1200, currency: "USD" },
    { label: "2026-10-10", value: 2.21, numerator: 2650, denominator: 1199, currency: "USD" },
  ],
  rowCount: 2,
  format: "ratio",
  currency: "USD",
  parts: { numerator: "转化价值（平台自报）", denominator: "花费", money: { numerator: true, denominator: true } },
});

test("5 / 6. 结果行：分组格可以换行（不 nowrap）、值那一列始终在、不横向滚动；日期写「10/9」；比率的分子分母带币种", () => {
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: [src("c7", rowsExplain())] }));
  const rows = html.slice(html.indexOf("data-card-explain-rows"));
  assert.doesNotMatch(rows.slice(0, rows.indexOf(">")), /overflow-x/);
  assert.match(rows, /<td class="[^"]*break-words[^"]*">10\/9<\/td>/);
  assert.doesNotMatch(rows, /<td class="[^"]*whitespace-nowrap[^"]*">10\/9/);
  assert.doesNotMatch(rows, /2026-10-09/);
  assert.match(rows, /\$2,890\.50|US\$2,890\.50|\$2,891/);
  assert.match(rows, /\$1,200|US\$1,200/);
});

test("6. 取数时间与缓存只留一种说法：复用了缓存写「N 秒前取的」，没复用写「几点取的」；缓存 0 秒按现取写时间", () => {
  const cached = dataText({ ...base, explain: roas("2026-10-09", "2026-10-15", { cacheAgeSeconds: 40 }) }, "zh");
  assert.doesNotMatch(cached.text, /\d{2}:\d{2} 取的/);
  assert.match(cached.text, /40 秒前取的/);
  const zero = dataText({ ...base, explain: roas("2026-10-09", "2026-10-15", { cacheAgeSeconds: 0 }) }, "zh");
  assert.doesNotMatch(zero.text, /秒前/);
  assert.match(zero.text, /取的/);
});

// ---------------------------------------------------------------- fix/live-partial-1016 的不全日子：界面写「只取到一部分 / 没取到」
const partialValue = () => ({
  metric: { name: "platform_roas", type: "ratio", format: "ratio", title: "ROAS（平台口径）" },
  period: { from: "2026-09-16", to: "2026-09-25" },
  groupBy: ["date"],
  grain: "day",
  truncated: true,
  coverage: { rows: 800, ratio: 0.6, reason: "deadline", partialDays: ["2026-09-18", "2026-09-23"], missingDays: ["2026-09-25"] },
  // 实时结果里取到过数的日子才有行：只取到一部分的 9/18、9/23 有行、不给数；没取到的 9/25 有行（分子分母另一边取到过）
  rows: [
    { group: { date: "2026-09-17" }, value: 2.1, numerator: 210, denominator: 100 },
    { group: { date: "2026-09-18" }, value: null, numerator: null, denominator: null, incomplete: "partial" },
    { group: { date: "2026-09-23" }, value: null, numerator: null, denominator: null, incomplete: "partial" },
    { group: { date: "2026-09-25" }, value: null, numerator: null, denominator: null, incomplete: "missing" },
  ],
});

test("不全的日子：「怎么算的」的数据一行写明「9/18、9/23 只取到一部分；9/25 没取到，没给数」；结果行写「只取到一部分 / 没取到」，不是 0 或空白；出处行照旧提醒色", async () => {
  const e = metricExplainOf(partialValue(), undefined)!;
  assert.deepEqual(e.coverage?.partialDays, ["2026-09-18", "2026-09-23"]);
  assert.deepEqual(e.coverage?.missingDays, ["2026-09-25"]);
  assert.deepEqual(
    e.rows!.map((r) => r.incomplete ?? null),
    [null, "partial", "partial", "missing"],
  );
  const m = { ...base, truncated: true, explain: e };
  const warn = dataText(m, "zh").warn!;
  assert.match(warn, /9\/18、9\/23 只取到一部分；9\/25 没取到，没给数/);
  assert.match(dataText(m, "en").warn!, /9\/18, 9\/23 only partly fetched; 9\/25 not fetched, so no number is shown/);
  const html = renderToStaticMarkup(h(ExplainPanel, { id: "x", sources: [{ stepId: "c", label: "ROAS", metric: m }] }));
  assert.match(html, /data-row-gap="partial"[^>]*>只取到一部分</);
  assert.match(html, /data-row-gap="missing"[^>]*>没取到</);
  const { anyIncomplete } = await import("../src/features/cards/explain.ts");
  assert.equal(anyIncomplete([{ stepId: "c", label: "ROAS", metric: m }]), true);
});

test("不全的日子：卡片的表格格子写「只取到一部分」，图表下面写是哪几天（不画成 0、不留空白）", async () => {
  const { gapsOf, gapLine } = await import("../src/features/cards/gaps.ts");
  const { CardView } = await import("../src/features/cards/CardView.tsx");
  const { CardEnvContext } = await import("../src/features/cards/CardImage.tsx");
  const m = { ...base, truncated: true, explain: metricExplainOf(partialValue(), undefined)! };
  const sources = [{ stepId: "c", label: "ROAS", metric: m }];
  const gaps = gapsOf(sources);
  assert.equal(gaps.get("2026-09-18"), "partial");
  assert.equal(gaps.get("2026-09-23"), "partial", "按天的结果只带了前几行：其余的日子按 coverage 补");
  assert.equal(gaps.get("2026-09-25"), "missing");
  assert.equal(gapLine(["2026-09-17", "2026-09-18", "2026-09-25"], gaps, "zh"), "9/18 只取到一部分；9/25 没取到，没给数");
  const card = (type: "table" | "chart") =>
    ({
      kind: "card",
      v: 1,
      verification: { status: "verified", checked: 1, unverified: [], invalidSources: [] },
      card: {
        type,
        title: "每天 ROAS",
        actions: [],
        warnings: [],
        sources,
        data:
          type === "table"
            ? { columns: [{ key: "date", label: "日期", type: "date" }, { key: "roas", label: "ROAS", type: "number" }], rows: [{ date: "2026-09-17", roas: 2.1 }, { date: "2026-09-18", roas: null }] }
            : { kind: "bar", x: { key: "date", label: "日期", type: "time" }, series: [{ key: "roas", label: "ROAS" }], rows: [{ date: "2026-09-17", roas: 2.1 }, { date: "2026-09-18", roas: null }] },
      },
    }) as never;
  const render = (d: never) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1" } }, h(CardView, { details: d })));
  const table = render(card("table"));
  assert.match(table, /data-cell-gap="partial"[^>]*>只取到一部分</);
  const chart = render(card("chart"));
  assert.match(chart, /data-card-gaps[^>]*>.*9\/18、9\/23 只取到一部分；9\/25 没取到，没给数/);
  assert.equal(gapLine(["2026-10-02", "2026-10-03", "2026-10-04", "2026-10-06", "2026-10-07"], new Map([["2026-10-02", "missing"], ["2026-10-03", "missing"], ["2026-10-04", "missing"], ["2026-10-06", "missing"], ["2026-10-07", "missing"]]), "zh"), "10/2–10/4、10/6、10/7 没取到，没给数");
  assert.match(chart, /data-card-sources="true" class="[^"]*text-warn-fg/);
});
