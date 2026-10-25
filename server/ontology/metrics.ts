// 指标计算（设计 §1.5、§1.8；计划 M1-6）：服务端按定义算，模型不自己加减乘除。
// - 单来源：指标的全部度量在同一个对象类型上，每条记录自带分子和分母；同一类型的多个来源（Meta、Google Ads）把记录并起来算，
//   不跨来源连接。结果标「实时 · 含 Meta、Google Ads」/「只含 Meta」。derived 引用的指标落在不同类型上 = 跨来源，暂不可算。
// - 来源类型 → live（fetchLive）；团队维护类型 → stored（扫描已存对象，最多 50,000 条）。两种模式同一套聚合。
// - 维度：度量类型的属性；date（按指标时区与 grain 分桶）；类型名 / 关系名（可带 .属性），最多两跳：外键出方向直接从键算 _oid，
//   手动关联查 onto_links（例如 每日花费 →外键→ 广告活动 ←人工← 营销活动）。一条记录对上多个分组时计入每个分组（合计不重复算）。
// - 维度筛选（{ marketing_initiative: "<_oid>" }）在内存里按路径过滤；live 时尽量换成对度量类型的主键下推（先查关系、取活动的键）。
// - 口径：比率分母为 0 → null；不跨币种合计（多个币种按币种分行并警告）；compare: previous_period / counterpart。
// - 暂不可算（发布时算好的 availability，或 derived 跨类型）→ 400 metric_unavailable，文案「{指标} 暂不可算：{原因}」。
import { ApiError, type Context } from "../store";
import { pickName } from "./rt-names.ts";
import { LOCALES, msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { dateInZone, ExprError, evalBool, evalExpr, exprRefs, lintExpr, parseExpr, type Expr, type ExprIssue } from "../../shared/ontology/expr.ts";
import { identifiersIn } from "../../shared/ontology/version.ts";
import { addDays, bucketOf, isYmd, localDate, inRange, previousPeriod, rangeDays, resolvePeriod, type DateRange, type Period } from "../../shared/ontology/time.ts";
import { FLAT } from "../../shared/cards/compare-facts.ts";
import { whereConditions } from "../../shared/ontology/where.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { liveSourceLabel, metricSourceLabel, type MetricProvenance } from "../../shared/ontology/labels.ts";
import type { TrustObject, TrustRecord } from "../../shared/ontology/trust.ts";
import { SYSTEM_PROPS, type Grain, type MetricDef, type PropertyDef } from "../../shared/ontology/types.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { assertPiiQuery, storedQuery } from "./objects.ts";
import { costLimitedSource, fetchLive, keysOfOids, liveEngineMaxRows, liveSlowTimeoutMs, partialWarning, ratioPartialWarning, LIVE_PARTIAL_WARNINGS, LIVE_SLOW_WARNING, type LiveCoverage, type LiveSourceError } from "./live.ts";
import { followIds, foreignKeyValues, objectsByIds, peerRecords, LIVE_LOOKUP_MAX, LIVE_STEP_MAX } from "./traverse.ts";
import { linkedIds } from "./links.ts";
import { keyOf, objectId } from "../../shared/ontology/ids.ts";
import { ATTRIBUTION_REASON, CROSS_TYPE_REASON, MISSING_MEASURE_REASON, STORAGE_REASON, UNMAPPED_REASON } from "./publish.ts";
import { measureOf, type OntologyRuntime, type RuntimeLink, type RuntimeMeasure, type RuntimeMetric, type RuntimeType } from "./runtime.ts";
import { LONG_PERIOD_DAYS, type SyncStatus } from "../../shared/ontology/sync.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { sourcePlatform } from "../../shared/ontology/standard-actions.ts";

/** stored 一次最多扫这么多条 */
export const STORED_SCAN_MAX = 50_000;
/** 分组最多这么多行 */
export const METRIC_GROUPS_MAX = 500;

export type MetricInput = {
  metric: string;
  /** filters.segment：只算这个分群里的对象（P1 N1；分群的类型要在指标的维度里，或者就是度量所在的类型） */
  /** 维度值（{ marketing_initiative: "<_oid>" | ["…"] | { in: […] } }）或对度量类型属性的条件（where 写法） */
  filters?: Record<string, unknown>;
  groupBy?: string[];
  grain?: Grain;
  period: Period;
  compare?: "previous_period" | "counterpart";
  signal?: AbortSignal;
  /** sourceLabel 用的语言 */
  locale?: Locale;
  /** 分组最多几行（默认 METRIC_GROUPS_MAX；分群按对象取值时放宽，自己再挑花费最高的 500 个） */
  groupsMax?: number;
  /** 记下这次替用户换了什么（筛选写的是主推记录 → 换成它关联的对象）；只给界面，不进结果 */
  trace?: MetricTrace;
};
export type MetricTrace = { featured?: { record: TrustRecord; picked: TrustObject[] }; /** 实际用的筛选（换过主推记录之后） */ filters?: Record<string, unknown> };

/** unlinked：沿关系对不上的那一组（target 是关系那头的类型标题，「（未关联到会员）」） */
export type GroupValue = string | null | { id?: string; title: string; unlinked?: true; target?: string };
export type MetricRow = {
  group: Record<string, GroupValue>;
  value: number | null;
  numerator?: number | null;
  denominator?: number | null;
  currency?: string;
  previous?: number | null;
  /** 相对上一期的变化（(本期 − 上期) ÷ 上期；上期为 0 或没有时 null） */
  change?: number | null;
  /** 按天对比时上一期对位的那天（第 i 天对第 i 天） */
  previousDate?: string;
  /** 本期 − 上期（两边都有数时） */
  diff?: number;
  /** 涨跌：相对上一期差 5% 以内算 flat（和卡片的逐行事实同一个界） */
  direction?: Direction;
  /** 排名问题（order）里的名次（1 起；值为 null 的行没有名次） */
  rank?: number;
  /** 截断时这一行的日期只取到一部分（partial）或没取到（missing）：不给数（value 为 null），不能当完整数据 */
  incomplete?: "partial" | "missing";
  /** 和上一期比时，上一期对位的那天只取到一部分 / 没取到：previous 为 null，不给涨跌（真实复测 r15 tw1） */
  previousIncomplete?: "partial" | "missing";
};
/** 排名截断处的并列：第 firstRank 名起值都是 value，一共 total 个，前 N 里列了 shown 个 */
export type RankTies = { value: number; total: number; shown: number; firstRank: number };
export type MetricTotal = { value: number | null; numerator?: number | null; denominator?: number | null; currency?: string };

/**
 * 排名（「上周 ROAS 最差的 3 个活动」）：按值排好（asc 从低到高 = 最差在前），有值的行给名次 rank（1 起）；
 * 值为 null 的行（例如没有花费、分母为 0）不参与排名、排在最后、不进前 N。limit 给了就只留前 N 个有值的行，并给这 N 行的合计 topTotal：
 * 比率指标 = 分子、分母各自相加后再除（乘 multiplier）；可加的指标（求和 / 计数）= 值相加；别的（平均、去重计数）不给。
 * 多个币种时不跨币种合计（topTotal 不给）。
 */
export function rankRows(
  rows: MetricRow[],
  o: { order: "asc" | "desc"; limit?: number; multiplier?: number; additive?: boolean },
): { rows: MetricRow[]; unranked: number; of: number; topTotal?: MetricTotal; ties?: RankTies } {
  const valued = rows.filter((r) => r.value !== null && r.value !== undefined);
  const empty = rows.filter((r) => r.value === null || r.value === undefined);
  const sign = o.order === "asc" ? 1 : -1;
  // 同值时量大的在前（比率按分母：「ROAS 都是 0」时花钱最多的先列；复测 P1-5 第 2 名花费 105、第 3 名 112）
  const weight = (r: MetricRow) => (typeof r.denominator === "number" ? r.denominator : 0);
  valued.sort((a, b) => sign * (a.value! - b.value!) || weight(b) - weight(a));
  const ranked = valued.map((r, i) => ({ ...r, rank: i + 1 }));
  if (!o.limit) return { rows: [...ranked, ...empty.map((r) => ({ ...r }))], unranked: empty.length, of: rows.length };
  const top = ranked.slice(0, o.limit);
  const out = { rows: top, unranked: empty.length, of: rows.length } as { rows: MetricRow[]; unranked: number; of: number; topTotal?: MetricTotal; ties?: RankTies };
  // 第 N 名和后面的同值（并列）：说清一共几个并列、这里列了几个（复测 P1-5：3 个 ROAS 都是 0，没说有多少个并列 0）
  const lastValue = top.at(-1)?.value;
  if (top.length && lastValue !== null && lastValue !== undefined) {
    const total = ranked.filter((r) => r.value === lastValue).length;
    const shown = top.filter((r) => r.value === lastValue).length;
    if (total > shown) out.ties = { value: lastValue, total, shown, firstRank: top.find((r) => r.value === lastValue)!.rank! };
  }
  if (!top.length || new Set(top.map((r) => r.currency ?? "")).size > 1) return out;
  const sum = (xs: (number | null | undefined)[]) => (xs.every((x) => typeof x === "number") ? tidy((xs as number[]).reduce((a, x) => a + x, 0)) : null);
  if (top.every((r) => r.denominator !== undefined)) {
    const numerator = sum(top.map((r) => r.numerator));
    const denominator = sum(top.map((r) => r.denominator));
    const r = ratio(numerator, denominator);
    out.topTotal = { numerator, denominator, value: r !== null && o.multiplier ? tidy(r * o.multiplier) : r };
  } else if (o.additive) out.topTotal = { value: sum(top.map((r) => r.value)) };
  if (out.topTotal && top[0].currency) out.topTotal.currency = top[0].currency;
  return out;
}

/**
 * 排名 / 筛选时比率指标只比较有意义的样本（UX 北极星 ⑤「懂你」，feat/ux-sensible-defaults）：「上周 ROAS 最差的 3 个」给出的是 39 个零转化活动里花费
 * 最多的 3 个（r8 q5）。分子为 0（花了钱、没有转化）的单独成组不参与比较；分母太小的（不到这次各分组分母中位数的 20%）也不比——一两块钱的活动
 * ROAS 不说明问题。门槛按这次的数据分布确定性地算，写进结果和「我替你做了这些选择」。剩下的不够 need 个、或没有可排除的：不改（返回 null）。
 */
export type SampleRule = { threshold: number; zeroNumerator: number; belowThreshold: number; kept: number; of: number; /** 分母为 0 / 没有的分组（没有花费的活动）：本来就排不了名，和上面两种一起写进同一句说明（乔布斯评审 P1-6） */ noDenominator: number };

/**
 * 门槛取成人看得懂的整数（乔布斯评审 P1-6：「≥ 8.52」看起来像随机数）：≥ 10 留两位有效数字（40.3 → 40、1,234 → 1,200），
 * 1–10 取整（8.52 → 9），不到 1 留两位有效数字（0.523 → 0.52）
 */
export function niceThreshold(raw: number): number {
  if (!(raw > 0)) return 0;
  if (raw >= 10) {
    const p = 10 ** (Math.floor(Math.log10(raw)) - 1);
    return Math.round(raw / p) * p;
  }
  if (raw >= 1) return Math.round(raw);
  return Number(raw.toPrecision(2));
}
export function meaningfulSample(rows: MetricRow[], need: number): { rows: MetricRow[]; rule: SampleRule } | null {
  const valued = rows.filter((r) => typeof r.numerator === "number" && typeof r.denominator === "number" && r.denominator > 0 && r.value !== null && r.value !== undefined);
  if (valued.length < 2) return null;
  const dens = valued.map((r) => r.denominator as number).sort((a, b) => a - b);
  const mid = dens.length % 2 ? dens[(dens.length - 1) / 2] : (dens[dens.length / 2 - 1] + dens[dens.length / 2]) / 2;
  const threshold = niceThreshold(mid * 0.2);
  const zero = valued.filter((r) => r.numerator === 0);
  const low = valued.filter((r) => r.numerator !== 0 && (r.denominator as number) < threshold);
  if (!zero.length && !low.length) return null;
  const out = new Set([...zero, ...low]);
  const kept = valued.filter((r) => !out.has(r));
  if (kept.length < Math.max(1, need)) return null;
  const empty = rows.filter((r) => !valued.includes(r));
  const noDenominator = empty.filter((r) => !(typeof r.denominator === "number" && r.denominator > 0) && !r.incomplete).length;
  return { rows: [...kept, ...empty], rule: { threshold, zeroNumerator: zero.length, belowThreshold: low.length, kept: kept.length, of: valued.length, noDenominator } };
}

export type Note = { message: string; params?: Params };

export type MetricResult = {
  metric: { name: string; version: number; title: string; summary: string; perspective: "ours" | "platform"; scope: string; scenarioTitle?: string; variantLabel?: string; format: MetricDef["format"]; type: MetricDef["type"] };
  /** 分组维度的标题（回答里写标题，不写 influencer.platform 这类英文名） */
  groupByTitles?: Record<string, string>;
  ontology: { id: string; v: number };
  definitionHash: string;
  mode: "live" | "stored";
  asOf?: number;
  fetchedAt?: number;
  period: DateRange;
  timezone: string;
  grain?: Grain;
  groupBy: string[];
  /** 取到了数据的来源（显示名）；stored 是 [] */
  sources: string[];
  /** 「实时 · 含 Meta、Google Ads」/「团队维护」（按 locale） */
  sourceLabel: string;
  /** 卡片「来源：」用（M1-8）：metricSourceLabel(provenance) = 「ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta、Google Ads」 */
  provenance: MetricProvenance;
  truncated: boolean;
  coverage?: LiveCoverage;
  rows: MetricRow[];
  total: MetricTotal;
  /**
   * 按日期分组、有的日子只取到一部分 / 没取到时：只算取全的那几天的合计（days 是取全的天数）。total 含只取到一部分的日子
   * （真实复测 r8 q3b：「6 天合计 ROAS 2.73」用的是整段的 total，只算取全的 6 天应该是 2.64）
   */
  completeTotal?: MetricTotal & { days: number };
  /** 多个币种时：每个币种的合计（total.value 为 null） */
  totals?: MetricTotal[];
  currency?: string;
  currencyWarning?: Note;
  warnings: Note[];
  /** 有来源失败（其余来源照常算了） */
  sourceErrors?: (LiveSourceError & { source: string })[];
  /** 实时数据来自短期缓存（同样的查询 2 分钟内、含今天的 1 分钟内直接复用）：数据取于多少秒前。现取的没有这个字段 */
  dataAgeSeconds?: number;
  /** incomplete：这一期或上一期没取全，整期不比（不给 change / diff / direction）；coverage：上一期没取全时的覆盖情况 */
  previous?: { period: DateRange; total: MetricTotal; totals?: MetricTotal[]; truncated: boolean; coverage?: LiveCoverage; incomplete?: true; change?: number | null; diff?: number; direction?: Direction };
  counterpart?: { name: string; title: string; perspective: "ours" | "platform"; version: number; total?: MetricTotal; totals?: MetricTotal[]; rows?: MetricRow[]; unavailable?: Note };
  /**
   * 读的是同步数据、而且这段时间还没全同步下来（回填中，或同步窗口晚于期间起点）：只含 coveredFrom 以后的数据；
   * types 是没覆盖全的类型（显示名），etaSeconds 是回填预计还要多久（S 按需同步）
   */
  /** 按订单归因的比率：没对上广告活动的订单笔数（与金额）、同名对上多个的笔数（卡片下面写明） */
  attribution?: { unmatched: number; ambiguous: number; unmatchedAmount?: number; /** 没对上的金额占全部订单金额的比例 */ share?: number; currency?: string; /** 订单、广告活动这两个类型的显示名 */ type: string; target: string };
  sync?: { status: SyncStatus; coveredFrom: string; through: string | null; etaSeconds: number | null; types: string[]; /** 终点也收了（同步只到 through） */ endClipped?: true; /** 问的是按月 / 周，已同步的不到两个整段：先按细一级给（grain 是实际用的） */ grainFrom?: "month" | "week" };
};

// ---------------------------------------------------------------- 找指标与可算性

const lower = (s: string) => s.trim().toLowerCase();

/** 按名字（全名、场景短名）、标题或同义词找指标 */
export function findMetric(rt: OntologyRuntime, name: string): RuntimeMetric {
  // 全名、短名、标题、同义词都认；有歧义时报错并列出全名（走查 11 X2：和写入同一套规则）
  const key = pickName(rt.metrics, name, (m) => [m.def.title, ...(m.def.synonyms ?? [])]);
  const hit = key ? rt.metrics.get(key) : undefined;
  if (!hit) throw new ApiError(400, msg("没有指标「{name}」"), { params: { name: String(name).slice(0, 80) }, code: "unknown_metric", details: { available: [...rt.metrics.keys()] } });
  return hit;
}

const UNAVAILABLE: Record<string, string> = {
  [STORAGE_REASON]: msg("「{metric}」暂不可算：要先把数据同步到 Kumi 才能算"),
  [CROSS_TYPE_REASON]: msg("「{metric}」暂不可算：分子和分母在不同的业务对象上，而且两者之间没有直接的关系，对不齐"),
  [MISSING_MEASURE_REASON]: msg("「{metric}」暂不可算：引用的度量不存在"),
  [UNMAPPED_REASON]: msg("「{metric}」暂不可算：有来源没有映射需要的属性"),
  [ATTRIBUTION_REASON]: msg("「{metric}」暂不可算：找不到把订单归到广告活动的办法（订单上要有活动参数，花费要能对到广告活动）"),
};

function unavailable(rt: OntologyRuntime, m: RuntimeMetric, reason: string, extra?: { message?: string; details?: Record<string, unknown> }): never {
  const cp = m.def.counterpart ? rt.metrics.get(m.def.counterpart) ?? (m.scope !== "core" ? rt.metrics.get(scopedName("scenario", m.scope, m.def.counterpart)) : undefined) : undefined;
  throw new ApiError(400, extra?.message ?? UNAVAILABLE[reason] ?? msg("「{metric}」暂不可算：{reason}"), {
    params: { metric: m.def.title || m.name, reason },
    code: "metric_unavailable",
    details: { metric: m.name, reason, ...(cp ? { counterpart: { name: cp.name, title: cp.def.title, available: cp.def.availability?.live !== false } } : {}), ...(extra?.details ?? {}) },
  });
}

/** derived 引用的指标（在它自己的单元里解析） */
export function depsOf(rt: OntologyRuntime, m: RuntimeMetric): RuntimeMetric[] {
  const out: RuntimeMetric[] = [];
  for (const id of identifiersIn(m.def.expr ?? "")) {
    const dep = rt.metrics.get(id) ?? (m.scope !== "core" ? rt.metrics.get(scopedName("scenario", m.scope, id)) : undefined) ?? (rt.core ? findCoreMetric(rt, id) : undefined);
    if (dep && !out.includes(dep)) out.push(dep);
  }
  return out;
}

/** 公共本体里有、但不在绑定范围里的指标（derived 引用到时也能算） */
function findCoreMetric(rt: OntologyRuntime, name: string): RuntimeMetric | undefined {
  const def = (rt.core?.def.metrics ?? []).find((x) => "name" in x && x.name === name) as MetricDef | undefined;
  return def && rt.core ? { def, name, ontologyId: rt.core.id, v: rt.core.v, definitionHash: rt.core.definitionHash, scope: "core" } : undefined;
}

/** 指标最终落在哪些度量上（derived 展开） */
export function baseMeasures(rt: OntologyRuntime, m: RuntimeMetric, depth = 0): (RuntimeMeasure | null)[] {
  if (depth > 4) return [null];
  if (m.def.type === "derived") return depsOf(rt, m).flatMap((d) => baseMeasures(rt, d, depth + 1));
  return [m.def.measure, m.def.numerator, m.def.denominator].filter((x): x is string => !!x).map((n) => measureOf(rt, m, n));
}

/** 指标取数的来源里有按查询成本限流、只能一路一路取的（Shopify）：这类指标的几次取数不同时发（两段对比、同一轮提前取数） */
export function metricCostLimited(rt: OntologyRuntime, m: RuntimeMetric): boolean {
  return baseMeasures(rt, m).some((x) => {
    const t = x ? rt.types.get(x.onType) : undefined;
    return !x || (t?.origin === "source" && costLimitedSource(t));
  });
}

/**
 * 跨平台的口径每一边用了哪些量、来自哪里（P 流：花费、点击来自 Meta；活动访问次数来自 Ptengine）：
 * 按指标最终落到的度量所在类型分组，类型的来源平台不同的才分开写；只有一边（或分不出平台）时返回 null
 */
export function metricParts(rt: OntologyRuntime, m: RuntimeMetric): { what: string[]; platforms: string[] }[] | null {
  const groups = new Map<string, { what: string[]; platforms: string[] }>();
  for (const x of baseMeasures(rt, m)) {
    if (!x) return null;
    const t = rt.types.get(x.onType);
    const platforms = [...new Set((t?.sources ?? []).map((s) => sourcePlatform(s)).filter((p) => p !== "unknown").map((p) => platformLabel(p, p)))];
    if (!platforms.length) return null;
    const key = platforms.join("|");
    const g = groups.get(key) ?? { what: [], platforms };
    const title = x.title || x.name;
    if (!g.what.includes(title)) g.what.push(title);
    groups.set(key, g);
  }
  return groups.size > 1 ? [...groups.values()] : null;
}

/** 排名合计（topTotal）怎么算：比率指标的乘数；简单指标的度量能不能直接相加（求和 / 计数可以，平均、去重计数、最大最小不行） */
export function rankOptions(rt: OntologyRuntime, name: string): { multiplier?: number; additive: boolean } {
  const m = rt.metrics.get(name);
  if (!m) return { additive: false };
  if (m.def.type !== "simple") return { ...(m.def.multiplier ? { multiplier: m.def.multiplier } : {}), additive: false };
  const x = baseMeasures(rt, m)[0];
  return { additive: !!x && (x.agg === "sum" || x.agg === "count") };
}

/** synced：要同步的来源类型都已同步（syncPlan 判过）——带归因、跨类型、标成 stored 的不再按发布时的「暂不可算」拦 */
function assertAvailable(rt: OntologyRuntime, m: RuntimeMetric, synced = false): void {
  if (m.def.attribution && !synced) unavailable(rt, m, STORAGE_REASON);
  if (m.def.availability && !m.def.availability.live && !(synced && (m.def.availability.reason === STORAGE_REASON || m.def.availability.reason === CROSS_TYPE_REASON))) unavailable(rt, m, m.def.availability.reason ?? STORAGE_REASON);
  const ms = baseMeasures(rt, m);
  if (!ms.length || ms.some((x) => !x)) unavailable(rt, m, MISSING_MEASURE_REASON);
  if (new Set(ms.map((x) => x!.onType)).size > 1 && !crossRatio(rt, m) && !synced) unavailable(rt, m, CROSS_TYPE_REASON);
  for (const x of ms) if (!rt.types.has(x!.onType)) unavailable(rt, m, MISSING_MEASURE_REASON);
}

/**
 * 分子、分母在不同类型上的比率（走查 11 严重 1：订单金额 ÷ 该等级在会员表里的全部人数）：两个类型之间有一条直接的关系才算得出，
 * 按两边都有的维度对齐（「会员 · 等级」在流水上是沿关系取的，在会员上就是自己的属性）。返回 [分子度量, 分母度量]；不是这种指标返回 null。
 */
export function crossRatio(rt: OntologyRuntime, m: RuntimeMetric): [RuntimeMeasure, RuntimeMeasure] | null {
  if (m.def.type !== "ratio" || !m.def.numerator || !m.def.denominator) return null;
  const num = measureOf(rt, m, m.def.numerator);
  const den = measureOf(rt, m, m.def.denominator);
  if (!num || !den || num.onType === den.onType) return null;
  const linked = [...rt.links.values()].some((l) => (l.fromType === num.onType && l.toType === den.onType) || (l.fromType === den.onType && l.toType === num.onType));
  return linked ? [num, den] : null;
}

// ---------------------------------------------------------------- 按需同步（S）

/** 读同步数据的类型：数据截至、来源平台（显示名） */
/** reads：这次计算里读过的同步数据（同一类型、同一段、同一条件只读一次；一次计算一份，几个类型共用） */
export type SyncedRead = { asOf: number | null; platforms: string[]; reads?: Map<string, Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>> };
type SyncPlan = { ok: boolean; stored: Map<string, SyncedRead>; partial?: NonNullable<MetricResult["sync"]>; /** 同步停了（暂停 / 出错）还在用旧数据 */ stale?: Note };

/**
 * 指标要先同步哪些来源类型（与 shared/ontology/sync-needs.ts 同一套判断，按运行时的定义）：带归因 → 落到的全部来源类型；
 * 落在不止一个类型上（不是相连两类型的比率）→ 其中的来源类型；落在 storage: "stored" 的来源类型上 → 它。不需要返回 []
 */
export function syncNeeds(rt: OntologyRuntime, m: RuntimeMetric): string[] {
  const types = [...new Set(baseMeasures(rt, m).filter((x): x is RuntimeMeasure => !!x).map((x) => x.onType))].map((n) => rt.types.get(n)).filter((t): t is RuntimeType => !!t);
  const sources = types.filter((t) => t.origin === "source").map((t) => t.name);
  if (!sources.length) return [];
  const attributed = (x: RuntimeMetric, depth = 0): boolean => !!x.def.attribution || (x.def.type === "derived" && depth < 4 && depsOf(rt, x).some((d) => attributed(d, depth + 1)));
  if (attributed(m)) return sources;
  if (types.length > 1) return crossRatio(rt, m) ? [] : sources;
  return types.filter((t) => t.origin === "source" && t.storage === "stored").map((t) => t.name);
}

/** 指标落到的来源类型（长期间实时取不全时，同步它们就能算全） */
export function metricSourceTypes(rt: OntologyRuntime, m: RuntimeMetric): string[] {
  return [...new Set(baseMeasures(rt, m).filter((x): x is RuntimeMeasure => !!x).map((x) => x.onType))].filter((n) => rt.types.get(n)?.origin === "source");
}


const SYNC_PENDING = msg("「{metric}」要用的数据正在同步，第一段还没好，稍后就能算");

/**
 * 这次计算读哪些类型的同步数据（设计 §2「读哪份数据」）：需要同步的指标 → 要的类型都得有同步数据（没有就 metric_unavailable，
 * details.sync 写明每个类型的状态）；能实时算的指标 → 期间超过 LONG_PERIOD_DAYS 天、类型已同步且覆盖整段时读同步数据，其余实时取。
 * 需要同步的指标覆盖不全（回填中 / 窗口晚于期间起点）时照算，partial 写明只含哪天以后。
 */
async function syncPlan(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, range: DateRange): Promise<SyncPlan> {
  const needs = syncNeeds(rt, m);
  const involved = [...new Set(baseMeasures(rt, m).filter((x): x is RuntimeMeasure => !!x).map((x) => x.onType))].filter((n) => rt.types.get(n)?.origin === "source");
  const long = rangeDays(range) > LONG_PERIOD_DAYS;
  const stored = new Map<string, SyncedRead>();
  const reads: SyncedRead["reads"] = new Map();
  if (!ctx.workspaceId || (!needs.length && !long) || !involved.length) return { ok: !needs.length, stored };
  const { syncCoverage } = await import("./sync.ts");
  const covs = new Map(await Promise.all(involved.map(async (n) => [n, await syncCoverage(ctx.workspaceId, n)] as const)));
  const platformsOf = (t: RuntimeType) => [...new Set((t.sources ?? []).map((x) => platformLabel(sourcePlatform(x), x.integration)))];
  if (needs.length) {
    const missing = needs.filter((n) => !covs.get(n)?.covered);
    if (missing.length) {
      const types = needs.map((n) => ({ name: n, title: rt.types.get(n)?.title || n, status: covs.get(n)?.status ?? "none" }));
      const pending = missing.every((n) => covs.get(n)?.status === "backfilling");
      unavailable(rt, m, STORAGE_REASON, { ...(pending ? { message: SYNC_PENDING } : {}), details: { sync: { types } } });
    }
    // 只算所有要用的类型都覆盖到的那段：起点取最晚的 coveredFrom，终点取最早的 coveredTo（没有时间属性的类型不按日期看）
    let from = range.from;
    let to = range.to;
    const short = new Set<string>();
    let status: SyncStatus = "ready";
    let eta: number | null = null;
    for (const n of needs) {
      const c = covs.get(n)!;
      stored.set(n, { asOf: c.asOf, platforms: platformsOf(rt.types.get(n)!), reads });
      if (c.kind === "snapshot") continue;
      if (c.coveredFrom! > from) from = c.coveredFrom!;
      if (c.coveredFrom! > range.from || (c.coveredTo && c.coveredTo < range.to)) {
        short.add(rt.types.get(n)?.title || n);
        if (c.status === "backfilling") status = "backfilling";
        else if (status !== "backfilling") status = c.status;
        if ((c.etaSeconds ?? 0) > (eta ?? 0)) eta = c.etaSeconds;
      }
      if (c.coveredTo && c.coveredTo < to) to = c.coveredTo;
    }
    const partial = from > range.from || to < range.to ? { status, coveredFrom: from, through: to, etaSeconds: eta, types: [...short], ...(to < range.to ? { endClipped: true as const } : {}) } : undefined;
    // 同步停了（暂停 / 出错）：照常用已同步的数据算，写明数据截至什么时候
    // 出错了但任务还在自己再试的（平台不响应、连接失效）也一样：数据停在上次同步的时候
    const halted = needs.filter((n) => ["paused", "error"].includes(covs.get(n)!.status));
    const h0 = halted.length ? covs.get(halted[0])! : null;
    const stale: Note | undefined = h0
      ? {
          message: h0.status === "paused" ? msg("「{types}」的同步已暂停，用的是 {date} 之前同步的数据") : msg("「{types}」的同步出错了，用的是 {date} 之前同步的数据"),
          params: { types: halted.map((n) => rt.types.get(n)?.title || n).join("、"), date: h0.asOf ? dateInZone(h0.asOf, rt.settings.timezone || "UTC") : "—" },
        }
      : undefined;
    return { ok: true, stored, ...(partial ? { partial } : {}), ...(stale ? { stale } : {}) };
  }
  // 能实时算的长期间：每个来源类型都已同步、正常更新、覆盖整段才读同步数据（一半同步一半实时的不混；停了的同步不用，照旧实时取）
  const all = involved.every((n) => {
    const c = covs.get(n);
    if (!c || c.status !== "ready" || !c.backfilled) return false;
    return c.kind === "snapshot" ? c.covered : !!c.coveredFrom && c.coveredFrom <= range.from && !!c.coveredTo && c.coveredTo >= range.to;
  });
  if (all) for (const n of involved) stored.set(n, { asOf: covs.get(n)!.asOf, platforms: platformsOf(rt.types.get(n)!), reads });
  return { ok: true, stored };
}

/** 回填中的提醒（卡片 warnings）：这次只算了哪天起的部分（期间已收到所有类型都覆盖的那段）、预计还要多久 */
function syncWarning(p: NonNullable<MetricResult["sync"]>): Note {
  const types = p.types.join("、");
  const minutes = p.etaSeconds ? Math.max(1, Math.round(p.etaSeconds / 60)) : null;
  if (p.status === "backfilling")
    return minutes
      ? { message: msg("「{types}」还在回填，这次只算了 {from} 起的部分，更早的等回填完再算；预计还要约 {minutes} 分钟"), params: { types, from: p.coveredFrom, minutes } }
      : { message: msg("「{types}」还在回填，这次只算了 {from} 起的部分，更早的等回填完再算"), params: { types, from: p.coveredFrom } };
  if (p.endClipped) return { message: msg("「{types}」只同步到 {through}，这次只算到 {through}"), params: { types, through: p.through ?? "" } };
  return { message: msg("「{types}」只同步了 {from} 以后的数据，这次只算了 {from} 起的部分；要更早的，在对话里说把同步往前扩"), params: { types, from: p.coveredFrom } };
}

// ---------------------------------------------------------------- 归因（S 按需同步，设计 §3）

type AttributionSpec = { orderType: string; spendType: string; property: string; link: RuntimeLink; fkProps: string[]; nameProp: string | null };
const attributionSpecs = new WeakMap<OntologyRuntime, AttributionSpec>();
const ATTR_LINK = "__attributed";

/**
 * 带归因的比率（订单的净销售额 ÷ 花费，attribution: { model: "last_visit_utm", property?, to? }）：给这次计算一份加了「订单 → 广告活动」
 * 外键关系的运行时——订单上多几个取值属性（广告活动的键，名字和花费一侧相同，例如 platform、campaign_id；撞名时加 attr_ 前缀），
 * 这样按广告活动、渠道、营销活动（经活动的手动关联）分组、筛选照常按维度写，两边按同一个维度名对齐。
 * 键的值在算的时候按订单的活动参数对出来（computeAttributed）。不是这种指标返回 null。
 */
export function attributionRuntime(rt: OntologyRuntime, m: RuntimeMetric): OntologyRuntime | null {
  if (!m.def.attribution || m.def.type !== "ratio" || !m.def.numerator || !m.def.denominator) return null;
  const num = measureOf(rt, m, m.def.numerator);
  const den = measureOf(rt, m, m.def.denominator);
  if (!num || !den || num.onType === den.onType) return null;
  const O = rt.types.get(num.onType);
  const S = rt.types.get(den.onType);
  if (!O || !S) return null;
  const cfg = m.def.attribution as { property?: string; to?: string };
  const property = typeof cfg.property === "string" && cfg.property ? cfg.property : "utm_campaign";
  if (!O.properties.some((p) => p.name === property && !p.retired)) return null;
  const link = [...rt.links.values()].find((l) => l.fromType === S.name && l.basis === "foreign_key" && !!l.foreignKey && (!cfg.to || l.toType === cfg.to || local(l.toType) === cfg.to));
  const T = link ? rt.types.get(link.toType) : undefined;
  if (!link || !T) return null;
  const sProps = new Map(S.properties.map((p) => [p.name, p]));
  const oNames = new Set(O.properties.map((p) => p.name));
  const fkProps = link.foreignKey!.from.map((n) => (oNames.has(n) ? `attr_${n}` : n));
  const extra: PropertyDef[] = link.foreignKey!.from.map((n, i) => ({ ...(sProps.get(n) ?? { name: n, title: n, type: "text" as const }), name: fkProps[i], slot: undefined }));
  const nameProp = `${local(T.name)}_${T.titleProperty}`;
  const carry = sProps.has(nameProp) && !oNames.has(nameProp);
  if (carry) extra.push({ ...sProps.get(nameProp)!, slot: undefined });
  const rt2: OntologyRuntime = { ...rt, types: new Map(rt.types), links: new Map(rt.links) };
  rt2.types.set(O.name, { ...O, properties: [...O.properties, ...extra] });
  rt2.links.set(ATTR_LINK, { ...link, name: ATTR_LINK, from: O.name, fromType: O.name, cardinality: "many_to_one", foreignKey: { from: fkProps, to: link.foreignKey!.to } });
  attributionSpecs.set(rt2, { orderType: O.name, spendType: S.name, property, link, fkProps, nameProp: carry ? nameProp : null });
  return rt2;
}

/**
 * 广告活动的落地页链接里实际带的活动参数：花费外键的值（JSON）→ 参数。只在归因用的是活动参数、本体里有「活动落地页」
 * （有 utm_campaign 和与花费外键同名的属性）时取；动态宏（{{campaign.name}}）不算；取不到返回空（照旧按名称对）
 */
async function landingParams(ctx: Context, rt: OntologyRuntime, spec: { property: string; link: RuntimeLink }, signal?: AbortSignal): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const t = rt.types.get("campaign_landing");
  const fk = spec.link.foreignKey?.from ?? [];
  if (!t || !/utm_campaign$/.test(spec.property) || !t.properties.some((p) => p.name === "utm_campaign") || !fk.every((n) => t.properties.some((p) => p.name === n))) return out;
  try {
    const r = await fetchLive(ctx, rt, "campaign_landing", { signal, limit: 1000 });
    for (const row of r.rows) {
      const raw = typeof row.utm_campaign === "string" ? row.utm_campaign : "";
      let v = raw;
      try {
        v = decodeURIComponent(raw.replace(/\+/g, " "));
      } catch {
        /* 不是合法的网址编码：按原样 */
      }
      const vals = fk.map((n) => row[n]);
      if (!v.trim() || /[{}]/.test(v) || vals.some((x) => x === null || x === undefined || x === "")) continue;
      out.set(JSON.stringify(vals), v);
    }
  } catch {
    /* 落地页取不到（平台出错、没接 Meta）：照旧按名称 / 编号对 */
  }
  return out;
}

