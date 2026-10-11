// 业务地图的测试夹具（调研 docs/research/2026-10-11-ontology-map-viz.md §5.5）：
// - scratchDef：走查 9 那种从零搭建的本体——7 个类型、3 条关系、21 个指标，数据都由团队维护；
// - syntheticDef：确定的合成本体（同一组参数每次一样），给 45 / 100 个类型的大图用。
// 单元测试（tests/ontology-map-layout.test.ts）和截图自查（scripts/ontology-map-walkthrough.mjs）共用。
import type { LinkDef, MeasureDef, MetricDef, ObjectTypeDef, OntologyDef } from "../../../shared/ontology/types.ts";

const nativeType = (name: string, title: string): ObjectTypeDef => ({
  name,
  title,
  kind: "entity",
  origin: "native",
  storage: "stored",
  primaryKey: ["code"],
  titleProperty: "name",
  properties: [
    { name: "code", title: "编号", type: "identifier" },
    { name: "name", title: "名称", type: "text" },
    { name: "amount", title: "金额", type: "number" },
  ],
});

const PACK: Record<string, { integration: string; platform: "meta" | "google_ads" | "shopify" | "ga4" }> = {
  meta: { integration: "meta-ads", platform: "meta" },
  google: { integration: "google-ads", platform: "google_ads" },
  shopify: { integration: "shopify", platform: "shopify" },
  ga4: { integration: "ga4", platform: "ga4" },
};

const sourceType = (name: string, title: string, platforms: string[]): ObjectTypeDef => ({
  ...nativeType(name, title),
  origin: "source",
  storage: "live",
  primaryKey: ["code"],
  sources: platforms.map((p) => ({
    id: `${name}_${p}`,
    integration: PACK[p].integration,
    action: "list_rows",
    input: {},
    items: "/data",
    map: { code: "/id", name: "/name", amount: "/amount" },
    pack: { platform: PACK[p].platform, version: "1" },
  })),
});

const link = (name: string, from: string, to: string, title: string, inverseTitle: string, cardinality: LinkDef["cardinality"] = "many_to_one"): LinkDef => ({ name, from, to, title, inverseTitle, cardinality, basis: "manual" });

const metric = (name: string, title: string, measure: string): MetricDef => ({
  name,
  title,
  description: title,
  type: "simple",
  measure,
  dimensions: [],
  grains: ["day", "week", "month"],
  timezone: "Asia/Shanghai",
  perspective: "ours",
  format: "number",
});

/** 走查 9：从零搭建，7 个类型、3 条关系、21 个指标，单一来源（团队维护） */
export function scratchDef(): OntologyDef {
  const types: [string, string, string[]][] = [
    ["kol", "达人", ["达人数", "平均粉丝数", "报价合计"]],
    ["collab", "合作", ["合作费用合计", "单次互动成本", "千次曝光成本", "互动数合计", "曝光数合计"]],
    ["lead", "线索", ["线索数", "线索转化率"]],
    ["opportunity", "商机", ["商机数", "商机金额", "赢单率"]],
    ["store", "门店", ["门店数"]],
    ["store_event", "门店活动", ["活动场次", "活动到店人数", "活动成本"]],
    ["community", "社群", ["人均发言数", "下单转化率", "社群人数", "活跃率"]],
  ];
  const measures: MeasureDef[] = [];
  const metrics: MetricDef[] = [];
  types.forEach(([name, , ms]) =>
    ms.forEach((title, i) => {
      measures.push({ name: `${name}_m${i}`, on: name, agg: "count", title });
      metrics.push(metric(`${name}_k${i}`, title, `${name}_m${i}`));
    }),
  );
  return {
    types: types.map(([n, t]) => nativeType(n, t)),
    links: [link("collab_kol", "collab", "kol", "属于", "有"), link("opportunity_lead", "opportunity", "lead", "来自", "转成"), link("event_store", "store_event", "store", "属于", "办了")],
    constraints: [],
    guidance: [],
    measures,
    metrics,
    actions: [],
  };
}

/** 确定的伪随机数（mulberry32） */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOUNS = ["广告", "订单", "客户", "门店", "商品", "库存", "会员", "活动", "渠道", "供应商", "物流", "内容", "达人", "线索", "商机", "合同", "发票", "工单", "社群", "优惠券", "仓库", "退货", "评价", "店员", "排班", "预算", "素材", "关键词", "落地页", "问卷"];
const SUFFIX = ["", "明细", "记录", "日报", "账户", "批次", "计划", "分组"];
const METRIC_WORDS = ["数", "合计", "均值", "占比", "转化率", "成本", "增长", "留存"];

