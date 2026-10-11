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
import { msg, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { ExprError, evalBool, evalExpr, parseExpr, type Expr } from "../../shared/ontology/expr.ts";
import { identifiersIn } from "../../shared/ontology/version.ts";
import { bucketOf, localDate, inRange, previousPeriod, resolvePeriod, type DateRange, type Period } from "../../shared/ontology/time.ts";
import { whereConditions } from "../../shared/ontology/where.ts";
import { scopedName } from "../../shared/ontology/names.ts";
import { liveSourceLabel, metricSourceLabel, type MetricProvenance } from "../../shared/ontology/labels.ts";
import type { Grain, MetricDef, PropertyDef } from "../../shared/ontology/types.ts";
import { scanRaw } from "../engine/tables/query.ts";
import { assertPiiQuery, storedQuery } from "./objects.ts";
import { fetchLive, type LiveCoverage, type LiveSourceError } from "./live.ts";
import { followIds, foreignKeyValues, objectsByIds, LIVE_STEP_MAX } from "./traverse.ts";
import { linkedIds } from "./links.ts";
import { CROSS_TYPE_REASON, MISSING_MEASURE_REASON, STORAGE_REASON, UNMAPPED_REASON } from "./publish.ts";
import { measureOf, type OntologyRuntime, type RuntimeLink, type RuntimeMeasure, type RuntimeMetric, type RuntimeType } from "./runtime.ts";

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
};

export type GroupValue = string | null | { id?: string; title: string; unlinked?: true };
export type MetricRow = {
  group: Record<string, GroupValue>;
  value: number | null;
  numerator?: number | null;
  denominator?: number | null;
  currency?: string;
  previous?: number | null;
  /** 相对上一期的变化（(本期 − 上期) ÷ 上期；上期为 0 或没有时 null） */
  change?: number | null;
};
export type MetricTotal = { value: number | null; numerator?: number | null; denominator?: number | null; currency?: string };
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
  /** 多个币种时：每个币种的合计（total.value 为 null） */
  totals?: MetricTotal[];
  currency?: string;
  currencyWarning?: Note;
  warnings: Note[];
  /** 有来源失败（其余来源照常算了） */
  sourceErrors?: (LiveSourceError & { source: string })[];
  previous?: { period: DateRange; total: MetricTotal; totals?: MetricTotal[]; truncated: boolean };
  counterpart?: { name: string; title: string; perspective: "ours" | "platform"; version: number; total?: MetricTotal; totals?: MetricTotal[]; rows?: MetricRow[]; unavailable?: Note };
};

// ---------------------------------------------------------------- 找指标与可算性

const lower = (s: string) => s.trim().toLowerCase();

/** 按名字（全名、场景短名）、标题或同义词找指标 */
export function findMetric(rt: OntologyRuntime, name: string): RuntimeMetric {
  const hit =
    rt.metrics.get(name) ??
    rt.scenarios.map((s) => rt.metrics.get(scopedName("scenario", s.slug, name))).find(Boolean) ??
    [...rt.metrics.values()].find((m) => lower(m.def.title) === lower(name) || (m.def.synonyms ?? []).some((x) => lower(x) === lower(name)));
  if (!hit) throw new ApiError(400, msg("没有指标「{name}」"), { params: { name: String(name).slice(0, 80) }, code: "unknown_metric", details: { available: [...rt.metrics.keys()] } });
  return hit;
}

const UNAVAILABLE: Record<string, string> = {
  [STORAGE_REASON]: msg("「{metric}」暂不可算：要先把数据同步存储下来，这项功能还没开放"),
  [CROSS_TYPE_REASON]: msg("「{metric}」暂不可算：分子和分母在不同的业务对象上，暂时不能跨对象算"),
  [MISSING_MEASURE_REASON]: msg("「{metric}」暂不可算：引用的度量不存在"),
  [UNMAPPED_REASON]: msg("「{metric}」暂不可算：有来源没有映射需要的属性"),
};