const attrKey = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim().toLowerCase().replace(/\s+/g, " ") : "");

/**
 * 归因的比率：订单的活动参数（不分大小写、去空白）对同期花费记录里的广告活动名称或编号——对上一个的算进那个活动，
 * 对不上的、同名对上不止一个的都不算进分子（结果写明几笔）；分母是全部花费。两边各算一遍、按维度对齐（同 computeCross）。
 */
async function computeAttributed(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, a: BaseArgs): Promise<Computed> {
  const spec = attributionSpecs.get(rt)!;
  const num = measureOf(rt, m, m.def.numerator!)!;
  const den = measureOf(rt, m, m.def.denominator!)!;
  for (const g of a.groupBy) if (!resolveDimension(rt, spec.spendType, g)) throw crossDimError(rt, m, [num, den], g, "group");
  for (const k of Object.keys(a.filters)) if (!resolveDimension(rt, spec.spendType, k)) throw crossDimError(rt, m, [num, den], k, "filter");
  // 分子一侧按归因出来的字段（渠道、活动编号）或广告活动 / 营销活动筛：订单上本来没有这些，要在对上活动之后再筛（代码复核 C3）
  const synthetic = new Set([...spec.fkProps, ...(spec.nameProp ? [spec.nameProp] : [])]);
  const target = rt.types.get(spec.link.toType)!;
  const post: ((r: Record<string, unknown>) => boolean)[] = [];
  const numFilters: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a.filters)) {
    const d = resolveDimension(rt, spec.orderType, k);
    if (d?.kind === "prop" && synthetic.has(d.prop.name)) {
      const vals = new Set(filterValues(v).map((x) => lower(String(x))));
      post.push((r) => vals.has(lower(String(r[d.prop.name] ?? ""))));
      continue;
    }
    if (d?.kind === "path" && d.hops[0].link.name === ATTR_LINK) {
      let ids = filterValues(v).map(String).filter(isOid);
      if (d.prop || !ids.length || d.hops.length > 2) throw crossDimError(rt, m, [num, den], k, "filter");
      if (d.hops.length === 2) {
        const h = d.hops[1];
        if (h.link.basis !== "manual") throw crossDimError(rt, m, [num, den], k, "filter");
        const back = await linkedIds(ctx, h.link.name, ids, h.dir === "out" ? "in" : "out");
        ids = [...new Set([...back.values()].flat())];
      }
      const want = new Set(ids);
      post.push((r) => {
        const key = keyOf(target, Object.fromEntries(spec.link.foreignKey!.to.map((tp, i) => [tp, r[spec.fkProps[i]]])));
        return !!key && want.has(objectId(ctx.workspaceId, target.name, key));
      });
      continue;
    }
    numFilters[k] = v;
  }
  const S = rt.types.get(spec.spendType)!;
  const spend = await fetchRows(ctx, rt, S, {}, a.range, a.tz, a.signal, false, undefined, a.stored?.get(S.name));
  const fk = spec.link.foreignKey!.from;
  const idProp = fk[fk.length - 1];
  const nameProp = `${local(spec.link.toType)}_${rt.types.get(spec.link.toType)?.titleProperty ?? "name"}`;
  const byKey = new Map<string, Set<string>>();
  const names = new Map<string, unknown>();
  const put = (k: string, key: string) => k && byKey.set(k, (byKey.get(k) ?? new Set()).add(key));
  // 广告的落地页链接里实际带的活动参数（Meta「活动落地页」，P 流）：带了实际值的活动只按它对（不再按名称对，免得同名的邮件等流量对错），
  // 和首页「广告落地页」同一个规则；取不到就照旧按名称 / 编号
  const landing = await landingParams(ctx, rt, spec, a.signal);
  for (const r of spend.rows) {
    const vals = fk.map((n) => r[n]);
    if (vals.some((v) => v === null || v === undefined || v === "")) continue;
    const key = JSON.stringify(vals);
    put(attrKey(r[idProp]), key);
    const own = landing.get(key);
    if (own) put(attrKey(own), key);
    else put(attrKey(r[nameProp]), key);
    if (r[nameProp] !== undefined && r[nameProp] !== null) names.set(key, r[nameProp]);
  }
  let unmatched = 0;
  let ambiguous = 0;
  let unmatchedAmount = 0;
  let allAmount = 0;
  const amountProp = num.property;
  const currencies = new Set<string>();
  const enrich = (rows: Record<string, unknown>[]) =>
    rows.flatMap((r) => {
      const amount = amountProp ? Number(r[amountProp]) : NaN;
      if (Number.isFinite(amount)) allAmount += amount;
      const hits = byKey.get(attrKey(r[spec.property]));
      if (!hits) {
        unmatched++;
        const n = amountProp ? Number(r[amountProp]) : NaN;
        if (Number.isFinite(n)) unmatchedAmount += n;
        if (typeof r.currency === "string") currencies.add(r.currency);
        return [];
      }
      if (hits.size > 1) {
        ambiguous++;
        return [];
      }
      const key = [...hits][0];
      const vals = JSON.parse(key) as unknown[];
      const out: Record<string, unknown> = { ...r };
      spec.fkProps.forEach((p, i) => (out[p] = vals[i]));
      if (spec.nameProp) out[spec.nameProp] = names.get(key) ?? null;
      return [out];
    });
  const out = await computeCross(ctx, rt, m, a, { numArgs: { ...a, filters: numFilters, enrich: new Map([[spec.orderType, (rows: Record<string, unknown>[]) => enrich(rows).filter((r) => post.every((f) => f(r)))]]) }, denArgs: a });
  const O = rt.types.get(spec.orderType)!;
  out.attribution = { unmatched, ambiguous, ...(unmatched && amountProp ? { unmatchedAmount: tidy(unmatchedAmount), ...(allAmount > 0 ? { share: Math.round((unmatchedAmount / allAmount) * 1000) / 1000 } : {}) } : {}), ...(currencies.size === 1 ? { currency: [...currencies][0] } : {}), type: O.title || O.name, target: target.title || target.name };
  const what = { type: O.title || O.name, target: target.title || target.name, property: O.properties.find((p) => p.name === spec.property)?.title || spec.property };
  if (unmatched) out.fetched.warnings.push({ message: msg("有 {n} 笔{type}没对上{target}（没带「{property}」，或对不上{target}的名称 / 编号），不算进分子"), params: { n: unmatched, ...what } });
  if (ambiguous) out.fetched.warnings.push({ message: msg("有 {n} 笔{type}的「{property}」对上了不止一个{target}（同名），没有归到任何一个，不算进分子"), params: { n: ambiguous, ...what } });
  return out;
}