/**
 * 合成本体：components 是各连通块的类型数，orphans 是没有关系的类型数；links 是关系总数（不少于生成树需要的边数），
 * metrics 是指标总数，其中 cross 个用到两个类型（同一块里）。各块的数据来源轮流取广告平台 / 店铺 / 团队维护 / 分析工具。
 */
export function syntheticDef(o: { components: number[]; orphans: number; links: number; metrics: number; cross: number; seed?: number }): OntologyDef {
  const rand = rng(o.seed ?? 7);
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const titles = new Set<string>();
  const title = () => {
    for (;;) {
      const s = pick(NOUNS) + pick(SUFFIX);
      if (!titles.has(s)) {
        titles.add(s);
        return s;
      }
      if (titles.size >= NOUNS.length * SUFFIX.length) {
        const n = `${pick(NOUNS)}${titles.size}`;
        titles.add(n);
        return n;
      }
    }
  };
  const SOURCES: string[][] = [["meta", "google"], ["shopify"], [], ["ga4"], []];
  const types: ObjectTypeDef[] = [];
  const blocks: string[][] = [];
  let n = 0;
  const id = () => `t${String(++n).padStart(3, "0")}`;
  o.components.forEach((size, ci) => {
    const block: string[] = [];
    for (let i = 0; i < size; i++) {
      const name = id();
      const src = SOURCES[ci % SOURCES.length];
      types.push(src.length ? sourceType(name, title(), src) : nativeType(name, title()));
      block.push(name);
    }
    blocks.push(block);
  });
  for (let i = 0; i < o.orphans; i++) types.push(nativeType(id(), title()));
  const links: LinkDef[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, card: LinkDef["cardinality"]) => {
    const k = [from, to].sort().join(">");
    if (seen.has(k) || from === to) return false;
    seen.add(k);
    links.push(link(`l${links.length + 1}`, from, to, card === "many_to_many" ? "关联" : "属于", card === "many_to_many" ? "关联" : "有", card));
    return true;
  };
  // 生成树：每块里第 i 个类型（i ≥ 1）属于前面某一个（「多」在后、「一」在前）
  for (const b of blocks) for (let i = 1; i < b.length; i++) add(b[i], b[Math.floor(rand() * i)], "many_to_one");
  // 其余的关系：同一块里随机两两，偶尔多对多
  const big = blocks.filter((b) => b.length >= 3);
  for (let guard = 0; links.length < o.links && guard < o.links * 50; guard++) {
    const b = pick(big);
    const i = Math.floor(rand() * b.length);
    const j = Math.floor(rand() * b.length);
    if (i === j) continue;
    add(b[Math.max(i, j)], b[Math.min(i, j)], rand() < 0.1 ? "many_to_many" : "many_to_one");
  }
  const measures: MeasureDef[] = types.map((t) => ({ name: `${t.name}_count`, on: t.name, agg: "count", title: `${t.title}数` }));
  const metrics: MetricDef[] = [];
  const crossPairs = blocks.filter((b) => b.length >= 2);
  for (let i = 0; i < o.metrics; i++) {
    if (i < o.cross) {
      const b = crossPairs[i % crossPairs.length];
      const a = b[i % b.length];
      const c = b[(i + 1) % b.length];
      const ta = types.find((x) => x.name === a)!;
      const tc = types.find((x) => x.name === c)!;
      metrics.push({ ...metric(`k${i + 1}`, `${ta.title}对${tc.title}比`, `${a}_count`), type: "ratio", measure: undefined, numerator: `${a}_count`, denominator: `${c}_count`, format: "ratio" });
    } else {
      const t = types[i % types.length];
      metrics.push(metric(`k${i + 1}`, `${t.title}${METRIC_WORDS[Math.floor(i / types.length) % METRIC_WORDS.length]}${i >= types.length * METRIC_WORDS.length ? i : ""}`, `${t.name}_count`));
    }
  }
  return { types, links, constraints: [], guidance: [], measures, metrics, actions: [] };
}

/** 45 个类型的中型夹具 */
export const mediumDef = () => syntheticDef({ components: [14, 10, 8, 5, 3], orphans: 5, links: 55, metrics: 120, cross: 5, seed: 45 });
/** 100 个类型、150 条关系、300 个指标的大型夹具 */
export const largeDef = () => syntheticDef({ components: [24, 18, 14, 12, 9, 7, 5, 3], orphans: 8, links: 150, metrics: 300, cross: 20, seed: 100 });
