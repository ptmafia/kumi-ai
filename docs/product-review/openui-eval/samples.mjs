// OpenUI 调研的样本卡片（可丢弃原型，不接产品路径）。
// 形状照稳定性用例里模型实际写的 show_card：Q1/ML-today（单个数）、S-meta-week（带对比的指标卡）、Q4（分组 + 合计行）、
// Q3（Top 3 + $calc ROAS）、T-weekpair / ML-card（两周逐日 + 合计行）、走势图（逐行 $ref / 整行 $ref）、diff。
// 编号写成 deepseek 经 OpenRouter 时的样子（call_01 + 22 位十六进制，见 tests/human-errors.test.ts）。
// steps：给 resolveCard 用的假工具结果（compute_metric 的结果形状：period / grain / rows[{ group, value }] / total / previous）。

// 十六进制部分用哈希生成（重复字符会被分词器压成很少几个 token，低估 JSON 的长度）
import { createHash } from "node:crypto";
const id = (n) => `call_01${createHash("sha256").update(String(n)).digest("hex").slice(0, 22)}`;
export const IDS = { today: id("a"), week: id("b"), prev: id("c"), group: id("d"), roas: id("e"), spend: id("f"), daily: id("7"), budget: id("9") };

const days = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
const W1 = days("2026-10-05", 7); // 上周
const W0 = days("2026-09-28", 7); // 上上周
const D14 = days("2026-10-01", 14);
const daily = (ds, base) => ({ period: { from: ds[0], to: ds.at(-1) }, grain: "day", metric: { name: "spend", format: "currency" }, rows: ds.map((d, i) => ({ group: { date: d }, value: base + i * 137.5, currency: "CNY" })), total: { value: ds.reduce((s, _, i) => s + base + i * 137.5, 0) } });
const CAMPAIGNS = ["春季上新 A", "品牌词 B", "再营销 C", "新品种草 D", "直播引流 E", "秋季清仓 F", "相似人群 H"];

export const STEPS = {
  [IDS.today]: { period: { from: "2026-10-18", to: "2026-10-18" }, metric: { name: "spend", format: "currency" }, rows: [], total: { value: 16000 }, currency: "CNY" },
  [IDS.week]: { period: { from: W1[0], to: W1[6] }, metric: { name: "spend" }, rows: [{ group: { platform: "meta" }, value: 41230.5 }, { group: { platform: "google_ads" }, value: 20115 }, { group: { platform: "tiktok" }, value: 8800 }], total: { value: 70145.5 }, previous: { period: { from: W0[0], to: W0[6] }, total: 66320 } },
  [IDS.prev]: { period: { from: W1[0], to: W1[6] }, metric: { name: "roas_platform" }, rows: [], total: { value: 1.78, numerator: 124858.99, denominator: 70145.5 }, previous: { period: { from: W0[0], to: W0[6] }, total: 1.92 } },
  [IDS.group]: { period: { from: "2025-11-01", to: "2025-11-11" }, metric: { name: "spend" }, rows: [{ group: { platform: "meta" }, value: 194400 }, { group: { platform: "google_ads" }, value: 97200 }], total: { value: 291600 } },
  [IDS.roas]: { period: { from: W1[0], to: W1[6] }, metric: { name: "purchase_value" }, rows: CAMPAIGNS.map((c, i) => ({ group: { campaign: c }, value: [52000, 41000, 30500, 15096, 22000, 7862.5, 15410.5][i] })) },
  [IDS.spend]: { period: { from: W1[0], to: W1[6] }, metric: { name: "spend" }, rows: CAMPAIGNS.map((c, i) => ({ group: { campaign: c }, value: [20000, 15500, 12000, 25160, 9800, 15725, 22015][i] })) },
  [IDS.daily]: daily(D14, 8200),
  w1: daily(W1, 9000),
  w0: daily(W0, 8600),
  [IDS.budget]: { campaigns: [{ name: "新品种草 D", daily_budget: 3000, proposed: 1500 }, { name: "秋季清仓 F", daily_budget: 2500, proposed: 0 }, { name: "春季上新 A", daily_budget: 2000, proposed: 2600 }] },
};
// 两周逐日用的两个步骤编号
export const W1ID = id("5");
export const W0ID = id("6");
STEPS[W1ID] = STEPS.w1;
STEPS[W0ID] = STEPS.w0;
delete STEPS.w1;
delete STEPS.w0;