// ---------------------------------------------------------------- 维度

type Hop = { link: RuntimeLink; dir: "out" | "in" };
type Dim =
  | { kind: "date"; name: string }
  | { kind: "prop"; name: string; prop: PropertyDef }
  | { kind: "path"; name: string; hops: Hop[]; target: RuntimeType; prop: PropertyDef | null }
  /** 跨对象比率的分母一侧：维度就是度量所在的类型本身（按每个会员拆） */
  | { kind: "self"; name: string; target: RuntimeType };

const local = (n: string) => n.slice(n.indexOf(".") + 1);

/**
 * 维度名 → 怎么取值。找不到返回 null。
 * 维度写的是度量所在类型本身（「member_points.member」「member」）或它的属性（「member_points.member.level」「member.level」）时按自己算：
 * 跨对象比率的分母一侧靠它和分子一侧（沿关系取）按同一个维度名对齐；度量本来就在这个类型上时也一样（走查 12 N6）。self: false 关掉。
 */
export function resolveDimension(rt: OntologyRuntime, typeName: string, dim: string, o: { self?: boolean } = {}): Dim | null {
  const t = rt.types.get(typeName);
  if (!t) return null;
  if (dim === "date") return { kind: "date", name: dim };
  const own = t.properties.find((p) => p.name === dim && !p.retired);
  if (own) return { kind: "prop", name: dim, prop: own };
  // 按自身分组（「会员人数」按「member_points.member.level」）：度量就在会员上，维度写的是类型自己或它的属性（走查 12 N6）
  if (o.self !== false) {
    const isSelf = (h: string) => h === typeName || local(typeName) === h;
    if (isSelf(dim)) return { kind: "self", name: dim, target: t };
    const cut = dim.lastIndexOf(".");
    const p = cut > 0 && isSelf(dim.slice(0, cut)) ? t.properties.find((x) => x.name === dim.slice(cut + 1) && !x.retired) : undefined;
    if (p) return { kind: "prop", name: dim, prop: p };
  }
  // 「类型或关系[.属性]」：类型名本身可能带场景前缀（promo.target），先整体试，再按最后一个点拆属性
  const tries: [string, string | null][] = [[dim, null]];
  const dot = dim.lastIndexOf(".");
  if (dot > 0) tries.push([dim.slice(0, dot), dim.slice(dot + 1)]);
  for (const [head, propName] of tries) {
    // 广度优先，最多两跳；外键只走出方向（live 不能反查），手动关联两个方向都行
    let frontier: { type: string; hops: Hop[] }[] = [{ type: typeName, hops: [] }];
    for (let depth = 0; depth < 2; depth++) {
      const next: { type: string; hops: Hop[] }[] = [];
      for (const f of frontier)
        for (const l of rt.links.values()) {
          const dirs: ("out" | "in")[] = [];
          if (l.fromType === f.type && (l.basis === "foreign_key" || l.basis === "manual")) dirs.push("out");
          if (l.toType === f.type && l.basis === "manual") dirs.push("in");
          for (const dir of dirs) {
            const peer = dir === "out" ? l.toType : l.fromType;
            if (f.hops.some((h) => h.link.name === l.name)) continue;
            const hops = [...f.hops, { link: l, dir }];
            const target = rt.types.get(peer);
            if (!target) continue;
            if (l.name === head || peer === head || local(peer) === head) {
              const prop = propName ? (target.properties.find((p) => p.name === propName && !p.retired) ?? null) : null;
              if (propName && !prop) continue;
              return { kind: "path", name: dim, hops, target, prop };
            }
            next.push({ type: peer, hops });
          }
        }
      frontier = next;
    }
  }
  return null;
}

/** 两个维度名指的是不是同一个东西（「member.level」「level」「member_points.member.level」在会员上是同一个属性） */
function dimKey(d: Dim): string {
  if (d.kind === "date") return "date";
  if (d.kind === "prop") return `p:${d.prop.name}`;
  if (d.kind === "self") return `s:${d.target.name}`;
  return `h:${d.hops.map((h) => `${h.link.name}/${h.dir}`).join(">")}:${d.prop?.name ?? ""}`;
}

/**
 * 分组 / 筛选写的维度名 → 指标声明里的那个维度名（走查 12 N6：短名「member.level」、自己的属性「level」被拒）。
 * 按解析出来指的是同一个东西认，和读写工具认名字一样不挑写法；对上不止一个时返回 null（调用方按「不能按…分组」报，并列出能写的）。
 */
export function declaredDimension(rt: OntologyRuntime, typeName: string, declared: string[], dim: string): string | null {
  if (declared.includes(dim)) return dim;
  const want = resolveDimension(rt, typeName, dim);
  if (!want) return null;
  const key = dimKey(want);
  const hits = declared.filter((d) => {
    const r = resolveDimension(rt, typeName, d);
    return !!r && dimKey(r) === key;
  });
  if (hits.length === 1) return hits[0];
  // 声明了「campaign」也就能按「campaign.属性」分：找一个声明过的前缀，按它拼出全名
  if (!hits.length && want.kind === "path" && want.prop) {
    const heads = declared.filter((d) => {
      const r = resolveDimension(rt, typeName, d);
      return !!r && r.kind === "path" && !r.prop && r.target.name === want.target.name && dimKey({ ...r, prop: null }) === dimKey({ ...want, prop: null });
    });
    if (heads.length === 1) return `${heads[0]}.${want.prop.name}`;
  }
  return null;
}

/**
 * 按对象的标识分组 = 按这个对象分组（每个对象一行）：维度名写的是声明过的对象维度（「product」）那一类对象的主键 / 标识属性
 * （「handle」「product_id」「商品链接名」「product.handle」），或度量所在类型上指向它的外键、抄过来的同名标识（款式上的「product_handle」）。
 * 真实复测 r4 q4b：模型按 handle、product_id 换着试了 6 次都被拒，没看出 product 就是「每件商品一行」，回答成「不支持按商品拆开」。
 * 对上唯一一个对象维度时返回那个维度名，否则 null。
 */
export function objectDimensionOf(rt: OntologyRuntime, typeName: string, declared: string[], dim: string): string | null {
  const t = rt.types.get(typeName);
  if (!t) return null;
  const n = normalizeText(dim);
  const named = (p: PropertyDef, want = n) => [p.name, p.title, ...(p.synonyms ?? [])].some((x) => !!x && normalizeText(x) === want);
  const hits = declared.filter((d) => {
    const r = resolveDimension(rt, typeName, d);
    if (!r || r.kind !== "path" || r.prop || r.hops.length !== 1) return false;
    const target = r.target;
    const link = r.hops[0].link;
    // 一个就能认出对象的属性：单独作主键的，或不在联合主键里的编号类属性（「platform + campaign_id」这种联合主键的一段单看认不出是哪个，
    // 「campaign.platform」照旧按平台分）
    const pk = target.primaryKey ?? [];
    const ident = (p: PropertyDef) => !p.retired && ((pk.length === 1 && pk[0] === p.name) || (p.type === "identifier" && !pk.includes(p.name)));
    const cut = dim.lastIndexOf(".");
    if (cut > 0) {
      const head = normalizeText(dim.slice(0, cut));
      const isTarget = [target.name, local(target.name), target.title, link.name].some((x) => !!x && normalizeText(x) === head);
      return isTarget && target.properties.some((p) => ident(p) && named(p, normalizeText(dim.slice(cut + 1))));
    }
    if (target.properties.some((p) => ident(p) && named(p))) return true;
    const fk = new Set(r.hops[0].dir === "out" ? (link.foreignKey?.from ?? []) : []);
    return t.properties.some((p) => !p.retired && named(p) && (fk.has(p.name) || (p.type === "identifier" && !!p.title && target.properties.some((q) => ident(q) && q.title === p.title))));
  });
  return hits.length === 1 ? hits[0] : null;
}

/** 报错里列可选维度时附上的业务说明：「product（商品：每个商品一行，同名的也分开）」「product_title（商品名称：同一个值合成一行）」 */
function dimensionGuide(rt: OntologyRuntime, typeName: string, dim: string): string {
  const how = dimensionHow(rt, typeName, dim);
  return how ? `${dim}（${how}）` : dim;
}

/** 维度按什么拆的一句话（给模型看）：对象维度每个对象一行、同名的也分开；属性维度同一个值合成一行。日期、认不出的返回 null */
export function dimensionHow(rt: OntologyRuntime, typeName: string, dim: string): string | null {
  const r = resolveDimension(rt, typeName, dim);
  if (!r || r.kind === "date") return null;
  const title = dimensionTitle(rt, typeName, dim);
  const what = (r.kind === "path" && !r.prop) || r.kind === "self" ? msg("{title}：每个{title}一行，同名的也分开") : msg("{title}：同一个值合成一行");
  return translate("zh", what, { title });
}

/** 维度的标题（给模型看的工具结果里用，回答里写「达人 · 平台」而不是 influencer.platform）；找不到时原样 */
export function dimensionTitle(rt: OntologyRuntime, typeName: string, dim: string): string {
  const d = resolveDimension(rt, typeName, dim);
  if (!d) return dim;
  if (d.kind === "date") return translate("zh", msg("日期"));
  if (d.kind === "prop") return d.prop.title || dim;
  if (d.kind === "self") return d.target.title;
  return d.prop ? `${d.target.title} · ${d.prop.title || d.prop.name}` : d.target.title;
}

/** 维度的取值写成业务名：单选 / 多选属性的选项有 label 时用 label（平台「meta」→「Meta」，真实复测 r11）；认不出原样 */
export function dimensionValueLabel(rt: OntologyRuntime, typeName: string, dim: string, value: string): string {
  const d = resolveDimension(rt, typeName, dim);
  const prop = d && (d.kind === "prop" || d.kind === "path") ? (d as { prop?: { options?: { value?: unknown; label?: unknown }[] } }).prop : undefined;
  const hit = prop?.options?.find((o) => String(o.value) === value);
  return typeof hit?.label === "string" && hit.label ? hit.label : value;
}

type DimValue = { key: string; value: GroupValue };
const UNLINKED_TITLE = msg("（未关联到{target}）");
/**
 * 沿关系对不上的记录（外键指向的对象不在那个类型里、没有关联）：单独一组「（未关联到会员）」——不是「等级为空的会员」
 * （走查 11 一般 5：Agent 把对不上会员名单的流水说成「等级为空的会员，补齐等级后重算」）。
 */
const unlinkedOf = (target: RuntimeType): DimValue => {
  const name = target.title || target.name;
  return { key: "\u0000unlinked", value: { title: translate("zh", UNLINKED_TITLE, { target: name }), unlinked: true, target: name } };
};

/**
 * 沿路径给每条记录找对端 id：Map<记录 _oid, 对端 _oid[]>。中间一跳是外键且要接着走时，按键取中间对象（live ≤ 50 个）。
 */
async function pathTargets(ctx: Context, rt: OntologyRuntime, rows: Record<string, unknown>[], hops: Hop[], signal?: AbortSignal): Promise<{ targets: Map<string, string[]>; truncated: boolean }> {
  let current = new Map<string, string[]>(rows.map((r) => [String(r._oid), [String(r._oid)]]));
  let level: Record<string, unknown>[] = rows;
  let truncated = false;
  for (const [i, h] of hops.entries()) {
    const step = await followIds(ctx, rt, h.link, level, h.dir);
    const merged = new Map<string, string[]>();
    for (const [rowId, ids] of current) merged.set(rowId, [...new Set(ids.flatMap((id) => step.get(id) ?? []))]);
    current = merged;
    if (i < hops.length - 1) {
      const peerType = h.dir === "out" ? h.link.toType : h.link.fromType;
      const ids = [...new Set([...step.values()].flat())];
      const nextHop = hops[i + 1];
      if (nextHop.link.basis === "foreign_key") {
        // 外键要用对端对象的值：取对象
        const keys = h.link.basis === "foreign_key" ? level.map((r) => foreignKeyValues(h.link, r)) : undefined;
        const got = await objectsByIds(ctx, rt, peerType, ids, { keys, signal });
        truncated ||= got.truncated;
        level = [...got.objects.values()];
      } else level = ids.map((id) => ({ _oid: id }));
    }
  }
  return { targets: current, truncated };
}

