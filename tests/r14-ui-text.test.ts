/**
 * 验收前真实复测 r14 的界面类 P1（docs/product-review/r14-ui-text）：
 * 1. 390 宽表格不把被问到的指标收进「更多」：排名依据那一列、两期对比的一对「前 / 后」列和名称列一起留着；
 * 2. 没取全的数不显示涨跌方向（红色下降箭头），改成中性提示；
 * 3. 卡片列名就是本体里的中文叫法时，按界面语言换成 WP17 生成的叫法（界面是中文时不动）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { visibleColumns } from "../src/features/cards/bodies/Table.tsx";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { localizeCardLabels } from "../shared/cards/localize-labels.ts";
import type { CardDetails, CardSourceMetric, ResolvedCard, TableColumn } from "../shared/cards/types.ts";

const metric = (name: string, title: string, explain?: Partial<NonNullable<CardSourceMetric["explain"]>>, extra: Partial<CardSourceMetric> = {}): CardSourceMetric =>
  ({ name, title, perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], ...(explain ? { explain: { complete: true, ...explain } } : {}), ...extra }) as CardSourceMetric;
const step = (stepId: string, value: unknown, m?: CardSourceMetric): StepSource => ({ stepId, label: m?.title ?? stepId, ok: true, text: JSON.stringify(value), value, ...(m ? { metric: m } : {}) });
function resolve(raw: unknown, steps: StepSource[]): CardDetails {
  const p = parseCardSpec(raw);
  if (!p.ok) throw new Error(p.error);
  const r = resolveCard(p.spec, (id) => steps.find((s) => s.stepId === id));
  return { kind: "card", v: 1, ...r };
}
const render = (d: CardDetails) => renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1" } }, h(CardView, { details: d })));
const shownKeys = (cols: TableColumn[], width: number) => visibleColumns(cols, width, false).shown.map((c) => c.key);

// 390 宽视口下卡片正文约 310px（r14 截图 p2-mix-390-card0）
const NARROW = 310;

test("r14 P1-3：「ROAS 最差的 3 个」在 390 宽下留着名称列和 ROAS（排名依据），花费即使模型标了 priority 1 也让位", () => {
  const ranked = {
    metric: { name: "roas", title: "ROAS（平台口径）" },
    ranking: { order: "asc", limit: 3, of: 107, unranked: 0 },
    rows: [
      { group: { campaign: { id: "o1", title: "【zt】【销量-图文】【fiona】" } }, value: 0.29, numerator: 112.6, denominator: 385.85, rank: 1 },
      { group: { campaign: { id: "o2", title: "【YJ】【销量-合创】【cecily】" } }, value: 0.29, numerator: 16.99, denominator: 58.22, rank: 2 },
      { group: { campaign: { id: "o3", title: "【zt】【大组】" } }, value: 0.42, numerator: 64.92, denominator: 154.48, rank: 3 },
    ],
  };
  const row = (i: number) => ({ rank: { $ref: `call_r#/rows/${i}/rank` }, name: { $ref: `call_r#/rows/${i}/group/campaign/title` }, spend: { $ref: `call_r#/rows/${i}/denominator` }, value: { $ref: `call_r#/rows/${i}/numerator` }, roas: { $ref: `call_r#/rows/${i}/value` } });
  const d = resolve(
    {
      type: "table",
      title: "上周 ROAS 最差的 3 个广告活动",
      data: {
        columns: [
          { key: "rank", label: "名次", type: "number" },
          { key: "name", label: "广告活动", type: "text" },
          { key: "spend", label: "花费", type: "currency", priority: 1 },
          { key: "value", label: "转化价值", type: "currency" },
          { key: "roas", label: "ROAS", type: "number", priority: 1 },
        ],
        rows: [row(0), row(1), row(2)],
      },
    },
    [step("call_r", ranked, metric("roas", "ROAS（平台口径）"))],
  );
  const cols = (d.card.data as { columns: TableColumn[] }).columns;
  const narrow = shownKeys(cols, NARROW);
  assert.ok(narrow.includes("name"), `名称列要留着：${narrow}`);
  assert.ok(narrow.includes("roas"), `被问到的 ROAS 要留着：${narrow}`);
  // 宽屏照旧全显示
  assert.deepEqual(shownKeys(cols, 650), ["rank", "name", "spend", "value", "roas"]);
  // 整行 $ref + map 的写法也认得出排名依据
  const d2 = resolve(
    {
      type: "table",
      title: "worst 3",
      data: {
        columns: [
          { key: "name", label: "Campaign", type: "text" },
          { key: "spend", label: "Spend", type: "currency" },
          { key: "value", label: "Conv. value", type: "currency" },
          { key: "roas", label: "ROAS", type: "number" },
        ],
        rows: { $ref: "call_r#/rows", map: { name: "/group/campaign/title", spend: "/denominator", value: "/numerator", roas: "/value" } },
      },
    },
    [step("call_r", ranked, metric("roas", "ROAS（平台口径）"))],
  );
  assert.ok(shownKeys((d2.card.data as { columns: TableColumn[] }).columns, NARROW).includes("roas"));
});

test("r14 P1-3：两周逐日对比在 390 宽下至少留一对「上上周 / 上周」列（不只剩「上上周花费」一列）", () => {
  const days = ["2026-10-05", "2026-10-06", "2026-10-07"];
  const days2 = ["2026-10-12", "2026-10-13", "2026-10-14"];
  const byDay = (ds: string[], base: number) => ({ grain: "day", period: { from: ds[0], to: ds[ds.length - 1] }, rows: ds.map((d, i) => ({ group: { date: d }, value: base + i })) });
  const steps = [
    step("call_s1", byDay(days, 100), metric("spend", "花费")),
    step("call_s2", byDay(days2, 200), metric("spend", "花费")),
    step("call_o1", byDay(days, 2), metric("roas", "ROAS（平台口径）")),
    step("call_o2", byDay(days2, 3), metric("roas", "ROAS（平台口径）")),
  ];
  const P1 = { from: days[0], to: days[2] };
  const P2 = { from: days2[0], to: days2[2] };
  const rows = [0, 1, 2].map((i) => ({ wd: ["周一", "周二", "周三"][i], d1: days[i].slice(5), s1: { $ref: `call_s1#/rows/${i}/value` }, o1: { $ref: `call_o1#/rows/${i}/value` }, s2: { $ref: `call_s2#/rows/${i}/value` }, o2: { $ref: `call_o2#/rows/${i}/value` } }));
  // 第 1 次的列顺序（星期、上上周日期、上上周花费、上上周 ROAS、上周花费、上周 ROAS）
  const d = resolve(
    {
      type: "table",
      title: "上周与上上周每天花费、ROAS 对比",
      data: {
        columns: [
          { key: "wd", label: "星期", type: "text" },
          { key: "d1", label: "上上周日期", type: "text" },
          { key: "s1", label: "上上周花费", type: "currency", period: P1 },
          { key: "o1", label: "上上周 ROAS", type: "number", period: P1 },
          { key: "s2", label: "上周花费", type: "currency", period: P2 },
          { key: "o2", label: "上周 ROAS", type: "number", period: P2 },
        ],
        rows,
      },
    },
    steps,
  );
  const narrow = shownKeys((d.card.data as { columns: TableColumn[] }).columns, NARROW);
  assert.deepEqual(narrow, ["wd", "s1", "s2"], `留名称列 + 一对花费：${narrow}`);
  // 模型没写 period（两次计算各一段）：按引用的计算认出是两段时间
  const d2 = resolve(
    {
      type: "table",
      title: "每天花费对比",
      data: {
        columns: [
          { key: "wd", label: "星期", type: "text" },
          { key: "s1", label: "上上周花费", type: "currency" },
          { key: "s2", label: "上周花费", type: "currency" },
          { key: "o1", label: "上上周 ROAS", type: "number" },
          { key: "o2", label: "上周 ROAS", type: "number" },
        ],
        rows,
      },
    },
    steps,
  );
  assert.deepEqual(shownKeys((d2.card.data as { columns: TableColumn[] }).columns, NARROW), ["wd", "s1", "s2"]);
});

test("r14 P1-3：没有排名、没有两期对比的表照旧（priority → 数字列 → 列顺序）", () => {
  const d = resolve(
    {
      type: "table",
      title: "最近 7 天花费最高的 5 个",
      data: {
        columns: [
          { key: "name", label: "广告活动", type: "text" },
          { key: "spend", label: "花费", type: "currency" },
          { key: "roas", label: "ROAS", type: "number" },
        ],
        rows: [{ name: "A", spend: { $ref: "call_t#/rows/0/value" }, roas: 1 }],
      },
    },
    [step("call_t", { rows: [{ value: 10 }] }, metric("spend", "花费"))],
  );
  const cols = (d.card.data as { columns: TableColumn[] }).columns;
  assert.ok(cols.every((c) => !(c as { focus?: unknown }).focus));
  assert.deepEqual(shownKeys(cols, NARROW), ["name", "spend"]);
});

test("r14 P1-8：订单数没取全时不显示涨跌方向（没有红色下降箭头、没有 -6.7%），改为中性提示；取全的指标照常", () => {
  const conv = { total: { value: 5065, previous: 4798 }, rows: [] };
  const orders = { total: { value: 2256, previous: 2418 }, truncated: true, rows: [] };
  const d = resolve(
    {
      type: "kpi",
      title: "9 月转化表现",
      data: {
        items: [
          { label: "转化数", value: { $ref: "call_c#/total/value" }, compare: { value: { $ref: "call_c#/total/previous" }, label: "8 月" }, goodWhen: "up" },
          { label: "订单数", value: { $ref: "call_o#/total/value" }, compare: { value: { $ref: "call_o#/total/previous" }, label: "8 月" }, goodWhen: "up" },
        ],
      },
    },
    [
      step("call_c", conv, metric("conversions", "转化数（平台口径）", { complete: true })),
      step("call_o", orders, metric("orders", "订单数", { complete: false, summable: true, coverage: { rows: 2281, ratio: null, reason: "partial", partialDays: ["2026-09-01"] } }, { truncated: true })),
    ],
  );
  const items = (d.card.data as { items: { label: string; incomplete?: true }[] }).items;
  assert.equal(items[0].incomplete, undefined);
  assert.equal(items[1].incomplete, true, "引用了没取全的结果");
  const html = render(d);
  assert.match(html, /\+5\.6%/, "取全的照常给涨跌");
  assert.doesNotMatch(html, /-6\.7%|−6\.7%/, "没取全的不给涨跌百分比");
  assert.equal((html.match(/text-err-fg/g) ?? []).length, 0, "没有红色下降");
  assert.match(html, /data-kpi-partial/);
  assert.match(html, /没取全，不比涨跌/);
  assert.match(html, /2,256/, "数照样显示");
  assert.match(html, /对比8 月 2,418/);
  // 这一期取全了、对比的上一期没取全（compare: previous_period 的 previous.truncated）：同样不比涨跌
  const prevPartial = resolve(
    { type: "kpi", title: "x", data: { items: [{ label: "花费", value: { $ref: "call_p#/total/value" }, compare: { value: { $ref: "call_p#/previous/total/value" }, label: "前一个月" } }] } },
    [step("call_p", { total: { value: 100 }, previous: { period: { from: "2026-08-01", to: "2026-08-31" }, total: { value: 90 }, truncated: true }, truncated: false, rows: [] }, metric("spend", "花费", { complete: true }))],
  );
  assert.equal((prevPartial.card.data as { items: { incomplete?: true }[] }).items[0].incomplete, true);
});

test("r14 P1-1：卡片列名就是本体里的中文叫法时按界面语言换成生成的叫法；界面是中文、或列名不是整个叫法时不动", () => {
  const card = () =>
    ({
      type: "table",
      title: "แคมเปญที่ ROAS แย่ที่สุด",
      data: {
        columns: [
          { key: "name", label: "แคมเปญ", type: "text" },
          { key: "spend", label: "花费", type: "currency" },
          { key: "cv", label: "上周转化价值", type: "currency" },
          { key: "roas", label: "ROAS", type: "number" },
        ],
        rows: [],
      },
      sources: [],
      actions: [],
      warnings: [],
    }) as unknown as ResolvedCard;
  const dict = { lang: "en", pairs: [["花费", "ad spend"], ["转化价值", "conversion value"]] as [string, string][] };
  const en = localizeCardLabels(card(), "en", dict);
  const labels = (c: ResolvedCard) => (c.data as { columns: TableColumn[] }).columns.map((x) => x.label);
  assert.deepEqual(labels(en), ["แคมเปญ", "Ad spend", "上周转化价值", "ROAS"]);
  assert.deepEqual(labels(localizeCardLabels(card(), "zh", { lang: "zh", pairs: [] })), ["แคมเปญ", "花费", "上周转化价值", "ROAS"]);
  // 日文：本体叫法优先；KPI 项、图表系列同样
  const kpi = localizeCardLabels({ type: "kpi", title: "x", data: { items: [{ label: "花费", value: 1 }] }, sources: [], actions: [], warnings: [] } as unknown as ResolvedCard, "ja", { lang: "ja", pairs: [["花费", "広告費"]] });
  assert.equal((kpi.data as { items: { label: string }[] }).items[0].label, "広告費");
  const chart = localizeCardLabels({ type: "chart", title: "x", data: { kind: "line", x: { key: "d", label: "日期", type: "time" }, series: [{ key: "s", label: "花费" }], rows: [] }, sources: [], actions: [], warnings: [] } as unknown as ResolvedCard, "en", dict);
  assert.equal((chart.data as { series: { label: string }[] }).series[0].label, "Ad spend");
});