function unavailable(rt: OntologyRuntime, m: RuntimeMetric, reason: string): never {
  const cp = m.def.counterpart ? rt.metrics.get(m.def.counterpart) ?? (m.scope !== "core" ? rt.metrics.get(scopedName("scenario", m.scope, m.def.counterpart)) : undefined) : undefined;
  throw new ApiError(400, UNAVAILABLE[reason] ?? msg("「{metric}」暂不可算：{reason}"), {
    params: { metric: m.def.title || m.name, reason },
    code: "metric_unavailable",
    details: { metric: m.name, reason, ...(cp ? { counterpart: { name: cp.name, title: cp.def.title, available: cp.def.availability?.live !== false } } : {}) },
  });
}

/** derived 引用的指标（在它自己的单元里解析） */
function depsOf(rt: OntologyRuntime, m: RuntimeMetric): RuntimeMetric[] {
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

function assertAvailable(rt: OntologyRuntime, m: RuntimeMetric): void {
  if (m.def.attribution) unavailable(rt, m, STORAGE_REASON);
  if (m.def.availability && !m.def.availability.live) unavailable(rt, m, m.def.availability.reason ?? STORAGE_REASON);
  const ms = baseMeasures(rt, m);
  if (!ms.length || ms.some((x) => !x)) unavailable(rt, m, MISSING_MEASURE_REASON);
  if (new Set(ms.map((x) => x!.onType)).size > 1) unavailable(rt, m, CROSS_TYPE_REASON);
  for (const x of ms) if (!rt.types.has(x!.onType)) unavailable(rt, m, MISSING_MEASURE_REASON);
}

// ---------------------------------------------------------------- 维度

type Hop = { link: RuntimeLink; dir: "out" | "in" };
type Dim =
  | { kind: "date"; name: string }
  | { kind: "prop"; name: string; prop: PropertyDef }
  | { kind: "path"; name: string; hops: Hop[]; target: RuntimeType; prop: PropertyDef | null };

const local = (n: string) => n.slice(n.indexOf(".") + 1);

/** 维度名 → 怎么取值。找不到返回 null */
export function resolveDimension(rt: OntologyRuntime, typeName: string, dim: string): Dim | null {
  const t = rt.types.get(typeName);
  if (!t) return null;
  if (dim === "date") return { kind: "date", name: dim };
  const own = t.properties.find((p) => p.name === dim && !p.retired);
  if (own) return { kind: "prop", name: dim, prop: own };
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

/** 维度的标题（给模型看的工具结果里用，回答里写「达人 · 平台」而不是 influencer.platform）；找不到时原样 */
export function dimensionTitle(rt: OntologyRuntime, typeName: string, dim: string): string {
  const d = resolveDimension(rt, typeName, dim);
  if (!d) return dim;
  if (d.kind === "date") return translate("zh", msg("日期"));
  if (d.kind === "prop") return d.prop.title || dim;
  return d.prop ? `${d.target.title} · ${d.prop.title || d.prop.name}` : d.target.title;
}

type DimValue = { key: string; value: GroupValue };
const UNLINKED: DimValue = { key: "\u0000unlinked", value: { title: msg("（未关联）"), unlinked: true } };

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

/** 对端对象的标题 / 属性值（取不到时用键兜底） */
async function targetValues(
  ctx: Context,
  rt: OntologyRuntime,
  dim: Extract<Dim, { kind: "path" }>,
  ids: string[],
  keysById: Map<string, Record<string, unknown>>,
  signal?: AbortSignal,
): Promise<{ values: Map<string, DimValue>; truncated: boolean; failed: boolean }> {
  const values = new Map<string, DimValue>();
  const t = dim.target;
  const keys = [...keysById.values()];
  // 只走一跳外键、要的属性是外键的一部分：直接从键取，不用取对象
  if (dim.prop && keys.length && dim.hops.length === 1 && dim.hops[0].link.basis === "foreign_key" && dim.hops[0].link.foreignKey!.to.includes(dim.prop.name)) {
    for (const [id, k] of keysById) values.set(id, { key: `v:${String(k[dim.prop.name])}`, value: k[dim.prop.name] === null || k[dim.prop.name] === undefined ? null : String(k[dim.prop.name]) });
    return { values, truncated: false, failed: false };
  }
  const got = await objectsByIds(ctx, rt, t.name, ids, { keys: keys.length ? keys : undefined, signal, limit: t.origin === "native" ? ids.length : LIVE_STEP_MAX });
  const failed = !!got.errors?.length && got.objects.size === 0;
  for (const id of ids) {
    const obj = got.objects.get(id);
    if (dim.prop) {
      const v = obj?.[dim.prop.name];
      values.set(id, { key: `v:${v === undefined || v === null ? "" : String(v)}`, value: v === undefined || v === null ? null : String(v) });
    } else {
      const k = keysById.get(id);
      const fallback = k ? t.primaryKey.map((p) => String(k[p] ?? "")).join(" · ") : id;
      const title = obj ? String(obj[t.titleProperty] ?? fallback) : fallback;
      values.set(id, { key: `o:${id}`, value: { id, title } });
    }
  }
  return { values, truncated: got.truncated, failed };
}

// ---------------------------------------------------------------- 取记录

type Fetched = { rows: Record<string, unknown>[]; mode: "live" | "stored"; fetchedAt?: number; asOf?: number; truncated: boolean; coverage?: LiveCoverage; platforms: string[]; warnings: Note[]; errors: (LiveSourceError & { source: string })[] };

async function fetchRows(ctx: Context, rt: OntologyRuntime, t: RuntimeType, where: Record<string, unknown>, range: DateRange, tz: string, signal?: AbortSignal): Promise<Fetched> {
  if (t.origin === "source") {
    const r = await fetchLive(ctx, rt, t.name, { where, range, timezone: tz, signal });
    return {
      rows: r.rows,
      mode: "live",
      fetchedAt: r.fetchedAt,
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
  fetched: Pick<Fetched, "mode" | "fetchedAt" | "asOf" | "truncated" | "coverage" | "platforms" | "warnings" | "errors">;
};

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

/** 一个 simple / ratio 指标在一个期间上的结果 */
async function computeBase(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, a: { filters: Record<string, unknown>; groupBy: string[]; grain?: Grain; range: DateRange; tz: string; signal?: AbortSignal; groupsMax?: number }): Promise<Computed> {
  const measures = [m.def.measure ?? m.def.numerator, m.def.type === "ratio" ? m.def.denominator : undefined].filter((x): x is string => !!x).map((n) => measureOf(rt, m, n)!);
  const t = rt.types.get(measures[0].onType)!;
  const props = new Map(t.properties.filter((p) => !p.retired).map((p) => [p.name, p]));

  // 筛选：度量类型的属性 → where（live 下推）；其余是维度筛选
  const where: Record<string, unknown> = {};
  const dimFilters: { dim: Extract<Dim, { kind: "path" }> | Extract<Dim, { kind: "prop" }>; values: Set<string> }[] = [];
  for (const [k, v] of Object.entries(a.filters)) {
    if (props.has(k) || k === "_oid") {
      where[k] = v;
      continue;
    }
    const d = resolveDimension(rt, t.name, k);
    if (!d || d.kind === "date") throw new ApiError(400, msg("「{metric}」不能按「{dim}」筛选"), { params: { metric: m.def.title, dim: k.slice(0, 60) }, code: "bad_filter" });
    dimFilters.push({ dim: d as Extract<Dim, { kind: "path" }>, values: new Set(filterValues(v).map(lower)) });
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
    : await fetchRows(ctx, rt, t, where, a.range, a.tz, a.signal);

  // 维度取值
  const dims = a.groupBy.map((g) => resolveDimension(rt, t.name, g)!);
  const pathDims = [...new Map([...dims, ...dimFilters.map((f) => f.dim)].filter((d): d is Extract<Dim, { kind: "path" }> => d.kind === "path").map((d) => [d.name, d])).values()];
  const pathVals = new Map<string, Map<string, DimValue[]>>();
  let dimTruncated = false;
  for (const d of pathDims) {
    const { targets, truncated } = await pathTargets(ctx, rt, fetched.rows, d.hops, a.signal);
    dimTruncated ||= truncated;
    const ids = [...new Set([...targets.values()].flat())];
    const keysById = new Map<string, Record<string, unknown>>();
    if (d.hops.length === 1 && d.hops[0].link.basis === "foreign_key") {
      const fk = d.hops[0].link;
      for (const r of fetched.rows) {
        const tid = targets.get(String(r._oid))?.[0];
        if (tid) keysById.set(tid, foreignKeyValues(fk, r));
      }
    }
    const tv = await targetValues(ctx, rt, d, ids, keysById, a.signal);
    if (tv.failed) fetched.warnings.push({ message: msg("「{dim}」的名称取不到，先用编号显示"), params: { dim: d.target.title || d.target.name } });
    const perRow = new Map<string, DimValue[]>();
    for (const [rowId, list] of targets) {
      const vals = list.map((id) => tv.values.get(id)!).filter(Boolean);
      // 按属性分组时，多个对端可能是同一个值：去重
      perRow.set(rowId, vals.length ? [...new Map(vals.map((v) => [v.key, v])).values()] : [UNLINKED]);
    }
    pathVals.set(d.name, perRow);
  }

  const timeOf = (x: RuntimeMeasure) => x.time ?? t.timeProperty ?? null;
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
    return pathVals.get(d.name)?.get(String(row._oid)) ?? [UNLINKED];
  };
  const passesDimFilters = (row: Record<string, unknown>, x: RuntimeMeasure) =>
    dimFilters.every((f) =>
      valuesOf(f.dim, row, x).some((v) => {
        if (v.value && typeof v.value === "object") return (v.value.id && f.values.has(lower(v.value.id))) || f.values.has(lower(v.value.title));
        return v.value !== null && f.values.has(lower(String(v.value)));
      }),
    );

  // 币种：金额类度量 + 类型有 currency 属性 → 每条记录自己的币种
  const currencyValued = measures.some((x) => x.property && props.get(x.property)?.type === "currency");
  const hasCurrencyProp = props.has("currency");
  const fixedCurrency = measures.map((x) => (x.property ? props.get(x.property)?.currency : undefined)).find(Boolean) ?? m.def.currency;
  const currencyOf = (row: Record<string, unknown>) => (hasCurrencyProp && row.currency ? String(row.currency).toUpperCase() : (fixedCurrency ?? ""));

  // 度量的过滤表达式与时间
  const filters = new Map<RuntimeMeasure, Expr | null>();
  for (const x of measures) {
    try {
      filters.set(x, x.filter ? parseExpr(x.filter) : null);
    } catch {
      filters.set(x, null);
    }
  }
  const included = (x: RuntimeMeasure, row: Record<string, unknown>) => {
    const tp = timeOf(x);
    if (tp) {
      const day = localDate(row[tp], a.tz);
      if (!day || !inRange(day, a.range)) return false;
    }
    const f = filters.get(x);
    if (f && !evalBool(f, { this: row, timezone: a.tz })) return false;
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
      }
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
  const rows: MetricRow[] = [...groups.entries()]
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .map(([, g]) => ({ group: g.group, ...valueOf(g.acc), ...(g.currency !== undefined ? { currency: g.currency } : {}) }));
  const warnings: Note[] = [...fetched.warnings];
  if (groupsCut) warnings.push({ message: msg("分组超过 {n} 个，只列出前 {n} 个；合计仍按全部记录算"), params: { n: a.groupsMax ?? METRIC_GROUPS_MAX } });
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

/** 按组合键对齐两个结果（derived、上一期用） */
const groupKey = (g: Record<string, GroupValue>, currency?: string) =>
  JSON.stringify([currency ?? "", ...Object.keys(g).sort().map((k) => { const v = g[k]; return v && typeof v === "object" ? (v.id ?? v.title) : v; })]);

async function computeAny(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric, a: Parameters<typeof computeBase>[3], depth = 0): Promise<Computed> {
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
    fetchedAt: Math.max(0, ...parts.map((p) => p.fetched.fetchedAt ?? 0)) || undefined,
    asOf: parts.map((p) => p.fetched.asOf).find(Boolean),
    truncated: parts.some((p) => p.fetched.truncated),
    coverage: parts.map((p) => p.fetched.coverage).find((c) => c && c.ratio !== 1),
    platforms: [...new Set(parts.flatMap((p) => p.fetched.platforms))],
    warnings: parts.flatMap((p) => p.fetched.warnings),
    errors: parts.flatMap((p) => p.fetched.errors),
  };
  return {
    rows,
    total: split ? { value: null } : { value: evalWith(parts.map((p) => p.total.value)) },
    ...(split ? { currencyWarning: parts.find((p) => p.currencyWarning)!.currencyWarning } : {}),
    fetched,
  };
}

// ---------------------------------------------------------------- 入口

/**
 * 算一个指标。period 是 { from, to }（YYYY-MM-DD，含两端，按指标时区）或预设（last_7_days…）；groupBy 只能用指标声明的维度；
 * grain 给了就按 date 分桶（自动加进 groupBy）。暂不可算的指标抛 400 metric_unavailable。
 */
export async function computeMetric(ctx: Context, rt: OntologyRuntime, input: MetricInput): Promise<MetricResult> {
  const m = findMetric(rt, input.metric);
  assertAvailable(rt, m);
  const def = m.def;
  const tz = def.timezone || rt.settings.timezone || "UTC";
  let range: DateRange;
  try {
    range = resolvePeriod(input.period, tz);
  } catch (e) {
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_period" });
    throw e;
  }
  const groupBy = [...new Set(input.groupBy ?? [])];
  if (input.grain && !groupBy.includes("date")) groupBy.push("date");
  const grain = groupBy.includes("date") ? (input.grain ?? "day") : undefined;
  if (grain && def.grains?.length && !def.grains.includes(grain)) throw new ApiError(400, msg("「{metric}」不能按「{grain}」分桶（可以按：{grains}）"), { params: { metric: def.title, grain, grains: def.grains.join(", ") }, code: "bad_grain" });
  const base = baseMeasures(rt, m)[0]!;
  for (const g of groupBy) {
    // 声明了「campaign」也就能按「campaign.属性」分
    const dimsOk = def.dimensions ?? [];
    const declared = dimsOk.includes(g) || (g.includes(".") && dimsOk.includes(g.slice(0, g.lastIndexOf("."))));
    if (!declared || !resolveDimension(rt, base.onType, g))
      throw new ApiError(400, msg("「{metric}」不能按「{dim}」分组（可以按：{dims}）"), { params: { metric: def.title, dim: g.slice(0, 60), dims: (def.dimensions ?? []).join(", ") }, code: "bad_group_by" });
  }
  const seg = input.filters && typeof input.filters.segment === "string" ? await segmentFilter(ctx, rt, m, input.filters.segment, input.signal) : null;
  const filters = seg ? seg.filters(input.filters!) : (input.filters ?? {});
  const args = { filters, groupBy, grain, range, tz, signal: input.signal, ...(input.groupsMax ? { groupsMax: input.groupsMax } : {}) };
  const now = await computeAny(ctx, rt, m, args);
  const f = now.fetched;
  const locale = input.locale ?? "zh";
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
    ...(seg ? { segment: seg.provenance } : {}),
  };
  const warnings = [...f.warnings];
  if (seg?.truncated) warnings.push({ message: msg("分群「{segment}」只看了花费最高的 500 个对象，结果可能偏小"), params: { segment: seg.provenance.title } });
  if (f.truncated)
    warnings.unshift({
      message: f.coverage?.through ? msg("结果被截断：实时查询最多取 1,000 条、20 秒，数据只覆盖到 {through}，数字偏小；缩小日期范围或加筛选后再算") : msg("结果被截断：实时查询最多取 1,000 条、20 秒，只取到 {rows} 条，数字偏小；缩小日期范围或加筛选后再算"),
      params: { rows: f.coverage?.rows ?? 0, through: f.coverage?.through ?? "" },
    });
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
    ...(now.totals ? { totals: now.totals } : {}),
    ...(now.currency ? { currency: now.currency } : {}),
    ...(now.currencyWarning ? { currencyWarning: now.currencyWarning } : {}),
    warnings,
    ...(f.errors.length ? { sourceErrors: f.errors } : {}),
  };
  if (input.compare === "previous_period") {
    const prevRange = previousPeriod(range);
    const prev = await computeAny(ctx, rt, m, { ...args, range: prevRange });
    const byKey = new Map(prev.rows.map((r) => [groupKey(r.group, r.currency), r.value]));
    const dateless = !groupBy.includes("date");
    if (dateless)
      for (const r of out.rows) {
        const p = byKey.get(groupKey(r.group, r.currency)) ?? null;
        r.previous = p;
        r.change = p === null || p === 0 || r.value === null ? null : tidy((r.value - p) / p);
      }
    out.previous = { period: prevRange, total: prev.total, ...(prev.totals ? { totals: prev.totals } : {}), truncated: prev.fetched.truncated };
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