/**
 * 取不到名字的对象：「未命名广告活动（尾号 090009）」——先说没有名字，再给尾号区分几个（真实复测 r11 q1n：「广告活动（编号尾号 260009）」
 * 读着像活动名本身）；不露「meta · 120247432258090009」这类原始组合主键
 */
const UNNAMED_TITLE = msg("未命名{type}（尾号 {tail}）");
/** 编号尾号：主键里最后一个有值的部分（组合主键的平台、账户这类前缀不要）的后 6 位 */
function unnamedTitle(t: RuntimeType, key: Record<string, unknown> | undefined, id: string, locale: Locale): string {
  const last = key ? [...t.primaryKey].reverse().map((p) => key[p]).find((v) => v !== undefined && v !== null && v !== "") : undefined;
  return translate(locale, UNNAMED_TITLE, { type: t.title || t.name, tail: String(last ?? id).slice(-6) });
}

/**
 * 这段文字是不是 unnamedTitle 造的占位名：按同一个模板（UNNAMED_TITLE）各语言的译文比对结构，不是猜自然语言。
 * 模型会把占位名当名字去调 resolve_entity（3008 真实例），那不是本体缺口，不记
 */
const UNNAMED_PATTERNS = LOCALES.map((l) => {
  const [T, N] = ["\u0001", "\u0002"];
  const s = translate(l, UNNAMED_TITLE, { type: T, tail: N }).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${s.replace(T, "(.+)").replace(N, "\\S{1,6}")}$`);
});
export const isUnnamedTitle = (text: string): boolean => UNNAMED_PATTERNS.some((re) => re.test(text.trim()));

const SAME_NAME_ORDINAL = msg("同名 · 第 {n} 个");
/** 平台编号这类长串数字：放进名称里没有意义，不拿来区分同名对象 */
const RAW_ID = /^\d{6,}$/;
/**
 * 同名的几个对象各自后面带什么（真实模型走查 10-16：「【xn】【大组】（meta · 120247406914880009）」露出平台编号）：
 * 1. 主键是有意义的标识（商品链接名，不是长串数字）：写主键；
 * 2. 否则找一个在这几个之间各不相同的单选属性（活动状态：投放中 / 已暂停）或日期属性；
 * 3. 都分不出：「同名 · 第 N 个」（按主键排序，稳定）。编号仍在分组值的 id 里。
 */
export function sameNameTails(t: RuntimeType, items: { id: string; key: Record<string, unknown> | null; obj?: Record<string, unknown> }[], locale: Locale): Map<string, string> {
  const out = new Map<string, string>();
  const keyText = (k: Record<string, unknown> | null) => (k ? Object.values(k).filter((x) => x !== null && x !== undefined && x !== "").map(String) : []);
  if (items.every((x) => keyText(x.key).length && keyText(x.key).every((v) => !RAW_ID.test(v))) && new Set(items.map((x) => keyText(x.key).join(" · "))).size === items.length) {
    for (const x of items) out.set(x.id, keyText(x.key).join(" · "));
    return out;
  }
  // 状态、日期、预算这类属性：先找一个就能分开的；不行就两个合起来（「已暂停 · 日预算 3,000」，真实复测 r2：同名 5 个只写「第 5 个」分不清）
  const props = t.properties.filter((p) => !p.retired && !t.primaryKey.includes(p.name) && p.name !== t.titleProperty && (p.type === "single_select" || p.type === "date" || p.type === "datetime" || p.type === "currency" || p.type === "number" || p.type === "text") && (!p.pii || p.pii === "none"));
  const shownOf = (p: (typeof props)[number]) =>
    items.map((x) => {
      const v = x.obj?.[p.name];
      if (v === null || v === undefined || v === "") return "";
      if (p.type === "single_select") return String(p.options?.find((o) => o.value === v)?.label ?? v);
      if (p.type === "currency" || p.type === "number") {
        const n = Number(v);
        return Number.isFinite(n) ? `${p.title || p.name} ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "";
      }
      // 短的文字属性（状态写成文字的本体：「ACTIVE」「PAUSED」）照原样；长的（说明、名字）不拿来区分
      if (p.type === "text") return String(v).length <= 16 ? String(v) : "";
      return String(v).slice(0, 10);
    });
  const cols = props.map(shownOf);
  const distinct = (vals: string[]) => vals.every(Boolean) && new Set(vals).size === items.length;
  // 单个属性：状态、日期优先于金额
  const rank = (p: (typeof props)[number]) => (p.type === "currency" || p.type === "number" ? 2 : p.type === "text" ? 1 : 0);
  const order = props.map((p, k) => k).sort((a, b) => rank(props[a]) - rank(props[b]));
  for (const k of order)
    if (distinct(cols[k])) {
      items.forEach((x, i) => out.set(x.id, cols[k][i]));
      return out;
    }
  for (let a = 0; a < order.length; a++)
    for (let b = a + 1; b < order.length; b++) {
      const pair = items.map((_, i) => (cols[order[a]][i] && cols[order[b]][i] ? `${cols[order[a]][i]} · ${cols[order[b]][i]}` : ""));
      if (distinct(pair)) {
        items.forEach((x, i) => out.set(x.id, pair[i]));
        return out;
      }
    }
  [...items].sort((a, b) => keyText(a.key).join("|").localeCompare(keyText(b.key).join("|")) || a.id.localeCompare(b.id)).forEach((x, i) => out.set(x.id, translate(locale, SAME_NAME_ORDINAL, { n: i + 1 })));
  return out;
}

/** 对端对象的标题 / 属性值（取不到时先用记录里自带的名字，再用「未命名类型（尾号 …）」兜底）。live 一次最多取 LIVE_LOOKUP_MAX 个（与分组上限一致） */
async function targetValues(
  ctx: Context,
  rt: OntologyRuntime,
  dim: Extract<Dim, { kind: "path" }>,
  ids: string[],
  keysById: Map<string, Record<string, unknown>>,
  signal?: AbortSignal,
  locale: Locale = "zh",
  /** 取数记录里自带的对端名字（按编号查不到对象时用） */
  carriedNames?: Map<string, string>,
): Promise<{ values: Map<string, DimValue>; truncated: boolean; failed: boolean }> {
  const values = new Map<string, DimValue>();
  const t = dim.target;
  const keys = [...keysById.values()];
  // 只走一跳外键、要的属性是外键的一部分：直接从键取，不用取对象
  if (dim.prop && keys.length && dim.hops.length === 1 && dim.hops[0].link.basis === "foreign_key" && dim.hops[0].link.foreignKey!.to.includes(dim.prop.name)) {
    for (const [id, k] of keysById) values.set(id, { key: `v:${String(k[dim.prop.name])}`, value: k[dim.prop.name] === null || k[dim.prop.name] === undefined ? null : String(k[dim.prop.name]) });
    return { values, truncated: false, failed: false };
  }
  const got = await objectsByIds(ctx, rt, t.name, ids, { keys: keys.length ? keys : undefined, signal, limit: ids.length, max: LIVE_LOOKUP_MAX });
  const failed = !!got.errors?.length && got.objects.size === 0;
  // 团队维护的类型取得全：取不到 = 外键指向的对象不存在，归到「未关联」
  const sure = t.origin === "native" && !got.truncated && !got.errors?.length;
  for (const id of ids) {
    const obj = got.objects.get(id);
    if (!obj && sure) {
      values.set(id, unlinkedOf(t));
      continue;
    }
    if (dim.prop) {
      const v = obj?.[dim.prop.name];
      values.set(id, { key: `v:${v === undefined || v === null ? "" : String(v)}`, value: v === undefined || v === null ? null : String(v) });
    } else {
      const name = obj?.[t.titleProperty];
      const title = name !== undefined && name !== null && name !== "" ? String(name) : (carriedNames?.get(id) ?? unnamedTitle(t, keysById.get(id), id, locale));
      values.set(id, { key: `o:${id}`, value: { id, title } });
    }
  }
  // 同名的对象（同一款鞋不同颜色的几件商品、同名的广告活动）：名称后面带上能分出谁是谁的说法（sameNameTails）
  const groups = new Map<string, string[]>();
  for (const [id, v] of values) if (v.value && typeof v.value === "object" && !v.value.unlinked) groups.set(v.value.title, [...(groups.get(v.value.title) ?? []), id]);
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const keyOf = (id: string) => keysById.get(id) ?? (got.objects.get(id) ? Object.fromEntries(t.primaryKey.map((p) => [p, got.objects.get(id)![p]])) : null);
    const tails = sameNameTails(t, ids.map((id) => ({ id, key: keyOf(id), obj: got.objects.get(id) })), locale);
    for (const id of ids) {
      const v = values.get(id)!;
      const tail = tails.get(id);
      // 括号按界面语言（英文用半角，中日用全角；真实复测 r14：英文界面也是「（同名 · 第 3 个）」）
      if (tail && v.value && typeof v.value === "object") values.set(id, { ...v, value: { ...v.value, title: locale === "en" ? `${v.value.title} (${tail})` : `${v.value.title}（${tail}）` } });
    }
  }
  return { values, truncated: got.truncated, failed };
}

// ---------------------------------------------------------------- 取记录

/**
 * 截断提醒（给人看，按停下的原因写）：到时限是平台响应慢——只说取到了多少，不叫用户缩小范围（缩小也不一定更快，系统已经按天并行取）；
 * 有块没取到（partial）是平台超时 / 报错——说少了哪个平台几天，同样不叫缩小范围；
 * 条数 / 调用次数到上限才建议缩小日期范围或加筛选。
 */
export function truncationWarning(c: LiveCoverage | undefined, o: { summable?: boolean } = {}): Note {
  const rows = c?.rows ?? 0;
  // 比率、平均这类取不全时不一定偏小，只是按取到的部分算的（真实复测 2026-10-16：ROAS 部分取数 2.65、全量 2.654，模型照着说「偏小」）；
  // 合计类（求和、计数）才是偏小。与 answerNotes（tools.ts metricAnswerNotes）、界面「怎么算的」同一说法
  const ratio = o.summable === false;
  // 有日期块重试后仍没取到（平台超时 / 报错）：说哪个平台少了几天，不叫用户缩小范围
  if (c?.reason === "partial") {
    if (ratio) return c.failed?.length ? ratioPartialWarning(partialWarning(c.failed)) : { message: msg("结果不完整：有一部分数据这次没取到，比率只按取到的部分算，可能和全量有出入（不一定偏小）") };
    return c.failed?.length ? partialWarning(c.failed) : { message: msg("结果不完整：有一部分数据这次没取到，数字偏小") };
  }
  if (c?.reason === "deadline") {
    const seconds = Math.round(liveSlowTimeoutMs() / 1000);
    if (ratio)
      return c.ratio
        ? { message: msg("结果不完整：平台响应慢，{seconds} 秒内只取到约 {percent} 的数据（{rows} 条），比率只按取到的部分算，可能和全量有出入（不一定偏小）"), params: { seconds, percent: `${Math.round(c.ratio * 100)}%`, rows } }
        : { message: msg("结果不完整：平台响应慢，{seconds} 秒内只取到 {rows} 条，比率只按取到的部分算，可能和全量有出入（不一定偏小）"), params: { seconds, rows } };
    return c.ratio
      ? { message: msg("结果不完整：平台响应慢，{seconds} 秒内只取到约 {percent} 的数据（{rows} 条），数字偏小"), params: { seconds, percent: `${Math.round(c.ratio * 100)}%`, rows } }
      : { message: msg("结果不完整：平台响应慢，{seconds} 秒内只取到 {rows} 条，数字偏小"), params: { seconds, rows } };
  }
  if (c?.reason === "budget")
    return ratio
      ? { message: msg("结果被截断：要翻的页数超过实时计算的上限，只取到 {rows} 条，比率只按取到的部分算，可能和全量有出入（不一定偏小）；缩小日期范围或加筛选后再算"), params: { rows } }
      : { message: msg("结果被截断：要翻的页数超过实时计算的上限，只取到 {rows} 条，数字偏小；缩小日期范围或加筛选后再算"), params: { rows } };
  const max = liveEngineMaxRows().toLocaleString("en-US");
  if (ratio)
    return c?.through
      ? { message: msg("结果被截断：数据超过实时计算的上限（{max} 条），只覆盖到 {through}，比率只按取到的部分算，可能和全量有出入（不一定偏小）；缩小日期范围或加筛选后再算"), params: { max, through: c.through } }
      : { message: msg("结果被截断：数据超过实时计算的上限（{max} 条），只取到 {rows} 条，比率只按取到的部分算，可能和全量有出入（不一定偏小）；缩小日期范围或加筛选后再算"), params: { max, rows } };
  return c?.through
    ? { message: msg("结果被截断：数据超过实时计算的上限（{max} 条），只覆盖到 {through}，数字偏小；缩小日期范围或加筛选后再算"), params: { max, through: c.through } }
    : { message: msg("结果被截断：数据超过实时计算的上限（{max} 条），只取到 {rows} 条，数字偏小；缩小日期范围或加筛选后再算"), params: { max, rows } };
}

type Fetched = { rows: Record<string, unknown>[]; mode: "live" | "stored"; /** 读的是同步下来的来源数据（不是团队维护的） */ synced?: boolean; fetchedAt?: number; asOf?: number; /** 实时数据来自短期缓存：多少毫秒前取的 */ cacheAgeMs?: number; truncated: boolean; coverage?: LiveCoverage; platforms: string[]; warnings: Note[]; errors: (LiveSourceError & { source: string })[] };

async function fetchRows(ctx: Context, rt: OntologyRuntime, t: RuntimeType, where: Record<string, unknown>, range: DateRange, tz: string, signal?: AbortSignal, aggregate = false, fields?: string[], synced?: SyncedRead): Promise<Fetched> {
  if (t.origin === "source" && synced) {
    // 同步下来的数据（S 按需同步）：按时间属性下推到 SQL，再按时区精确筛；不调平台
    const { readSynced } = await import("./sync-store.ts");
    const key = JSON.stringify([t.name, range, tz, where]);
    let p = synced.reads?.get(key);
    if (!p) {
      p = readSynced(ctx.workspaceId, t, { range, tz, where });
      synced.reads?.set(key, p);
    }
    const r = await p;
    return { rows: r.rows, mode: "stored", synced: true, asOf: synced.asOf ?? Date.now(), truncated: r.truncated, platforms: synced.platforms, warnings: [], errors: [] };
  }
  if (t.origin === "source") {
    // 指标的行只进引擎聚合、不进模型：条数上限放宽（liveEngineMaxRows）；这一步本来就会提示「比较慢，可以先去做别的」，时限用慢步骤的（liveSlowTimeoutMs）
    // fields：只请求这次用得到的字段（只要花费时不带 actions / action_values）
    const r = await fetchLive(ctx, rt, t.name, { where, range, timezone: tz, signal, engine: true, timeoutMs: liveSlowTimeoutMs(), ...(aggregate ? { aggregate: true } : {}), ...(fields ? { fields } : {}) });
    return {
      rows: r.rows,
      mode: "live",
      fetchedAt: r.fetchedAt,
      ...(r.cacheAgeMs !== undefined ? { cacheAgeMs: r.cacheAgeMs } : {}),
      truncated: r.truncated,
      coverage: r.coverage,
      platforms: r.platforms,
      warnings: r.warnings,
      errors: r.sources.filter((s) => s.error).map((s) => ({ ...s.error!, source: s.label })),
    };
  }
  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  const q = await storedQuery(ctx, rt, t.name, where, { via: "metric" });
  assertPiiQuery(rt, t.name, { where: q.where });
  for await (const r of scanRaw(q.target, { where: q.where }, STORED_SCAN_MAX + 1)) {
    if (rows.length >= STORED_SCAN_MAX) {
      truncated = true;
      break;
    }
    rows.push(r);
  }
  return { rows, mode: "stored", asOf: Date.now(), truncated, platforms: [], warnings: [], errors: [] };
}

// ---------------------------------------------------------------- 聚合

type Acc = { sum: number; count: number; values: number; min: number | null; max: number | null; distinct: Set<string> };
const newAcc = (): Acc => ({ sum: 0, count: 0, values: 0, min: null, max: null, distinct: new Set() });
const tidy = (n: number) => Number(n.toPrecision(12));

/**
 * 和上一期比的那一期：本周（还没过完）对上周的同几天（周一到今天对上周一到上周的今天），本月对上个月的同几天（1 号到今天；上个月没有这天时到月底）；
 * 其余按 previousPeriod（整月对整月，别的往前推同样长度）。r14：「本周和上周每天对比」以前对的是紧挨着的前几天
 */
function comparePeriod(period: Period, range: DateRange): DateRange {
  if (period === "this_week") return { from: addDays(range.from, -7), to: addDays(range.to, -7) };
  if (period === "this_month") {
    const prevEnd = addDays(range.from, -1);
    const to = `${prevEnd.slice(0, 8)}${range.to.slice(8)}`;
    return { from: `${prevEnd.slice(0, 8)}01`, to: isYmd(to) && to <= prevEnd ? to : prevEnd };
  }
  return previousPeriod(range);
}

export type Direction = "up" | "down" | "flat";
/** 本期对上一期：变化率、差值、涨跌（服务端算，模型照着说；两边有一边没数时只给 change: null） */
function versus(v: number | null, p: number | null): { change: number | null; diff?: number; direction?: Direction } {
  const change = p === null || p === 0 || v === null ? null : tidy((v - p) / p);
  if (v === null || p === null) return { change };
  const direction: Direction = change === null ? (v > 0 ? "up" : v < 0 ? "down" : "flat") : change > FLAT ? "up" : change < -FLAT ? "down" : "flat";
  return { change, diff: tidy(v - p), direction };
}

function add(acc: Acc, m: RuntimeMeasure, row: Record<string, unknown>): void {
  acc.count++;
  if (!m.property) return;
  const v = row[m.property];
  if (v === null || v === undefined || v === "") return;
  if (m.agg === "count_distinct") {
    acc.distinct.add(typeof v === "object" ? JSON.stringify(v) : String(v));
    return;
  }
  if (m.agg === "count") {
    acc.values++;
    return;
  }
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return;
  acc.values++;
  acc.sum += n;
  acc.min = acc.min === null ? n : Math.min(acc.min, n);
  acc.max = acc.max === null ? n : Math.max(acc.max, n);
}

function result(acc: Acc | undefined, m: RuntimeMeasure): number | null {
  if (!acc) return m.agg === "sum" || m.agg === "count" || m.agg === "count_distinct" ? 0 : null;
  switch (m.agg) {
    case "sum":
      return tidy(acc.sum);
    case "count":
      return m.property ? acc.values : acc.count;
    case "count_distinct":
      return acc.distinct.size;
    case "avg":
      return acc.values ? tidy(acc.sum / acc.values) : null;
    case "min":
      return acc.min;
    case "max":
      return acc.max;
  }
}