const ref = (step, p) => ({ $ref: `${step}#/${p}` });
const WEEKDAY = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export const CARDS = {
  "kpi-today": {
    type: "kpi",
    title: "今天花费",
    subtitle: "截至 15:00 · 全部平台",
    data: { items: [{ label: "花费", value: ref(IDS.today, "total/value"), unit: "currency:CNY" }] },
    sources: [{ stepId: IDS.today }],
  },
  "kpi-compare": {
    type: "kpi",
    title: "上周投放",
    subtitle: "10/5–10/11 · 对比前一周",
    data: {
      items: [
        { label: "花费", value: ref(IDS.week, "total/value"), unit: "currency:CNY", compare: { value: ref(IDS.week, "previous/total"), label: "上上周" }, goodWhen: "down" },
        { label: "ROAS（平台口径）", value: ref(IDS.prev, "total/value"), compare: { value: ref(IDS.prev, "previous/total"), label: "上上周" }, goodWhen: "up" },
        { label: "转化价值", value: ref(IDS.prev, "total/numerator"), unit: "currency:CNY" },
      ],
    },
    sources: [{ stepId: IDS.week }, { stepId: IDS.prev }],
    note: "花费涨了 5.8%，ROAS 从 1.92 降到 1.78，主要是 Meta 的新品种草活动拉低了整体。",
  },
  "table-group": {
    type: "table",
    title: "双 11 各平台花费",
    subtitle: "2025-11-01 至 11-11",
    data: {
      columns: [
        { key: "platform", label: "平台", type: "text" },
        { key: "spend", label: "花费", type: "currency", unit: "currency:CNY" },
      ],
      rows: [
        { platform: "Meta", spend: ref(IDS.group, "rows/0/value") },
        { platform: "Google Ads", spend: ref(IDS.group, "rows/1/value") },
        { platform: "合计", spend: ref(IDS.group, "total/value"), _role: "total" },
      ],
    },
    sources: [{ stepId: IDS.group }],
  },
  "table-rank": {
    type: "table",
    title: "上周 ROAS 最差的 3 个广告活动",
    subtitle: "10/5–10/11 · ROAS（平台口径）",
    limit: 3,
    limitQuote: "ROAS 最差的 3 个广告活动",
    data: {
      columns: [
        { key: "campaign", label: "广告活动", type: "text" },
        { key: "roas", label: "ROAS", type: "number", priority: 1 },
        { key: "spend", label: "花费", type: "currency", unit: "currency:CNY" },
        { key: "value", label: "转化价值", type: "currency", unit: "currency:CNY" },
      ],
      rows: [5, 3, 6].map((i) => ({
        campaign: CAMPAIGNS[i],
        roas: { $calc: { op: "ratio", args: [ref(IDS.roas, `rows/${i}/value`), ref(IDS.spend, `rows/${i}/value`)] } },
        spend: ref(IDS.spend, `rows/${i}/value`),
        value: ref(IDS.roas, `rows/${i}/value`),
      })),
    },
    sources: [{ stepId: IDS.roas }, { stepId: IDS.spend }],
    note: "「新品种草 D」主推的亚麻衬衫在 Shopify 显示缺货，活动还在花钱。",
  },
  "table-weekpair": {
    type: "table",
    title: "上周与上上周每天花费",
    subtitle: "10/5–10/11 对比 9/28–10/4",
    compare: { from: W0[0], to: W0[6] },
    data: {
      columns: [
        { key: "day", label: "星期", type: "text" },
        { key: "last", label: "上周", type: "currency", unit: "currency:CNY", period: { from: W1[0], to: W1[6] } },
        { key: "prev", label: "上上周", type: "currency", unit: "currency:CNY", period: { from: W0[0], to: W0[6] } },
        { key: "chg", label: "变化", type: "percent" },
      ],
      rows: [
        ...WEEKDAY.map((d, i) => ({
          day: d,
          _date: W1[i],
          last: ref(W1ID, `rows/${i}/value`),
          prev: ref(W0ID, `rows/${i}/value`),
          chg: { $calc: { op: "pct_change", args: [ref(W1ID, `rows/${i}/value`), ref(W0ID, `rows/${i}/value`)] } },
        })),
        { day: "合计", _role: "total", last: ref(W1ID, "total/value"), prev: ref(W0ID, "total/value"), chg: { $calc: { op: "pct_change", args: [ref(W1ID, "total/value"), ref(W0ID, "total/value")] } } },
      ],
    },
    sources: [{ stepId: W1ID }, { stepId: W0ID }],
  },
  "chart-rows": {
    type: "chart",
    title: "最近 14 天每天花费",
    subtitle: "10/1–10/14",
    data: {
      kind: "line",
      x: { key: "date", label: "日期", type: "time" },
      series: [{ key: "spend", label: "花费", unit: "currency:CNY" }],
      rows: D14.map((d, i) => ({ date: d, spend: ref(IDS.daily, `rows/${i}/value`) })),
    },
    sources: [{ stepId: IDS.daily }],
  },
  "chart-map": {
    type: "chart",
    title: "最近 14 天每天花费",
    subtitle: "10/1–10/14",
    data: {
      kind: "line",
      x: { key: "date", label: "日期", type: "time" },
      series: [{ key: "spend", label: "花费", unit: "currency:CNY" }],
      rows: { $ref: `${IDS.daily}#/rows`, map: { date: "/group/date", spend: "/value" } },
    },
    sources: [{ stepId: IDS.daily }],
  },
  diff: {
    type: "diff",
    title: "预算调整",
    subtitle: "按 ROAS 重新分配日预算",
    data: {
      rows: [
        { label: "新品种草 D", before: ref(IDS.budget, "campaigns/0/daily_budget"), after: ref(IDS.budget, "campaigns/0/proposed"), unit: "currency:CNY" },
        { label: "秋季清仓 F", before: ref(IDS.budget, "campaigns/1/daily_budget"), after: ref(IDS.budget, "campaigns/1/proposed"), unit: "currency:CNY" },
        { label: "春季上新 A", before: ref(IDS.budget, "campaigns/2/daily_budget"), after: ref(IDS.budget, "campaigns/2/proposed"), unit: "currency:CNY" },
      ],
    },
    sources: [{ stepId: IDS.budget }],
  },
};