const ratio = (num: number | null, den: number | null) => (num === null || den === null || den === 0 ? null : tidy(num / den));

type Computed = {
  rows: MetricRow[];
  total: MetricTotal;
  totals?: MetricTotal[];
  currency?: string;
  currencyWarning?: Note;
  /** 归因（computeAttributed）：没对上 / 同名对上多个的订单笔数、没对上的金额 */
  attribution?: NonNullable<MetricResult["attribution"]>;
  fetched: Pick<Fetched, "mode" | "synced" | "fetchedAt" | "asOf" | "cacheAgeMs" | "truncated" | "coverage" | "platforms" | "warnings" | "errors">;
};

/** 几次取数里有来自缓存的：取最旧的那份（「数据取于 N 秒前」按最旧的说） */
const oldestCache = (fs: Pick<Fetched, "cacheAgeMs">[]): { cacheAgeMs?: number } => {
  const ages = fs.map((f) => f.cacheAgeMs).filter((x): x is number => x !== undefined);
  return ages.length ? { cacheAgeMs: Math.max(...ages) } : {};
};

/** 同名对象带上的主键后缀（「名称（链接名）」）去掉，得到原名 */
const baseTitle = (t: string) => t.replace(/（[^（）]*）$/, "");
const isOid = (s: unknown) => typeof s === "string" && /^o[a-z2-7]{20}$/.test(s);

/** 维度筛选的值 → 允许的 key 集合（_oid、或标题 / 属性值，不分大小写） */
function filterValues(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.in)) return o.in.map(String);
    if (o.eq !== undefined) return [String(o.eq)];
  }
  return v === undefined || v === null ? [] : [String(v)];
}

/**
 * 单选属性的筛选值换成选项的值：大小写、空格、标点不同，或写的是选项的显示名（「Google Ads」→ google_ads）都认（门槛 A03）。
 * 对不上任何选项、或对上不止一个时原样返回。
 */
function optionValue(prop: PropertyDef | null | undefined, v: unknown): unknown {
  if (typeof v !== "string" || !prop?.options?.length || prop.options.some((o) => o.value === v)) return v;
  const n = normalizeText(v);
  const hits = prop.options.filter((o) => normalizeText(o.value) === n || (!!o.label && normalizeText(o.label) === n));
  return hits.length === 1 ? hits[0].value : v;
}

/** where 的一项条件（值 / 数组 / { eq, ne, in }）里的值按选项认 */
function optionWhere(prop: PropertyDef | undefined, cond: unknown): unknown {
  if (!prop?.options?.length) return cond;
  if (Array.isArray(cond)) return cond.map((x) => optionValue(prop, x));
  if (cond && typeof cond === "object") {
    const o = { ...(cond as Record<string, unknown>) };
    for (const k of ["eq", "ne"]) if (k in o) o[k] = optionValue(prop, o[k]);
    if (Array.isArray(o.in)) o.in = o.in.map((x) => optionValue(prop, x));
    return o;
  }
  return optionValue(prop, cond);
}

/** 取值列表的写法：值（显示名），显示名与值相同时只写一次 */
const valueWithLabel = (prop: PropertyDef | null | undefined, v: string) => {
  const label = prop?.options?.find((o) => o.value === v)?.label;
  return label && label !== v ? `${v}（${label}）` : v;
};

/** 度量所在类型在筛选里能用的一跳关系：全名、去掉场景前缀的短名都认 → 关系、方向、对端类型 */
function linksOf(rt: OntologyRuntime, t: RuntimeType): Map<string, { link: RuntimeLink; dir: "out" | "in"; peer: RuntimeType }> {
  const out = new Map<string, { link: RuntimeLink; dir: "out" | "in"; peer: RuntimeType }>();
  for (const l of rt.links.values()) {
    const dir = l.fromType === t.name ? "out" : l.toType === t.name ? "in" : null;
    const peer = dir ? rt.types.get(dir === "out" ? l.toType : l.fromType) : undefined;
    if (!dir || !peer) continue;
    for (const n of [l.name, local(l.name)]) if (!out.has(n)) out.set(n, { link: l, dir, peer });
  }
  return out;
}

const propTypes = (t: RuntimeType) => Object.fromEntries(t.properties.filter((p) => !p.retired).map((p) => [p.name, p.type]));

/**
 * 度量写得对不对（走查 11 严重 1：preview_metric 遇到不存在的属性、「关系 != null」这类筛选时悄悄返回 0）：
 * 属性要在度量所在的类型上；筛选只能用这个类型的属性和一跳关系（exists(link.关系)）。不对就 400 bad_measure，写明能用的写法。
 * 返回解析好的筛选（没有筛选时 null）。
 */
function checkMeasure(rt: OntologyRuntime, m: RuntimeMetric, x: RuntimeMeasure): Expr | null {
  const t = rt.types.get(x.onType)!;
  const props = t.properties.filter((p) => !p.retired);
  const what = { metric: m.def.title || m.name, measure: x.title || x.name, type: t.title || t.name, props: props.map((p) => p.name).join(", ") };
  if (x.property && !props.some((p) => p.name === x.property) && !(SYSTEM_PROPS as readonly string[]).includes(x.property))
    throw new ApiError(400, msg("「{metric}」的度量「{measure}」用了「{type}」上没有的属性「{prop}」（「{type}」的属性：{props}）。别的类型上的数，在那个类型上单独写度量；两个类型之间有关系时，分子、分母可以分别在两边"), {
      params: { ...what, prop: String(x.property).slice(0, 80) },
      code: "bad_measure",
    });
  if (!x.filter) return null;
  const links = linksOf(rt, t);
  const scope = { props: propTypes(t), links: Object.fromEntries([...links].map(([n, v]) => [n, propTypes(v.peer)])) };
  const issues: ExprIssue[] = lintExpr(x.filter, scope, "boolean");
  if (!issues.length) return parseExpr(x.filter);
  const reason = issues.map((i) => translate("zh", i.message, i.params)).join("；");
  const short = [...new Map([...links.values()].map((v) => [v.link.name, v])).values()];
  if (!short.length)
    throw new ApiError(400, msg("「{metric}」的度量「{measure}」的筛选条件「{filter}」用不了：{reason}。筛选只能用「{type}」的属性：{props}"), { params: { ...what, filter: x.filter.slice(0, 200), reason }, code: "bad_measure" });
  throw new ApiError(400, msg("「{metric}」的度量「{measure}」的筛选条件「{filter}」用不了：{reason}。筛选只能用「{type}」的属性（{props}）；要按「关联到了 / 没有关联到」另一类对象筛选，写 {links}"), {
    params: { ...what, filter: x.filter.slice(0, 200), reason, links: short.map((v) => `exists(link.${local(v.link.name)})、!exists(link.${local(v.link.name)})（${v.peer.title || v.peer.name}）`).join("；") },
    code: "bad_measure",
  });
}

/** 度量筛选里用到的一跳关系：每条记录的对端对象（只算真的存在的） */
async function filterLinkPeers(ctx: Context, rt: OntologyRuntime, t: RuntimeType, rows: Record<string, unknown>[], exprs: (Expr | null)[], signal?: AbortSignal): Promise<{ of: (oid: string, name: string) => Record<string, unknown>[]; truncated: boolean }> {
  const names = new Set(exprs.flatMap((e) => (e ? exprRefs(e).links : [])));
  const by = new Map<string, Map<string, Record<string, unknown>[]>>();
  let truncated = false;
  if (names.size && rows.length) {
    const links = linksOf(rt, t);
    for (const n of names) {
      const l = links.get(n);
      if (!l) continue;
      const r = await peerRecords(ctx, rt, l.link, rows, l.dir, { signal });
      truncated ||= r.truncated;
      by.set(n, r.peers);
    }
  }
  return { of: (oid, name) => by.get(name)?.get(oid) ?? [], truncated };
}

type BaseArgs = {
  filters: Record<string, unknown>;
  groupBy: string[];
  grain?: Grain;
  range: DateRange;
  tz: string;
  signal?: AbortSignal;
  groupsMax?: number;
  /** 取不到名字的对象标题按这个语言写 */
  locale?: Locale;
  /** 跨对象比率的分母一侧：维度可以是这个类型本身；没写 time 的度量不按期间切（是「现有多少」，例如该等级的全部会员） */
  crossSide?: boolean;
  /** 这些来源类型读同步的数据（syncPlan；S 按需同步） */
  stored?: Map<string, SyncedRead>;
  /** 取到行之后先过一遍（归因：给每条订单写上对上的广告活动的键，对不上的去掉） */
  enrich?: Map<string, (rows: Record<string, unknown>[]) => Record<string, unknown>[]>;
};

/**
 * 这次计算能不能让平台直接按整段日期汇总（复测 P2，live.ts LiveQuery.aggregate）：不按日期分组、不按时间属性筛、度量都是不带筛选的求和、
 * 度量都按类型自己的时间属性切期间（汇总后的行日期是那一块的第一天，仍落在期间里）。跨对象比率的分母一侧不用。
 */
function summable(rt: OntologyRuntime, t: RuntimeType, measures: RuntimeMeasure[], filters: Map<RuntimeMeasure, Expr | null>, a: BaseArgs, dimFilters: { dim: { kind: string; prop?: { name: string } | null } }[]): boolean {
  // 时间属性要是日期（带时刻的下推时两边各放宽一天，汇总行的日期会落在期间外）
  if (t.origin !== "source" || a.crossSide || !t.timeProperty || t.properties.find((p) => p.name === t.timeProperty)?.type !== "date") return false;
  const timeDim = (d: { kind: string; prop?: { name: string } | null } | null | undefined) => !d || d.kind === "date" || (d.kind === "prop" && d.prop?.name === t.timeProperty);
  if (a.groupBy.some((g) => timeDim(resolveDimension(rt, t.name, g) as never))) return false;
  if (dimFilters.some((f) => timeDim(f.dim))) return false;
  return measures.every((x) => x.agg === "sum" && !filters.get(x) && (x.time ?? t.timeProperty) === t.timeProperty);
}

/**
 * 字段按需（live.ts LiveQuery.fields）：度量都是带属性的求和时，给出这次可能用到的属性——度量的属性、度量筛选里的属性、
 * 筛选与分组里出现的每一段名字（宁多勿少）。有计数、去重计数、平均、最大最小时不给（字段少了平台可能少回全为 0 的行，计数会变），取全部字段。
 */
function neededFields(measures: RuntimeMeasure[], filters: Map<RuntimeMeasure, Expr | null>, where: Record<string, unknown>, a: BaseArgs): string[] | undefined {
  if (!measures.every((x) => x.agg === "sum" && x.property)) return undefined;
  const out = new Set<string>();
  for (const x of measures) {
    out.add(x.property!);
    const f = filters.get(x);
    if (f) for (const p of exprRefs(f).props) out.add(p);
  }
  for (const k of [...Object.keys(where), ...Object.keys(a.filters), ...a.groupBy]) for (const seg of k.split(".")) out.add(seg);
  return [...out];
}

/** 一个 simple / ratio 指标在一个期间上的结果 */
async function computeBase(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, a: BaseArgs): Promise<Computed> {
  const measures = [m.def.measure ?? m.def.numerator, m.def.type === "ratio" ? m.def.denominator : undefined].filter((x): x is string => !!x).map((n) => measureOf(rt, m, n)!);
  const t = rt.types.get(measures[0].onType)!;
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));
  // 度量写错（属性不存在、筛选写不对）要报错，不能悄悄算成 0（走查 11 严重 1）
  const filters = new Map<RuntimeMeasure, Expr | null>(measures.map((x) => [x, checkMeasure(rt, m, x)]));

  // 筛选：度量类型的属性 → where（live 下推）；其余是维度筛选
  const where: Record<string, unknown> = {};
  const dimFilters: { dim: Extract<Dim, { kind: "path" }> | Extract<Dim, { kind: "prop" }>; values: Set<string> }[] = [];
  /** 用户写的筛选（键 → 原值），一条都没对上时提示取值用 */
  const asked: { key: string; given: unknown; prop: PropertyDef | null; dim?: Extract<Dim, { kind: "path" }> | Extract<Dim, { kind: "prop" }> }[] = [];
  // 筛选键写成了属性的标题或同义词（「handle」→ 款式上的「商品链接名」product_handle）：认成那个属性，和实时取数的 where 一样（真实复测 r4 q4b）
  const alias = new Map<string, string>();
  for (const p of props.values()) for (const w of [p.title, ...(p.synonyms ?? [])]) if (w && !props.has(w) && !alias.has(w.toLowerCase())) alias.set(w.toLowerCase(), p.name);
  for (const [k0, v] of Object.entries(a.filters)) {
    const k = props.has(k0) || k0 === "_oid" || resolveDimension(rt, t.name, k0) ? k0 : (alias.get(k0.toLowerCase()) ?? k0);
    if (props.has(k) || k === "_oid") {
      where[k] = k === "_oid" ? v : optionWhere(props.get(k), v);
      if (k !== "_oid") asked.push({ key: k, given: v, prop: props.get(k) ?? null });
      continue;
    }
    const d = resolveDimension(rt, t.name, k);
    if (!d || d.kind === "date")
      throw new ApiError(400, msg("「{metric}」不能按「{dim}」筛选（可以按：{dims}，或「{type}」自己的属性）"), {
        params: { metric: m.def.title, dim: k.slice(0, 60), dims: (m.def.dimensions ?? []).filter((x) => x !== "date").join(", ") || "-", type: t.title || t.name },
        code: "bad_filter",
      });
    const dprop = d.kind === "path" || d.kind === "prop" ? d.prop : null;
    dimFilters.push({ dim: d as Extract<Dim, { kind: "path" }>, values: new Set(filterValues(v).map((x) => lower(String(optionValue(dprop, x))))) });
    asked.push({ key: k, given: v, prop: dprop, dim: d as Extract<Dim, { kind: "path" }> });
  }
  try {
    whereConditions(where);
  } catch (e) {
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_filter" });
    throw e;
  }

  // live：维度筛选是「外键 → 手动关联」时，先查关系、取中间对象的键，换成对度量类型的下推（少取很多行）
  const pushNotes: Note[] = [];
  let emptyByFilter = false;
  if (t.origin === "source")
    for (const f of dimFilters) {
      const d = f.dim;
      if (d.kind !== "path" || d.hops[0].link.basis !== "foreign_key" || d.hops.length > 2 || d.prop) continue;
      // 一跳外键、写的是对象的名称（「按商品名」）：先按名称查出对象、取它们的键再下推（同名的几件都算），不翻全店
      if (d.hops.length === 1 && [...f.values].every((v) => !isOid(v))) {
        const fk = d.hops[0].link;
        const target = rt.types.get(fk.toType);
        if (!target || target.origin !== "source" || f.values.size > 50) continue;
        try {
          // 名称不下推（平台的名称搜索按词匹配，可能漏）：整个类型取回来按名称对（商品一页 250 件；按引擎的条数上限取）
          const got = await fetchLive(ctx, rt, target.name, { signal: a.signal, engine: true });
          // 名称按不分大小写的完全相等认（filters 的值已转小写）
          const hits = got.rows.filter((o) => f.values.has(lower(String(o[target.titleProperty] ?? ""))));
          if (got.truncated || got.sources.some((x) => x.error)) continue;
          if (!hits.length) continue;
          fk.foreignKey!.from.forEach((fromProp, i) => {
            if (where[fromProp] !== undefined) return;
            const vals = [...new Set(hits.map((o) => o[fk.foreignKey!.to[i]]).filter((x) => x !== null && x !== undefined))];
            if (vals.length) where[fromProp] = { in: vals };
          });
        } catch (e) {
          if (a.signal?.aborted) throw e;
        }
        continue;
      }
      const ids = [...f.values].filter(isOid);
      if (!ids.length || ids.length !== f.values.size) continue;
      let mids = ids;
      if (d.hops.length === 2) {
        const h = d.hops[1];
        if (h.link.basis !== "manual") continue;
        const back = await linkedIds(ctx, h.link.name, ids, h.dir === "out" ? "in" : "out");
        mids = [...new Set([...back.values()].flat())];
      }
      if (!mids.length) {
        emptyByFilter = true;
        break;
      }
      if (mids.length > LIVE_STEP_MAX) continue;
      const fk = d.hops[0].link;
      const midType = fk.toType;
      // 一跳外键、外键指向对方的主键、这些对象的主键刚取到过（resolve_entity 选定的商品）：直接按主键下推，不再为确认对象先取一次
      const midPk = rt.types.get(midType)?.primaryKey ?? [];
      const known = d.hops.length === 1 && fk.foreignKey!.to.every((x) => midPk.includes(x)) ? keysOfOids(ctx.workspaceId, midType, mids) : null;
      if (known && known.length === new Set(mids).size) {
        fk.foreignKey!.from.forEach((fromProp, i) => {
          if (where[fromProp] !== undefined) return;
          const vals = [...new Set(known.map((k) => k[fk.foreignKey!.to[i]]).filter((x) => x !== null && x !== undefined))];
          if (vals.length) where[fromProp] = { in: vals };
        });
        continue;
      }
      const got = await objectsByIds(ctx, rt, midType, mids, { signal: a.signal });
      // 有对象没取到（某个平台出错、被截断）就不下推：下推会把取不到键的活动整个排除掉
      if (got.truncated || got.errors?.length || got.objects.size !== new Set(mids).size) continue;
      fk.foreignKey!.from.forEach((fromProp, i) => {
        if (where[fromProp] !== undefined) return;
        const vals = [...new Set([...got.objects.values()].map((o) => o[fk.foreignKey!.to[i]]).filter((x) => x !== null && x !== undefined))];
        if (vals.length) where[fromProp] = { in: vals };
      });
    }

  const fetched: Fetched = emptyByFilter
    ? { rows: [], mode: t.origin === "source" ? "live" : "stored", fetchedAt: Date.now(), truncated: false, platforms: [], warnings: pushNotes, errors: [] }
    : await fetchRows(ctx, rt, t, where, a.range, a.tz, a.signal, summable(rt, t, measures, filters, a, dimFilters), neededFields(measures, filters, where, a), a.stored?.get(t.name));
  const enrich = a.enrich?.get(t.name);
  if (enrich) fetched.rows = enrich(fetched.rows);

  // 维度取值
  const dims = a.groupBy.map((g) => resolveDimension(rt, t.name, g)!);
  const pathDims = [...new Map([...dims, ...dimFilters.map((f) => f.dim)].filter((d): d is Extract<Dim, { kind: "path" }> => d.kind === "path").map((d) => [d.name, d])).values()];
  const pathVals = new Map<string, Map<string, DimValue[]>>();
  // 按对象分组、筛选里又列明了是哪几个对象（filters 写了 _oid，或按主推记录 / 同名候选换成的）：范围内一条记录都没有的对象也给一行 0
  //（真实复测 r7 q4b：黑色、黑红没有缺货款，结果里没有它们的行，卡片只能写「—」，模型还把草稿那件的库存引用成了合计）。
  // 只在计数、求和这类「没有记录就是 0」的指标上补（比率、平均没有记录时没有值）；全店分组时不补
  const zeroFill = (() => {
    if (dims.length !== 1 || dims[0].kind !== "path" || dims[0].prop) return null;
    if (m.def.type !== "simple" || !measures.every((x) => x.agg === "sum" || x.agg === "count" || x.agg === "count_distinct")) return null;
    const f = dimFilters.find((x) => x.dim.name === dims[0].name);
    const ids = f ? [...f.values] : [];
    return ids.length && ids.length <= 200 && ids.every(isOid) ? { dim: dims[0].name, ids } : null;
  })();
  const zeroVals = new Map<string, DimValue>();
  let dimTruncated = false;
  for (const d of pathDims) {
    const { targets, truncated } = await pathTargets(ctx, rt, fetched.rows, d.hops, a.signal);
    dimTruncated ||= truncated;
    const ids = [...new Set([...[...targets.values()].flat(), ...(zeroFill?.dim === d.name ? zeroFill.ids : [])])];
    const keysById = new Map<string, Record<string, unknown>>();
    // 记录里自带的对端名字（每日花费行的 campaign_name，与 resolve.ts 的 profileOf 同一约定：「对端类型名_对端标题属性」）：
    // 按编号查对端取不到名字时用它，不写「未命名…」
    const namesById = new Map<string, string>();
    if (d.hops.length === 1 && d.hops[0].link.basis === "foreign_key") {
      const fk = d.hops[0].link;
      const nameProp = `${local(d.target.name)}_${d.target.titleProperty}`;
      const carried = t.properties.some((p) => !p.retired && p.name === nameProp);
      for (const r of fetched.rows) {
        const tid = targets.get(String(r._oid))?.[0];
        if (!tid) continue;
        keysById.set(tid, foreignKeyValues(fk, r));
        const name = carried ? r[nameProp] : undefined;
        if (typeof name === "string" && name.trim()) namesById.set(tid, name);
      }
    }
    // 只用来筛选（不按它分组）、筛选值都是对象编号：按编号比就够，不为取名称再请求一次对端（按商品问库存只发一次调用）
    const idsOnly = !d.prop && !dims.some((x) => x.name === d.name) && dimFilters.filter((f) => f.dim.name === d.name).every((f) => [...f.values].every(isOid));
    const tv = idsOnly ? { values: new Map(ids.map((id) => [id, { key: `o:${id}`, value: { id, title: id } } as DimValue])), truncated: false, failed: false } : await targetValues(ctx, rt, d, ids, keysById, a.signal, a.locale, namesById);
    if (tv.failed) fetched.warnings.push({ message: msg("「{dim}」的名称取不到，先用编号显示"), params: { dim: d.target.title || d.target.name } });
    const perRow = new Map<string, DimValue[]>();
    for (const [rowId, list] of targets) {
      const vals = list.map((id) => tv.values.get(id)!).filter(Boolean);
      // 按属性分组时，多个对端可能是同一个值：去重
      perRow.set(rowId, vals.length ? [...new Map(vals.map((v) => [v.key, v])).values()] : [unlinkedOf(d.target)]);
    }
    pathVals.set(d.name, perRow);
    if (zeroFill?.dim === d.name) for (const id of zeroFill.ids) if (tv.values.get(id)) zeroVals.set(id, tv.values.get(id)!);
  }

  const timeOf = (x: RuntimeMeasure) => x.time ?? (a.crossSide ? null : (t.timeProperty ?? null));
  const valuesOf = (d: Dim, row: Record<string, unknown>, x: RuntimeMeasure): DimValue[] => {
    if (d.kind === "date") {
      const tp = timeOf(x);
      const day = tp ? localDate(row[tp], a.tz) : null;
      const b = day ? bucketOf(day, a.grain ?? "day") : null;
      return [{ key: `d:${b ?? ""}`, value: b }];
    }
    if (d.kind === "prop") {
      const v = row[d.prop.name];
      return [{ key: `v:${v === null || v === undefined ? "" : String(v)}`, value: v === null || v === undefined ? null : String(v) }];
    }
    if (d.kind === "self") return [{ key: `o:${String(row._oid)}`, value: { id: String(row._oid), title: String(row[d.target.titleProperty] ?? row._oid) } }];
    return pathVals.get(d.name)?.get(String(row._oid)) ?? [unlinkedOf(d.target)];
  };
  const passesDimFilters = (row: Record<string, unknown>, x: RuntimeMeasure) =>
    dimFilters.every((f) =>
      valuesOf(f.dim, row, x).some((v) => {
        // 同名对象的名称后面带了主键（「…（boots-reginapro-black）」）：按原名筛也算
        if (v.value && typeof v.value === "object") return (v.value.id && f.values.has(lower(v.value.id))) || f.values.has(lower(v.value.title)) || f.values.has(lower(baseTitle(v.value.title)));
        return v.value !== null && f.values.has(lower(String(v.value)));
      }),
    );

  // 币种：金额类度量 + 类型有 currency 属性 → 每条记录自己的币种
  const currencyValued = measures.some((x) => x.property && props.get(x.property)?.type === "currency");
  const hasCurrencyProp = props.has("currency");
  const fixedCurrency = measures.map((x) => (x.property ? props.get(x.property)?.currency : undefined)).find(Boolean) ?? m.def.currency;
  const currencyOf = (row: Record<string, unknown>) => (hasCurrencyProp && row.currency ? String(row.currency).toUpperCase() : (fixedCurrency ?? ""));

  // 度量的筛选里用到的一跳关系（exists(link.member) = 关联到了会员）：先把每条记录的对端对象取好
  const linkPeers = await filterLinkPeers(ctx, rt, t, fetched.rows, [...filters.values()], a.signal);
  if (linkPeers.truncated) fetched.truncated = true;
  const included = (x: RuntimeMeasure, row: Record<string, unknown>) => {
    const tp = timeOf(x);
    if (tp) {
      const day = localDate(row[tp], a.tz);
      if (!day || !inRange(day, a.range)) return false;
    }
    const f = filters.get(x);
    if (f && !evalBool(f, { this: row, timezone: a.tz, link: (name) => linkPeers.of(String(row._oid), name) })) return false;
    return passesDimFilters(row, x);
  };

  // 先看用到哪些币种
  const currencies = new Set<string>();
  if (currencyValued) for (const row of fetched.rows) if (measures.some((x) => included(x, row))) currencies.add(currencyOf(row));
  const split = currencyValued && currencies.size > 1;

  // 分组累加：每个分组、每个度量一个累加器
  type G = { group: Record<string, GroupValue>; currency?: string; acc: Map<RuntimeMeasure, Acc> };
  const groups = new Map<string, G>();
  const totals = new Map<string, Map<RuntimeMeasure, Acc>>();
  let groupsCut = false;
  /** 按关系那头拆时对不上的记录（关系那头的类型 → 记录） */
  const lost = new Map<RuntimeType, Set<string>>();
  // 按名称这类属性分组、指标又能按对象本身分（「商品名称」与「商品」）：记下每组里有几个不同的对象——同名的几件被合成一行时要告诉模型
  //（真实复测 r5 q4b：按「商品名称」分组，同名的 7 件颜色合成了一行，模型以为只能拆到这一步，自己去加总款式明细）
  // 只看按「名称」分组：分组属性就是那类对象的名称（款式上的「商品名称」、或「商品.名称」）——按品类、按日期本来就该合并，不提醒
  const objDim = (() => {
    if (!dims.length || !dims.every((d) => d.kind === "date" || d.kind === "prop" || (d.kind === "path" && !!d.prop))) return undefined;
    const cand = (m.def.dimensions ?? []).map((n) => ({ n, r: resolveDimension(rt, t.name, n) })).find((x) => x.r?.kind === "path" && !x.r.prop && x.r.hops.length === 1 && x.r.hops[0].link.basis === "foreign_key" && x.r.hops[0].dir === "out");
    if (!cand) return undefined;
    const target = (cand.r as Extract<Dim, { kind: "path" }>).target;
    const nameTitle = target.properties.find((p) => p.name === target.titleProperty)?.title;
    const byName = dims.some((d) => (d.kind === "prop" && !!nameTitle && d.prop.title === nameTitle) || (d.kind === "path" && d.target.name === target.name && d.prop?.name === target.titleProperty));
    return byName ? cand : undefined;
  })();
  const objsOf = new Map<string, Set<string>>();
  for (const row of fetched.rows) {
    const cur = split ? currencyOf(row) : "";
    for (const x of measures) {
      if (!included(x, row)) continue;
      const tacc = totals.get(cur) ?? new Map<RuntimeMeasure, Acc>();
      totals.set(cur, tacc);
      add(tacc.get(x) ?? (tacc.set(x, newAcc()), tacc.get(x)!), x, row);
      if (!dims.length && !split) continue;
      // 维度值的组合（多值维度做笛卡尔积）
      let combos: { key: string; group: Record<string, GroupValue> }[] = [{ key: "", group: {} }];
      for (const d of dims) {
        const vs = valuesOf(d, row, x);
        if (d.kind === "path" && vs.length === 1 && vs[0].key === "\u0000unlinked") lost.set(d.target, (lost.get(d.target) ?? new Set()).add(String(row._oid)));
        combos = combos.flatMap((c) => vs.map((v) => ({ key: `${c.key}\u0001${v.key}`, group: { ...c.group, [d.name]: v.value } })));
      }
      for (const c of combos) {
        const key = `${cur}\u0002${c.key}`;
        let g = groups.get(key);
        if (!g) {
          if (groups.size >= (a.groupsMax ?? METRIC_GROUPS_MAX)) {
            groupsCut = true;
            continue;
          }
          g = { group: c.group, ...(split ? { currency: cur } : {}), acc: new Map() };
          groups.set(key, g);
        }
        add(g.acc.get(x) ?? (g.acc.set(x, newAcc()), g.acc.get(x)!), x, row);
        if (objDim) {
          const fk = JSON.stringify(foreignKeyValues((objDim.r as Extract<Dim, { kind: "path" }>).hops[0].link, row));
          objsOf.set(key, (objsOf.get(key) ?? new Set()).add(fk));
        }
      }
    }
  }
  // 筛选一条都没对上（门槛 A03：按平台筛「google」，实际是 google_ads）：写明不是数据为 0，列出这一维这段时间实际的取值
  const filterMisses: Note[] = [];
  if (!totals.size && asked.length) {
    const inPeriod = (row: Record<string, unknown>) =>
      measures.some((x) => {
        const tp = timeOf(x);
        const day = tp ? localDate(row[tp], a.tz) : null;
        return !tp || (!!day && inRange(day, a.range));
      });
    const rowsInPeriod = fetched.rows.filter(inPeriod);
    for (const f of asked) {
      const seen = new Map<string, string>(); // 比较用的小写值 → 显示
      if (f.dim)
        for (const row of rowsInPeriod)
          for (const v of valuesOf(f.dim, row, measures[0])) {
            if (v.value === null || v.value === undefined) continue;
            const s = typeof v.value === "object" ? String(v.value.title ?? v.value.id) : String(v.value);
            seen.set(lower(s), valueWithLabel(f.prop, s));
            // 对象维度按对象编号筛时，编号对上了就不是「写法不对」（度量的条件把记录都排除了，是真的 0）
            if (typeof v.value === "object" && v.value.id) seen.set(lower(String(v.value.id)), valueWithLabel(f.prop, s));
            if (typeof v.value === "object") seen.set(lower(baseTitle(String(v.value.title))), valueWithLabel(f.prop, s));
          }
      if (!seen.size) for (const o of f.prop?.options ?? []) seen.set(lower(o.value), valueWithLabel(f.prop, o.value));
      if (!seen.size) continue;
      // { ne }、{ gt } 这类条件 filterValues 取不出值，不提示
      const given = filterValues(f.given).map((x) => String(optionValue(f.prop, x)));
      if (!given.length || given.some((g) => seen.has(lower(g)))) continue;
      filterMisses.push({
        message: msg("按「{filter}」筛选「{given}」一条记录都没对上（是筛选值写法不对，不是数据为 0）。「{filter}」这段时间实际的取值：{values}。换成其中的值重算"),
        params: { filter: f.key.slice(0, 60), given: given.join("、").slice(0, 120), values: [...seen.values()].slice(0, 20).join("、") },
      });
    }
  }
  const valueOf = (acc: Map<RuntimeMeasure, Acc> | undefined): MetricTotal => {
    const num = result(acc?.get(measures[0]), measures[0]);
    if (m.def.type !== "ratio") return { value: num };
    const den = result(acc?.get(measures[1]), measures[1]);
    const r = ratio(num, den);
    // 每千次这类乘数（multiplier）：分子、分母照原样给，值乘上去
    return { value: r !== null && m.def.multiplier ? tidy(r * m.def.multiplier) : r, numerator: num, denominator: den };
  };
  // 列明的对象里一条记录都没有的：补一行 0（见 zeroFill）
  if (zeroFill && !split && !groupsCut)
    for (const dv of zeroVals.values()) {
      if (dv.value && typeof dv.value === "object" && dv.value.unlinked) continue;
      const key = `\u0002\u0001${dv.key}`;
      if (!groups.has(key)) groups.set(key, { group: { [zeroFill.dim]: dv.value }, acc: new Map() });
    }
  const rows: MetricRow[] = [...groups.entries()]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([, g]) => ({ group: g.group, ...valueOf(g.acc), ...(g.currency !== undefined ? { currency: g.currency } : {}) }));
  const warnings: Note[] = [...fetched.warnings, ...filterMisses];
  const idle = idleDenominator(m, measures, props, fetched.rows, included);
  if (idle) warnings.push(idle);
  // 按关系那头拆、有对不上的记录：写明那一组是「未关联到会员」，不是会员的属性为空（走查 11 一般 5）
  for (const [target, ids] of lost) {
    const name = target.title || target.name;
    warnings.push({ message: msg("有 {n} 条记录没有关联到「{target}」（对不上{target}名单），结果里单独列为「（未关联到{target}）」：它们不属于任何{target}，不是某个{target}的属性为空"), params: { n: ids.size, target: name } });
  }
  if (groupsCut) warnings.push({ message: msg("分组超过 {n} 个，只列出前 {n} 个；合计仍按全部记录算"), params: { n: a.groupsMax ?? METRIC_GROUPS_MAX } });
  if (objDim) {
    const merged = [...objsOf.entries()].filter(([, v]) => v.size > 1);
    if (merged.length) {
      const target = (objDim.r as Extract<Dim, { kind: "path" }>).target;
      const [k, ids] = merged.sort((x, y) => y[1].size - x[1].size)[0];
      const g = groups.get(k)?.group ?? {};
      const label = Object.values(g).map((v) => (v && typeof v === "object" ? String((v as { title?: unknown }).title ?? "") : String(v ?? ""))).filter(Boolean).join(" · ");
      const dimTitle = dims.filter((d) => d.kind !== "date").map((d) => dimensionTitle(rt, t.name, d.name)).join(" · ");
      warnings.push({
        message: msg("按「{dim}」分组把同名的几个{object}合成了一行（{rows} 行是这样，例如「{label}」里有 {n} 个{object}）：要逐个看（同名的不同款、各个颜色），改按「{objectDim}」分组（groupBy: [\"{objectDim}\"]），每个{object}一行"),
        params: { dim: dimTitle, object: target.title || target.name, rows: merged.length, label: label.slice(0, 80), n: ids.size, objectDim: objDim.n },
      });
    }
  }
  const out: Computed = {
    rows,
    total: { value: null },
    fetched: { ...fetched, truncated: fetched.truncated || dimTruncated, warnings },
  };
  if (split) {
    out.totals = [...totals.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([cur, acc]) => ({ ...valueOf(acc), currency: cur }));
    out.total = m.def.type === "ratio" ? { value: null, numerator: null, denominator: null } : { value: null };
    out.currencyWarning = { message: msg("数据里有多个币种（{currencies}），已按币种分行，没有跨币种合计"), params: { currencies: [...currencies].sort().join("、") } };
  } else {
    out.total = valueOf(totals.get(""));
    const only = [...currencies][0];
    if (currencyValued && only) {
      out.currency = only;
      if (m.def.currency && only !== m.def.currency.toUpperCase()) warnings.push({ message: msg("数据的币种是 {actual}，和指标的币种 {expected} 不同，没有换算"), params: { actual: only, expected: m.def.currency } });
    } else if (currencyValued && fixedCurrency) out.currency = fixedCurrency;
  }
  return out;
}

/**
 * 分母按人去重（count_distinct 会员号）、分子是某一列的合计（订单金额）：分母里有人这段时间这一列为空或 0（只有兑换、没下单），
 * 也被算进了分母——「有订单的会员人数」其实是「有任何记录的人数」（真实模型走查 12 N7：普通会员 687.17，应为 824.60）。
 * 返回提醒（写明多少个、怎么加 filter）；没有这种情况返回 null。
 */
function idleDenominator(m: RuntimeMetric, measures: RuntimeMeasure[], props: Map<string, PropertyDef>, rows: Record<string, unknown>[], included: (x: RuntimeMeasure, row: Record<string, unknown>) => boolean): Note | null {
  if (m.def.type !== "ratio" || measures.length !== 2) return null;
  const [nx, dx] = measures;
  if (dx.agg !== "count_distinct" || !dx.property || nx.agg !== "sum" || !nx.property) return null;
  const all = new Set<string>();
  const active = new Set<string>();
  for (const row of rows) {
    const key = row[dx.property];
    if (key === null || key === undefined || key === "") continue;
    const k = typeof key === "object" ? JSON.stringify(key) : String(key);
    if (included(dx, row)) all.add(k);
    const v = Number(row[nx.property]);
    if (included(nx, row) && Number.isFinite(v) && v !== 0) active.add(k);
  }
  const n = [...all].filter((k) => !active.has(k)).length;
  if (!n) return null;
  const title = (p: string) => props.get(p)?.title || p;
  return {
    message: msg("分母「{den}」按「{key}」去重的 {total} 个里，有 {n} 个这段时间「{num}」为空或 0（只有别的记录），也算进了分母。要只算有「{num}」的，给分母的度量写上 filter（例如 {filter}）再算"),
    params: { den: dx.title || dx.name, key: title(dx.property), total: all.size, n, num: title(nx.property), filter: `${nx.property} > 0` },
  };
}

/** 按组合键对齐两个结果（derived、上一期用） */
const groupKey = (g: Record<string, GroupValue>, currency?: string) =>
  JSON.stringify([currency ?? "", ...Object.keys(g).sort().map((k) => { const v = g[k]; return v && typeof v === "object" ? (v.id ?? v.title) : v; })]);

/**
 * 分子、分母在两个有关系相连的类型上的比率：两边各算一遍（分母一侧维度可以是类型本身、没写 time 的不按期间切），
 * 按同一个维度名的分组值对齐（对象按 _oid，属性按值）。分母那边有、分子没有的组，分子按 0 / 空算。
 */
/** 几部分的金额币种不同（或某一部分本身就有多个币种）：返回把结果改成「不给数 + 币种提醒」的函数；币种一致或没有币种返回 null */
function currencyClash(parts: Computed[]): ((m: RuntimeMetric, ...ps: Computed[]) => Computed) | null {
  const cur = new Set<string>();
  let multi = false;
  for (const p of parts) {
    if (p.totals) {
      multi = true;
      for (const t of p.totals) if (t.currency) cur.add(t.currency);
    } else if (p.currency) cur.add(p.currency);
  }
  if (!multi && cur.size <= 1) return null;
  return (m, ...ps) => ({
    rows: [],
    total: { value: null },
    currencyWarning: { message: msg("「{metric}」用到的金额币种不同（{currencies}），没有换算，不给比值"), params: { metric: m.def.title, currencies: [...cur].sort().join("、") } },
    fetched: {
      mode: ps.some((p) => p.fetched.mode === "live") ? "live" : "stored",
      ...(ps.some((p) => p.fetched.synced) ? { synced: true } : {}),
      truncated: ps.some((p) => p.fetched.truncated),
      platforms: [...new Set(ps.flatMap((p) => p.fetched.platforms))],
      warnings: ps.flatMap((p) => p.fetched.warnings),
      errors: ps.flatMap((p) => p.fetched.errors),
      asOf: ps.map((p) => p.fetched.asOf).find(Boolean),
      fetchedAt: Math.max(0, ...ps.map((p) => p.fetched.fetchedAt ?? 0)) || undefined,
    },
  });
}

async function computeCross(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, a: BaseArgs, o: { numArgs?: BaseArgs; denArgs?: BaseArgs } = {}): Promise<Computed> {
  const one = (measure: string): RuntimeMetric => ({ ...m, def: { ...m.def, type: "simple", measure, numerator: undefined, denominator: undefined, multiplier: undefined, attribution: undefined } });
  const num = await computeBase(ctx, rt, one(m.def.numerator!), o.numArgs ?? a);
  const den = await computeBase(ctx, rt, one(m.def.denominator!), o.denArgs ?? { ...a, crossSide: true });
  const numMeasure = measureOf(rt, m, m.def.numerator!)!;
  const empty = numMeasure.agg === "sum" || numMeasure.agg === "count" || numMeasure.agg === "count_distinct" ? 0 : null;
  // 分子分母在两个类型上、币种不同（店铺 CNY、广告账户 USD）：不换算、不给比值（代码复核 I6）
  const clash = currencyClash([num, den]);
  if (clash) return clash(m, num, den);
  const plain = (g: Record<string, GroupValue>) => groupKey(g);
  const denBy = new Map(den.rows.map((r) => [plain(r.group), r.value]));
  const value = (n: number | null, d: number | null): MetricTotal => {
    const r = ratio(n, d);
    return { value: r !== null && m.def.multiplier ? tidy(r * m.def.multiplier) : r, numerator: n, denominator: d };
  };
  const rows: MetricRow[] = num.rows.map((r) => ({ group: r.group, ...value(r.value, denBy.get(plain(r.group)) ?? null), ...(r.currency !== undefined ? { currency: r.currency } : {}) }));
  const seen = new Set(num.rows.map((r) => plain(r.group)));
  for (const r of den.rows) if (!seen.has(plain(r.group))) rows.push({ group: r.group, ...value(empty, r.value), ...(num.currency ? { currency: num.currency } : {}) });
  rows.sort((x, y) => (plain(x.group) < plain(y.group) ? -1 : plain(x.group) > plain(y.group) ? 1 : 0));
  const out: Computed = {
    rows,
    total: num.totals ? { value: null, numerator: null, denominator: den.total.value } : value(num.total.value, den.total.value),
    ...(num.totals ? { totals: num.totals.map((x) => ({ ...value(x.value, den.total.value), ...(x.currency ? { currency: x.currency } : {}) })) } : {}),
    ...(num.currency ? { currency: num.currency } : {}),
    ...(num.currencyWarning ? { currencyWarning: num.currencyWarning } : {}),
    fetched: {
      mode: num.fetched.mode === "live" || den.fetched.mode === "live" ? "live" : "stored",
      ...(num.fetched.synced || den.fetched.synced ? { synced: true } : {}),
      fetchedAt: Math.max(num.fetched.fetchedAt ?? 0, den.fetched.fetchedAt ?? 0) || undefined,
      ...oldestCache([num.fetched, den.fetched]),
      asOf: num.fetched.asOf ?? den.fetched.asOf,
      truncated: num.fetched.truncated || den.fetched.truncated,
      coverage: withGapDays((num.fetched.truncated ? num.fetched.coverage : den.fetched.truncated ? den.fetched.coverage : undefined) ?? num.fetched.coverage ?? den.fetched.coverage, [num.fetched.coverage, den.fetched.coverage]),
      platforms: [...new Set([...num.fetched.platforms, ...den.fetched.platforms])],
      warnings: [...num.fetched.warnings, ...den.fetched.warnings],
      errors: [...num.fetched.errors, ...den.fetched.errors],
    },
  };
  return out;
}

async function computeAny(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, a: BaseArgs, depth = 0): Promise<Computed> {
  if (m.def.attribution) {
    // 带归因的指标只按归因算；归因的运行时没装上（定义对不上、或派生指标里引用了它）就不算，不悄悄算成不归因的数
    const rt2 = attributionSpecs.has(rt) && rt.metrics.get(m.name) === m ? rt : attributionRuntime(rt, m);
    if (!rt2) unavailable(rt, m, ATTRIBUTION_REASON);
    return computeAttributed(ctx, rt2, m, a);
  }
  if (m.def.type === "ratio" && crossRatio(rt, m)) return computeCross(ctx, rt, m, a);
  if (m.def.type !== "derived") return computeBase(ctx, rt, m, a);
  if (depth > 3) unavailable(rt, m, MISSING_MEASURE_REASON);
  let expr: Expr;
  try {
    expr = parseExpr(m.def.expr ?? "");
  } catch {
    return unavailable(rt, m, MISSING_MEASURE_REASON);
  }
  const deps = depsOf(rt, m);
  const parts = await Promise.all(deps.map((d) => computeAny(ctx, rt, d, a, depth + 1)));
  // 派生指标跨了两个币种（扣退款净销售额 CNY ÷ 花费 USD）：不给数
  const clash = parts.length > 1 && m.def.format !== "currency" ? currencyClash(parts) : null;
  if (clash) return clash(m, ...parts);
  const localName = (d: RuntimeMetric) => (d.scope === "core" ? d.name : d.name.slice(d.scope.length + 1));
  const evalWith = (vals: (number | null)[]) => {
    const env: Record<string, unknown> = {};
    deps.forEach((d, i) => {
      env[localName(d)] = vals[i];
      env[d.name] = vals[i];
    });
    const v = evalExpr(expr, { this: env });
    return typeof v === "number" && Number.isFinite(v) ? tidy(v) : null;
  };
  const keys = new Map<string, { group: Record<string, GroupValue>; currency?: string }>();
  for (const p of parts) for (const r of p.rows) keys.set(groupKey(r.group, r.currency), { group: r.group, currency: r.currency });
  const rows: MetricRow[] = [...keys.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([k, g]) => ({
    group: g.group,
    value: evalWith(parts.map((p) => p.rows.find((r) => groupKey(r.group, r.currency) === k)?.value ?? null)),
    ...(g.currency ? { currency: g.currency } : {}),
  }));
  const split = parts.some((p) => p.totals);
  const fetched = {
    mode: parts.some((p) => p.fetched.mode === "live") ? ("live" as const) : ("stored" as const),
    ...(parts.some((p) => p.fetched.synced) ? { synced: true } : {}),
    fetchedAt: Math.max(0, ...parts.map((p) => p.fetched.fetchedAt ?? 0)) || undefined,
    ...oldestCache(parts.map((p) => p.fetched)),
    asOf: parts.map((p) => p.fetched.asOf).find(Boolean),
    truncated: parts.some((p) => p.fetched.truncated),
    coverage: withGapDays(parts.map((p) => p.fetched.coverage).find((c) => c && c.ratio !== 1), parts.map((p) => p.fetched.coverage)),
    platforms: [...new Set(parts.flatMap((p) => p.fetched.platforms))],
    warnings: parts.flatMap((p) => p.fetched.warnings),
    errors: parts.flatMap((p) => p.fetched.errors),
  };
  // 金额类的派生（净销售额 − 退款）：各部分是同一个币种时结果也带上它（再往上一层派生、跨类型时好比对币种）
  const curs = new Set(parts.map((p) => p.currency).filter((x): x is string => !!x));
  return {
    rows,
    total: split ? { value: null } : { value: evalWith(parts.map((p) => p.total.value)) },
    ...(split ? { currencyWarning: parts.find((p) => p.currencyWarning)!.currencyWarning } : {}),
    ...(!split && m.def.format === "currency" && curs.size === 1 ? { currency: [...curs][0] } : {}),
    fetched,
  };
}

// ---------------------------------------------------------------- 入口

/**
 * 算一个指标。period 是 { from, to }（YYYY-MM-DD，含两端，按指标时区）或预设（last_7_days…）；groupBy 只能用指标声明的维度；
 * grain 给了就按 date 分桶（自动加进 groupBy）。暂不可算的指标抛 400 metric_unavailable。
 */
const CONTEXT_FILTER_NOTE = msg("按「{record}」换成按{type}「{title}」筛");

/**
 * 筛选写的是「主推」类背景记录（{ monthly_featured: <记录 _oid> }，或写 true / 「本月」表示今天还在生效的）：
 * 换成按记录关联的对象筛（{ product: <商品 _oid> }），不报「不能按 monthly_featured 筛选」。没有可换的返回 null
 */
export async function contextFilters(
  ctx: Context,
  rt: OntologyRuntime,
  onType: string,
  filters: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ filters: Record<string, unknown>; notes: Note[]; /** 换成了哪条记录关联的哪几个对象（只给界面的「我替你做了这些选择」） */ featured?: { record: TrustRecord; picked: TrustObject[] } } | null> {
  const { featuredObjects, featuredTypes } = await import("./context/retrieve.ts");
  const { detailOf } = await import("./resolve.ts");
  const { objectFacts } = await import("./trust.ts");
  const fts = featuredTypes(rt);
  if (!fts.length) return null;
  let out: Record<string, unknown> | null = null;
  const notes: Note[] = [];
  let featured: { record: TrustRecord; picked: TrustObject[] } | undefined;
  for (const [k, v] of Object.entries(filters)) {
    if (resolveDimension(rt, onType, k) || rt.types.get(onType)?.properties.some((p) => p.name === k)) continue;
    const ft = fts.find((t) => t.name === k || t.title === k || (t.synonyms ?? []).includes(k));
    if (!ft) continue;
    const recordOids = filterValues(v).map(String).filter(isOid);
    const objs = await featuredObjects(ctx, rt, { contextType: ft.name, ...(recordOids.length ? { recordOids } : {}), signal });
    for (const target of [...new Set(objs.map((x) => x.type))]) {
      const d = resolveDimension(rt, onType, target);
      if (!d || d.kind !== "path") continue;
      const hits = objs.filter((x) => x.type === target);
      out = { ...(out ?? filters) };
      delete out[k];
      const ids = hits.map((x) => String(x.row._oid));
      out[target] = ids.length === 1 ? ids[0] : ids;
      const tt = rt.types.get(target)!;
      notes.push({ message: CONTEXT_FILTER_NOTE, params: { record: hits[0].cite, type: tt.title || tt.name, title: hits.map((x) => String(x.row[tt.titleProperty] ?? x.row._key ?? "")).join("、") } });
      featured ??= {
        record: hits[0].parts,
        picked: hits.map((x) => {
          const detail = detailOf(tt, x.row);
          return { oid: String(x.row._oid), title: String(x.row[tt.titleProperty] ?? x.row._key ?? ""), type: tt.name, detail, ...objectFacts(tt, detail) };
        }),
      };
      break;
    }
  }
  return out ? { filters: out, notes, ...(featured ? { featured } : {}) } : null;
}

/** 几次取数的按天缺口合起来（分子、分母分开取时任一边只取到一部分，那一天就不完整） */
function withGapDays(c: LiveCoverage | undefined, all: (LiveCoverage | undefined)[]): LiveCoverage | undefined {
  if (!c) return c;
  const partial = [...new Set(all.flatMap((x) => x?.partialDays ?? []))].sort();
  const missing = [...new Set(all.flatMap((x) => x?.missingDays ?? []))].filter((d) => !partial.includes(d)).sort();
  if (!partial.length && !missing.length) return c;
  return { ...c, ...(partial.length ? { partialDays: partial } : {}), ...(missing.length ? { missingDays: missing } : {}) };
}

/**
 * 截断时按天（按周 / 月）的结果里，含「只取到一部分」或「没取到」日期的行不给数（value、分子、分母为 null）、标 incomplete——
 * 真实复测 2026-10-16：9/18 只取到一部分，花费 8,566（实际 12,179）、ROAS 1.84（实际 2.02）当成了完整的一天
 */
/**
 * 只算取全的日子的合计（见 MetricResult.completeTotal）：按日期分组、有行标了 incomplete 时才给。求和、计数类把取全那几行的值加起来；
 * 比率把取全那几行的分子、分母各自加起来再相除（乘数照旧）；别的（平均、派生、多币种）不给
 */
export function completeTotalOf(rt: OntologyRuntime, m: RuntimeMetric, rows: MetricRow[], groupBy: string[], multiCurrency: boolean): (MetricTotal & { days: number }) | undefined {
  if (!groupBy.includes("date") || multiCurrency || !rows.some((r) => r.incomplete)) return undefined;
  const ok = rows.filter((r) => !r.incomplete);
  if (!ok.length) return undefined;
  const days = new Set(ok.map((r) => String(typeof r.group.date === "object" && r.group.date ? (r.group.date as { id?: unknown }).id : r.group.date))).size;
  if (m.def.type === "ratio") {
    if (ok.some((r) => typeof r.numerator !== "number" || typeof r.denominator !== "number")) return undefined;
    const num = tidy(ok.reduce((a, r) => a + (r.numerator as number), 0));
    const den = tidy(ok.reduce((a, r) => a + (r.denominator as number), 0));
    const v = den ? num / den : null;
    return { value: v !== null && m.def.multiplier ? tidy(v * m.def.multiplier) : v === null ? null : tidy(v), numerator: num, denominator: den, days };
  }
  if (m.def.type !== "simple" || !["sum", "count"].includes(String(measureOf(rt, m, m.def.measure ?? "")?.agg ?? "")) || ok.some((r) => typeof r.value !== "number")) return undefined;
  return { value: tidy(ok.reduce((a, r) => a + (r.value as number), 0)), days };
}

function markIncompleteRows(rows: MetricRow[], groupBy: string[], grain: Grain | undefined, c: LiveCoverage | undefined): void {
  if (!c || !groupBy.includes("date") || (!c.partialDays?.length && !c.missingDays?.length)) return;
  const g = grain ?? "day";
  const partial = new Set((c.partialDays ?? []).map((d) => bucketOf(d, g)));
  const missing = new Set((c.missingDays ?? []).map((d) => bucketOf(d, g)));
  for (const r of rows) {
    const v = r.group.date;
    const b = typeof v === "string" ? v : v && typeof v === "object" ? String((v as { id?: string }).id ?? "") : "";
    const kind = partial.has(b) ? "partial" : missing.has(b) ? "missing" : null;
    if (!kind) continue;
    r.incomplete = kind;
    r.value = null;
    if (r.numerator !== undefined) r.numerator = null;
    if (r.denominator !== undefined) r.denominator = null;
    if (r.change !== undefined) r.change = null;
  }
}

export async function computeMetric(ctx: Context, rt: OntologyRuntime, input: MetricInput): Promise<MetricResult> {
  const m = findMetric(rt, input.metric);
  // 带归因：这次计算用加了「订单 → 广告活动」关系的运行时（attributionRuntime）
  if (m.def.attribution) {
    const rt2 = attributionRuntime(rt, m);
    if (!rt2) unavailable(rt, m, ATTRIBUTION_REASON);
    rt = rt2;
  }
  const def = m.def;
  const tz = def.timezone || rt.settings.timezone || "UTC";
  let range: DateRange;
  try {
    range = resolvePeriod(input.period, tz, Date.now(), { weekStart: rt.settings.weekStart });
  } catch (e) {
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_period" });
    throw e;
  }
  // 要先同步的指标：同步了才放行；长期间读同步数据（S 按需同步）
  const plan = await syncPlan(ctx, rt, m, range);
  assertAvailable(rt, m, plan.ok && syncNeeds(rt, m).length > 0);
  // 同步数据还没覆盖整段：只算所有要用的类型都覆盖到的那段（不拿一年的花费去除几天的订单）；这段时间一天都还没同步到就是还不能算
  if (plan.partial) {
    if (plan.partial.coveredFrom > (plan.partial.through ?? range.to)) unavailable(rt, m, STORAGE_REASON, { message: SYNC_PENDING, details: { sync: { types: plan.partial.types.map((title) => ({ title, status: plan.partial!.status })) } } });
    range = { from: plan.partial.coveredFrom, to: plan.partial.through ?? range.to };
  }
  const base = baseMeasures(rt, m)[0]!;
  // 分组名按统一规则认（全名、短名、自己的属性都行），换成指标声明里的写法（走查 12 N6）
  const declaredDims = [...(def.dimensions ?? []), "date"];
  // 也认维度的标题（「双 11 广告活动 · 平台」「平台」）：模型照工具结果里的 dimensionTitles 写标题时不再整轮报错（门槛 A03 / B01）
  const titleKey = (s: string) => normalizeText(s);
  const byTitle = (g: string) => {
    const n = titleKey(g);
    const hits = declaredDims.filter((d) => {
      const t = dimensionTitle(rt, base.onType, d);
      return titleKey(t) === n || titleKey(t.split(" · ").pop() ?? "") === n;
    });
    return hits.length === 1 ? hits[0] : null;
  };
  // 声明过的维度本身（含同一个东西的别的写法）优先；写的是对象的标识（链接名、编号）时按那个对象分组（「product.handle」也是），见 objectDimensionOf
  const dimOf = (g: string) => {
    const d = declaredDimension(rt, base.onType, declaredDims, g);
    if (d && declaredDims.includes(d)) return d;
    return objectDimensionOf(rt, base.onType, def.dimensions ?? [], g) ?? d ?? byTitle(g) ?? g;
  };
  const groupBy = [...new Set((input.groupBy ?? []).map(dimOf))];
  if (input.grain && !groupBy.includes("date")) groupBy.push("date");
  let grain = groupBy.includes("date") ? (input.grain ?? "day") : undefined;
  if (grain && def.grains?.length && !def.grains.includes(grain)) throw new ApiError(400, msg("「{metric}」不能按「{grain}」分桶（可以按：{grains}）"), { params: { metric: def.title, grain, grains: def.grains.join(", ") }, code: "bad_grain" });
  // 回填中、问的是按月 / 周、已同步的不到两个整段：先按细一级给（不然只剩一两个点、看不出走势），结果写明（S 按需同步）
  if (plan.partial && (grain === "month" || grain === "week")) {
    const finer = ((grain === "month" ? ["week", "day"] : ["day"]) as Grain[]).find((g) => !def.grains?.length || def.grains.includes(g));
    if (finer && rangeDays(range) < (grain === "month" ? 62 : 14)) {
      plan.partial = { ...plan.partial, grainFrom: grain };
      grain = finer;
    }
  }
  const cross = crossRatio(rt, m);
  // 跨对象比率：分组、筛选都要两边对得齐（分母一侧可以按类型本身）
  const aligned = (g: string) => !cross || !!resolveDimension(rt, cross[1].onType, g, { self: true });
  for (const g of groupBy) {
    // 声明了「campaign」也就能按「campaign.属性」分
    const dimsOk = def.dimensions ?? [];
    const declared = dimsOk.includes(g) || (g.includes(".") && dimsOk.includes(g.slice(0, g.lastIndexOf("."))));
    if (!declared || !resolveDimension(rt, base.onType, g))
      throw new ApiError(400, msg("「{metric}」不能按「{dim}」分组（可以按：{dims}）"), { params: { metric: def.title, dim: g.slice(0, 60), dims: (def.dimensions ?? []).map((d) => dimensionGuide(rt, base.onType, d)).join(", ") }, code: "bad_group_by" });
    if (!aligned(g)) throw crossDimError(rt, m, cross!, g, "group");
  }
  // 筛选写的是主推记录：换成按它关联的商品筛
  const ctxSwap = input.filters ? await contextFilters(ctx, rt, base.onType, input.filters, input.signal) : null;
  if (ctxSwap) input = { ...input, filters: ctxSwap.filters };
  if (ctxSwap?.featured && input.trace) input.trace.featured = ctxSwap.featured;
  if (input.trace) input.trace.filters = input.filters;
  if (cross)
    for (const k of Object.keys(input.filters ?? {}))
      if (k !== "segment" && (k === "_oid" || !resolveDimension(rt, base.onType, k) || !aligned(k))) throw crossDimError(rt, m, cross, k, "filter");
  const seg = input.filters && typeof input.filters.segment === "string" ? await segmentFilter(ctx, rt, m, input.filters.segment, input.signal) : null;
  const filters = seg ? seg.filters(input.filters!) : (input.filters ?? {});
  const locale = input.locale ?? "zh";
  const args = { filters, groupBy, grain, range, tz, signal: input.signal, locale, ...(input.groupsMax ? { groupsMax: input.groupsMax } : {}), ...(plan.stored.size ? { stored: plan.stored } : {}) };
  // 和上一期比：两段同时取（r14 验收前复测「上个月转化」每个指标两段先后取，订单数 60 + 60 秒）。来源按查询成本限流（Shopify 一路一路取）时
  // 两段同时取只会互相抢额度、各自取到的更少，照旧先后取。这一期出错时上一期的取数跟着停
  const prevRange = input.compare === "previous_period" ? comparePeriod(input.period, range) : null;
  // 上一期另看同步覆盖（代码复核 C2）：没同步到的那段能实时算的照旧实时取，要同步的指标没覆盖全就不比（上一期标不完整）
  let prevMissing = false;
  let prevStored: Map<string, SyncedRead> | undefined;
  if (prevRange) {
    try {
      const pp = await syncPlan(ctx, rt, m, prevRange);
      if (syncNeeds(rt, m).length && pp.partial) prevMissing = true;
      if (pp.stored.size) prevStored = pp.stored;
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "metric_unavailable")) throw e;
      prevMissing = true;
    }
  }
  const { stored: _now, ...rest } = args as typeof args & { stored?: Map<string, SyncedRead> };
  const prevArgs = prevRange ? { ...rest, range: prevRange, ...(prevStored ? { stored: prevStored } : {}) } : null;
  const missingPrev: Computed = { rows: [], total: { value: null }, fetched: { mode: "stored", truncated: true, platforms: [], warnings: [], errors: [] } };
  let prevRun: { ac: AbortController; p: Promise<Computed> } | null = null;
  if (prevArgs && !prevMissing && !metricCostLimited(rt, m)) {
    const ac = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, ac.signal]) : ac.signal;
    const p = computeAny(ctx, rt, m, { ...prevArgs, signal });
    p.catch(() => undefined);
    prevRun = { ac, p };
  }
  let now: Computed;
  try {
    now = await computeAny(ctx, rt, m, args);
  } catch (e) {
    prevRun?.ac.abort(e);
    throw e;
  }
  if (now.fetched.truncated) markIncompleteRows(now.rows, groupBy, grain, now.fetched.coverage);
  const completeTotal = completeTotalOf(rt, m, now.rows, groupBy, !!now.totals);
  const f = now.fetched;
  const provenance: MetricProvenance = {
    title: def.title,
    perspective: def.perspective,
    version: def.version ?? 1,
    scope: m.scope,
    ...(m.scenarioTitle ? { scenarioTitle: m.scenarioTitle } : {}),
    ...(def.variantLabel ? { variantLabel: def.variantLabel } : {}),
    mode: f.mode,
    ...(f.mode === "stored" ? { asOf: f.asOf } : { fetchedAt: f.fetchedAt }),
    platforms: f.platforms,
    ...(f.mode === "stored" && f.synced ? { synced: true as const } : {}),
    ...(() => {
      const parts = metricParts(rt, m);
      return parts ? { parts } : {};
    })(),
    ...(seg ? { segment: seg.provenance } : {}),
    // 先答后建：公共本体的指标、口径还是没确认的默认口径
    ...(m.scope === "core" && rt.core && rt.settings.defaultBasis?.state === "default" ? { defaultBasis: true as const } : {}),
  };
  // 时限导致的截断、有块没取到换成下面带覆盖率的说法（多个取数各报一次的也只留一条）
  const reason = f.truncated ? f.coverage?.reason : undefined;
  const warnings = f.warnings.filter((w) => !(reason === "deadline" && w.message === LIVE_SLOW_WARNING) && !(reason === "partial" && LIVE_PARTIAL_WARNINGS.includes(w.message)));
  // 合计类（求和、计数）取不全是偏小；比率、平均不一定
  const summableMetric = def.type === "simple" && ["sum", "count"].includes(String(measureOf(rt, m, def.measure ?? "")?.agg ?? "sum"));
  if (seg?.truncated)
    warnings.push(
      summableMetric
        ? { message: msg("分群「{segment}」只看了花费最高的 500 个对象，结果可能偏小"), params: { segment: seg.provenance.title } }
        : { message: msg("分群「{segment}」只看了花费最高的 500 个对象，比率只按看了的这些算，可能和全量有出入"), params: { segment: seg.provenance.title } },
    );
  if (ctxSwap) warnings.push(...ctxSwap.notes);
  // 比率：平台报的「有几天没取到，数字偏小」也换成比率的说法（平台名照旧）
  if (!summableMetric)
    for (const [i, w] of warnings.entries())
      if (LIVE_PARTIAL_WARNINGS.includes(w.message)) warnings[i] = ratioPartialWarning(w);
  if (f.truncated) warnings.unshift(truncationWarning(f.coverage, { summable: summableMetric }));
  // 同步数据还没覆盖整段（回填中）：提醒写在最前面；按月 / 周分桶时只覆盖了一部分的那一桶不给数
  if (plan.stale) warnings.unshift(plan.stale);
  if (plan.partial) {
    warnings.unshift(syncWarning(plan.partial));
    if (grain && grain !== "day" && bucketOf(addDays(plan.partial.coveredFrom, -1), grain) === bucketOf(plan.partial.coveredFrom, grain))
      markIncompleteRows(now.rows, groupBy, grain, { rows: 0, ratio: null, partialDays: [plan.partial.coveredFrom] });
  }
  const out: MetricResult = {
    metric: { name: m.name, version: def.version ?? 1, title: def.title, summary: def.description, perspective: def.perspective, scope: m.scope, ...(m.scenarioTitle ? { scenarioTitle: m.scenarioTitle } : {}), ...(def.variantLabel ? { variantLabel: def.variantLabel } : {}), format: def.format, type: def.type },
    ontology: { id: m.ontologyId, v: m.v },
    definitionHash: m.definitionHash,
    mode: f.mode,
    ...(f.mode === "stored" ? { asOf: f.asOf } : { fetchedAt: f.fetchedAt }),
    period: range,
    timezone: tz,
    ...(grain ? { grain } : {}),
    groupBy,
    ...(groupBy.length ? { groupByTitles: Object.fromEntries(groupBy.map((g) => [g, dimensionTitle(rt, base.onType, g)])) } : {}),
    sources: f.platforms,
    sourceLabel: f.mode === "live" ? liveSourceLabel(f.platforms, locale) : metricSourceLabel(provenance, locale).split(" · ").pop()!,
    provenance,
    truncated: f.truncated,
    ...(f.coverage && f.truncated ? { coverage: f.coverage } : {}),
    rows: now.rows,
    total: now.total,
    ...(completeTotal ? { completeTotal } : {}),
    ...(now.totals ? { totals: now.totals } : {}),
    ...(now.currency ? { currency: now.currency } : {}),
    ...(now.currencyWarning ? { currencyWarning: now.currencyWarning } : {}),
    warnings,
    ...(f.errors.length ? { sourceErrors: f.errors } : {}),
    ...(f.mode === "live" && f.cacheAgeMs !== undefined ? { dataAgeSeconds: Math.round(f.cacheAgeMs / 1000) } : {}),
    ...(plan.partial ? { sync: plan.partial } : {}),
    ...(now.attribution ? { attribution: now.attribution } : {}),
  };
  if (prevRange) {
    const prev = prevMissing ? missingPrev : prevRun ? await prevRun.p : await computeAny(ctx, rt, m, prevArgs!);
    comparePrevious(out, prev, { groupBy, grain, range, prevRange });
  } else if (input.compare === "counterpart" && def.counterpart) {
    const cp = rt.metrics.get(def.counterpart) ?? (m.scope !== "core" ? rt.metrics.get(scopedName("scenario", m.scope, def.counterpart)) : undefined) ?? findCoreMetric(rt, def.counterpart);
    if (cp) {
      const head = { name: cp.name, title: cp.def.title, perspective: cp.def.perspective, version: cp.def.version ?? 1 };
      try {
        assertAvailable(rt, cp);
        const c = await computeAny(ctx, rt, cp, args);
        out.counterpart = { ...head, total: c.total, ...(c.totals ? { totals: c.totals } : {}), rows: c.rows };
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== "metric_unavailable") throw e;
        out.counterpart = { ...head, unavailable: { message: e.source, params: e.params } };
      }
    }
  }
  return out;
}

export type { MetricProvenance };

/**
 * 和上一期比（compare: previous_period）：每行配上一期，整期给差值与涨跌。
 * 按天时第 i 天对上一期的第 i 天（上周一对上上周一；r14：模型自己换算上上周的日期、逐行口算涨跌，算错、说反）；按周 / 月分桶的不配。
 * 任一期没取全（真实复测 r15 tw1：上上周的取数到时限停下，周六只取到一部分、周日没取到，整周合计少了约 15,000，正文照 direction 写
 * 「上周花费更高」）：整期不给 change / diff / direction（previous.incomplete）；上一期只取到一部分 / 没取到的那几天，这一行的 previous
 * 为 null、标 previousIncomplete，不给涨跌；截断却说不出是哪几天时每行都不给涨跌。
 */
export function comparePrevious(
  out: Pick<MetricResult, "rows" | "total" | "totals" | "truncated" | "coverage" | "previous">,
  prev: Pick<Computed, "rows" | "total" | "totals"> & { fetched: Pick<Computed["fetched"], "truncated" | "coverage"> },
  o: { groupBy: string[]; grain?: Grain; range: DateRange; prevRange: DateRange },
): void {
  const daily = o.grain === "day";
  const lag = daily ? rangeDays({ from: o.prevRange.from, to: o.range.from }) - 1 : 0;
  const keyOf = (g: Record<string, GroupValue>, currency: string | undefined, shift: number) =>
    groupKey(shift && typeof g.date === "string" ? { ...g, date: addDays(g.date, shift) } : g, currency);
  const byKey = new Map(prev.rows.map((r) => [keyOf(r.group, r.currency, lag), r.value]));
  const cut = prev.fetched.truncated;
  const c = cut ? prev.fetched.coverage : undefined;
  const partial = new Set(c?.partialDays ?? []);
  const missing = new Set(c?.missingDays ?? []);
  // 按天的行看对位那天缺没缺；不按天的行（按活动、渠道）每行都含缺的那几天。截断了却没有按天的缺口（按页数 / 条数上限停下）：
  // 哪一行受影响说不清。这两种每行都不给涨跌；这一期没取全时同理（按天的、缺了的那几天本来就没有值）
  const dayGaps = daily && (partial.size > 0 || missing.size > 0);
  const nowDayGaps = daily && !!(out.coverage?.partialDays?.length || out.coverage?.missingDays?.length);
  const allRows = (cut && !dayGaps) || (out.truncated && !nowDayGaps);
  if (!o.groupBy.includes("date") || daily)
    for (const r of out.rows) {
      const previousDate = daily && typeof r.group.date === "string" ? addDays(r.group.date, -lag) : undefined;
      if (previousDate) r.previousDate = previousDate;
      // 上一期对位的那天只取到一部分 / 没取到：这一格不给数（和这一期没取全的日子同一个处理）
      const own = previousDate && partial.has(previousDate) ? "partial" : previousDate && missing.has(previousDate) ? "missing" : null;
      const p = own ? null : (byKey.get(keyOf(r.group, r.currency, 0)) ?? null);
      r.previous = p;
      if (own) r.previousIncomplete = own;
      else if (cut && !dayGaps) r.previousIncomplete = "partial";
      if (own || allRows) r.change = null;
      else Object.assign(r, versus(r.value, p));
    }
  const incomplete = cut || out.truncated;
  out.previous = {
    period: o.prevRange,
    total: prev.total,
    ...(prev.totals ? { totals: prev.totals } : {}),
    truncated: cut,
    ...(c && cut ? { coverage: c } : {}),
    ...(incomplete ? { incomplete: true as const } : prev.totals || out.totals ? {} : versus(out.total.value, prev.total.value ?? null)),
  };
}

/** 跨对象比率按某个维度对不齐：写明分子、分母各在哪个类型上，能用哪些维度 */
function crossDimError(rt: OntologyRuntime, m: RuntimeMetric, cross: [RuntimeMeasure, RuntimeMeasure], dim: string, how: "group" | "filter"): ApiError {
  const [num, den] = cross;
  const ok = (m.def.dimensions ?? []).filter((d) => d !== "date" && resolveDimension(rt, num.onType, d) && resolveDimension(rt, den.onType, d, { self: true }));
  const title = (n: string) => rt.types.get(n)?.title || n;
  return new ApiError(400, how === "group" ? msg("「{metric}」的分子在「{num}」上、分母在「{den}」上，按「{dim}」两边对不齐（可以按：{dims}）") : msg("「{metric}」的分子在「{num}」上、分母在「{den}」上，只能按两边都有的维度筛选，「{dim}」不行（可以按：{dims}）"), {
    params: { metric: m.def.title, num: title(num.onType), den: title(den.onType), dim: dim.slice(0, 60), dims: ok.join(", ") || "-" },
    code: how === "group" ? "bad_group_by" : "bad_filter",
  });
}

/** filters.segment → 换成对分群类型的维度筛选（{ <类型>: { in: [_oid…] } }；类型就是度量所在的类型时筛 _oid） */
async function segmentFilter(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, name: string, signal?: AbortSignal) {
  const { findSegment, segmentMembers } = await import("./segments.ts");
  const seg = findSegment(rt, name);
  const base = baseMeasures(rt, m)[0];
  const own = base?.onType === seg.on;
  if (!own && !(m.def.dimensions ?? []).includes(seg.on) && !(m.def.dimensions ?? []).some((d) => rt.types.get(seg.on)?.name.endsWith(`.${d}`)))
    throw new ApiError(400, msg("「{metric}」不能按分群「{segment}」筛选：指标不能按「{type}」分组"), { params: { metric: m.def.title, segment: seg.def.title, type: rt.types.get(seg.on)?.title ?? seg.on }, code: "bad_filter" });
  const r = await segmentMembers(ctx, rt, seg.name, { userId: ctx.userId, signal });
  // 没有命中：给一个不会命中的值（空列表会被当成「不筛」）
  const ids = r.oids.length ? r.oids : ["\u0000none"];
  return {
    provenance: { name: seg.name, title: seg.def.title, v: seg.v },
    truncated: r.truncated,
    count: r.count,
    filters: (f: Record<string, unknown>) => {
      const { segment: _s, ...rest } = f;
      return { ...rest, [own ? "_oid" : seg.on]: { in: ids } };
    },
  };
}
