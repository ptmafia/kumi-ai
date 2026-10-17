// 分群（P1 设计 §2.1；计划 N1）：按条件圈出一组对象（「高潜活动」），Agent、对象筛选、试算、自动规则、应用共用。
// - 纯属性条件：团队维护的类型编成 SQL（compileExprSql，me() 是参数；负责人只看属性时 owner 也编进去）；编不了（负责人要继承或按规则算）或来源类型时在内存里逐个求值
//   （来源类型实时取，最多 1,000 条）。
// - 用到 metric()：同一个指标、同一段期间只算一次 computeMetric({ groupBy: [分群的类型] })，按对象取值；daysInRow() 按天分桶，
//   只看最近 14 个已经结束的整天（今天不算，平台会回补）。没有数据的对象指标值是 null（比较为假）。
// - 规模：基于指标的分群最多看 500 个对象；超出时取花费最高的 500 个（没有花费就按第一个指标），结果标 truncated。
// - 能不能算：发布时写回 availability（publish.ts 的 segmentAvailability）；暂不可算 → 400 segment_unavailable，原因沿用指标的。
import { In, IsNull } from "typeorm";
import { ApiError, type Context } from "../store";
import { pickName } from "./rt-names.ts";
import { msg } from "../../shared/i18n/index.ts";
import { DAYS_IN_ROW_LOOKBACK, SEGMENT_DEFAULT_WINDOW, SEGMENT_OBJECTS_MAX, type PropertyDef } from "../../shared/ontology/types.ts";
import { dateInZone, evalBool, ExprError, exprCalls, exprRefs, parseExpr, type Expr, type ExprRecord } from "../../shared/ontology/expr.ts";
import { addDays, resolvePeriod, type DateRange, type Period } from "../../shared/ontology/time.ts";
import { repo } from "../db/data-source.ts";
import { OntoObjects } from "../db/entities.ts";
import { dialect, scanRaw, Sql } from "../engine/tables/query.ts";
import { compileExprSql, objectSqlTarget, type TargetProperty } from "./expr-sql.ts";
import { ownerIsVirtual, ownerPushable } from "./owner-sql.ts";
import { computeMetric, findMetric, type GroupValue, type MetricResult } from "./metrics.ts";
import { fetchLive, LIVE_MAX_ROWS } from "./live.ts";
import { linkedIds } from "./links.ts";
import { peerRecords } from "./traverse.ts";
import { storedTarget } from "./objects.ts";
import { recordOf } from "./target.ts";
import type { OntologyRuntime, RuntimeSegment } from "./runtime.ts";

export { segmentAvailability } from "./publish.ts";

/** 卡片、抽屉里列出的前几个对象 */
export const SEGMENT_SAMPLE = 5;
/** 基于指标的分群：一次指标计算最多按多少个对象分组（再从里面挑 500 个） */
const METRIC_GROUPS_FOR_SEGMENT = 5_000;

export type SegmentMembers = {
  segment: { name: string; title: string; v: number; ontologyId: string; on: string };
  /** 命中的对象（最多 500 个；纯属性的团队维护类型按 id 排序，指标分群按花费从高到低） */
  oids: string[];
  /** 命中总数（截断时是看过的对象里命中的个数） */
  count: number;
  /** 只看了一部分对象（超过 500 个、实时查询被截断） */
  truncated: boolean;
  /** 对象 → 「metric:<指标>@<期间>」/「daysInRow:<指标><比较><值>」→ 值 */
  values: Record<string, Record<string, number | null>>;
  /** 前几个对象的标题（确认卡、抽屉「现在命中谁」） */
  sample: { oid: string; title: string }[];
  /** 全部命中对象的标题（指标分群：从取数结果里带出来的名字；自动规则的提醒按它写对象名，样本之外的不再是空名字） */
  titles?: Record<string, string>;
};

/** 按全名、场景短名、标题、同义词找分群 */
export function findSegment(rt: OntologyRuntime, name: string): RuntimeSegment {
  const all = [...(rt.segments?.values() ?? [])];
  // 全名、短名、标题、同义词都认；有歧义时报错并列出全名（走查 11 X2）
  const key = rt.segments ? pickName(rt.segments, name, (s) => [s.def.title, ...(s.def.synonyms ?? [])]) : null;
  const hit = key ? rt.segments!.get(key) : undefined;
  if (!hit) throw new ApiError(400, msg("没有分群「{name}」"), { params: { name: String(name).slice(0, 80) }, code: "unknown_segment", details: { available: all.map((s) => s.name) } });
  return hit;
}

/** 暂不可算的分群：400 segment_unavailable */
function assertAvailable(seg: RuntimeSegment): void {
  const a = seg.def.availability;
  if (a && !a.live) throw new ApiError(400, msg("分群「{segment}」暂不可算：用到的指标「{metric}」暂不可算（{reason}）"), { params: { segment: seg.def.title, metric: String(a.params?.metric ?? ""), reason: a.reason ?? "" }, code: "segment_unavailable" });
}

const targetProps = (props: PropertyDef[]): TargetProperty[] => props.filter((p) => !p.retired).map((p) => ({ name: p.name, type: p.type === "phone" || p.type === "identifier" ? "text" : p.type, slot: p.slot }));
const titleOf = (titleProperty: string, r: Record<string, unknown>) => {
  const v = r[titleProperty];
  return v === null || v === undefined || v === "" ? String(r._key ?? r._oid ?? "") : String(v);
};
/** 「今天」：o.at（YYYY-MM-DD，测试与回放用）或按时区的今天；返回 resolvePeriod 用的时刻 */
const nowOf = (at: string | undefined) => (at ? Date.parse(`${at}T12:00:00Z`) : Date.now());

/**
 * 按天的指标（daysInRow 用）从哪里取：自动规则的试跑（P1 N7）一次取 30 多天，按天回放时从这里切出每天要的那 14 天，不再逐天查平台。
 * 返回 null 时照常查。
 */
export type DailySource = (metric: string, groupBy: string, range: DateRange) => Promise<MetricResult | null>;

type Ctx = { ctx: Context; rt: OntologyRuntime; seg: RuntimeSegment; expr: Expr; userId: string; signal?: AbortSignal; now: number; tz: string; daily?: DailySource };

/**
 * 分群现在命中哪些对象。userId 是 me() 的取值（查看的人 / 规则的负责人）。
 * 分群不存在 400 unknown_segment；暂不可算 400 segment_unavailable；指标算不了照指标的错误抛出。
 */
export async function segmentMembers(ctx: Context, rt: OntologyRuntime, name: string, o: { userId: string; signal?: AbortSignal; at?: string; daily?: DailySource }): Promise<SegmentMembers> {
  const seg = findSegment(rt, name);
  assertAvailable(seg);
  let expr: Expr;
  try {
    expr = parseExpr(seg.def.where);
  } catch (e) {
    if (e instanceof ExprError) throw new ApiError(400, e.message, { params: e.params, code: "bad_segment" });
    throw e;
  }
  const c: Ctx = { ctx, rt, seg, expr, userId: o.userId, signal: o.signal, now: nowOf(o.at), tz: rt.settings.timezone || "UTC", ...(o.daily ? { daily: o.daily } : {}) };
  const calls = exprCalls(expr);
  const head = { name: seg.name, title: seg.def.title, v: seg.v, ontologyId: seg.ontologyId, on: seg.on };
  if (!calls.metrics.length && !calls.daysInRow.length) return { segment: head, ...(await byAttributes(c)) };
  return { segment: head, ...(await byMetrics(c, calls)) };
}

// ---------------------------------------------------------------- 纯属性

async function byAttributes(c: Ctx): Promise<Omit<SegmentMembers, "segment">> {
  const t = c.rt.types.get(c.seg.on)!;
  if (t.origin === "native") {
    const sql = attributeSql(c);
    if (sql) {
      const run = (q: { sql: string; params: unknown[] }) => repo(OntoObjects).query(q.sql, q.params) as Promise<Record<string, unknown>[]>;
      const count = Number((await run(sql.count))[0]?.n ?? 0);
      const rows = count ? await run(sql.list) : [];
      const oids = rows.map((r) => String(r.id));
      return { oids, count, truncated: count > oids.length, values: {}, sample: await nativeTitles(c, oids.slice(0, SEGMENT_SAMPLE)) };
    }
  }
  const { records, truncated } = await baseRecords(c, null);
  const hits = await evaluate(c, records, {});
  return { oids: hits.slice(0, SEGMENT_OBJECTS_MAX).map((r) => String(r._oid)), count: hits.length, truncated: truncated || hits.length > SEGMENT_OBJECTS_MAX, values: {}, sample: hits.slice(0, SEGMENT_SAMPLE).map((r) => ({ oid: String(r._oid), title: titleOf(t.titleProperty, r) })) };
}

/** 团队维护类型的纯属性条件 → 计数与前 500 个 id 的 SQL；编不了（例如用到还没接上的负责人）返回 null，改在内存里求值 */
function attributeSql(c: Ctx): { count: { sql: string; params: unknown[] }; list: { sql: string; params: unknown[] } } | null {
  const t = c.rt.types.get(c.seg.on)!;
  // SQL 的一跳聚合只查 onto_links（手动关联）；外键关系在内存里按键对（走查 11 严重 4：沿外键 sum 一直是 0，卡上写「现在没有符合的」）
  if (exprRefs(c.expr).links.some((n) => c.rt.links.get(c.seg.links[n]?.link ?? "")?.basis === "foreign_key")) return null;
  const build = (count: boolean) => {
    const s = new Sql(dialect());
    const links: Record<string, { link: string; dir: "out" | "in"; properties: TargetProperty[] }> = {};
    for (const [n, l] of Object.entries(c.seg.links)) links[n] = { link: l.link, dir: l.dir, properties: targetProps(c.rt.types.get(l.peer)?.properties ?? []) };
    const target = objectSqlTarget(s, { alias: "r", properties: targetProps(t.properties), links, now: c.now, timezone: c.tz, userId: c.userId, ...(t.owner ? { owner: { property: t.owner.property ?? null, pushable: ownerPushable(t) } } : {}) });
    const head = `${s.q("onto_objects")} r WHERE r.${s.q("workspaceId")} = ${s.p(c.ctx.workspaceId)} AND r.${s.q("type")} = ${s.p(t.name)} AND r.${s.q("deletedAt")} IS NULL`;
    const cond = compileExprSql(c.expr, s, target);
    const sql = count ? `SELECT COUNT(*) AS n FROM ${head} AND (${cond})` : `SELECT r.${s.q("id")} AS id FROM ${head} AND (${cond}) ORDER BY r.${s.q("id")} LIMIT ${SEGMENT_OBJECTS_MAX}`;
    return { sql, params: s.params };
  };
  try {
    return { count: build(true), list: build(false) };
  } catch (e) {
    if (e instanceof ExprError) return null;
    throw e;
  }
}

async function nativeTitles(c: Ctx, oids: string[]): Promise<{ oid: string; title: string }[]> {
  if (!oids.length) return [];
  const t = c.rt.types.get(c.seg.on)!;
  const rows = await repo(OntoObjects).find({ where: { workspaceId: c.ctx.workspaceId, id: In(oids), deletedAt: IsNull() } });
  const byId = new Map(rows.map((r) => [r.id, recordOf(t, [], r as never)]));
  return oids.map((oid) => ({ oid, title: byId.has(oid) ? titleOf(t.titleProperty, byId.get(oid)!) : oid }));
}

// ---------------------------------------------------------------- 对象与求值

/** 分群类型的对象：来源类型实时取（最多 1,000 条）；团队维护的读库（ids 给了只读这些） */
/** 条件最外层「且」连着的 属性 == 常量 / 属性 in [常量…]（下推用）；没有时 undefined */
export function pinnedWhere(e: Expr): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const lit = (x: Expr) => (x.k === "lit" && x.v !== null && typeof x.v !== "boolean" ? x.v : undefined);
  const walk = (x: Expr): void => {
    if (x.k === "bin" && x.op === "&&") {
      walk(x.l);
      walk(x.r);
      return;
    }
    if (x.k === "bin" && x.op === "==") {
      const [p, v] = x.l.k === "prop" ? [x.l, lit(x.r)] : x.r.k === "prop" ? [x.r, lit(x.l)] : [null, undefined];
      if (p && v !== undefined && !(p.name in out)) out[p.name] = v;
      return;
    }
    if (x.k === "in" && x.x.k === "prop" && x.list.length && x.list.every((y) => lit(y) !== undefined) && !(x.x.name in out)) out[x.x.name] = { in: x.list.map(lit) };
  };
  walk(e);
  return Object.keys(out).length ? out : undefined;
}

async function baseRecords(c: Ctx, ids: string[] | null): Promise<{ records: Record<string, unknown>[]; truncated: boolean }> {
  const t = c.rt.types.get(c.seg.on)!;
  if (t.origin === "source") {
    // 条件里写死的属性值（handle == 'boots-reginapro-black'，或 in [...]）下推给来源：只盯一件商品时只取这一件
    // 只在钉住了主键时下推（其余条件照旧取回来在内存里算，和原来一样）
    const pinned = ids ? undefined : pinnedWhere(c.expr);
    const where = pinned && t.primaryKey.some((k) => k in pinned) ? Object.fromEntries(Object.entries(pinned).filter(([k]) => t.primaryKey.includes(k))) : undefined;
    const live = await fetchLive(c.ctx, c.rt, t.name, { limit: LIVE_MAX_ROWS, signal: c.signal, ...(where ? { where } : {}) });
    const records = ids ? live.rows.filter((r) => ids.includes(String(r._oid))) : live.rows;
    return { records, truncated: !ids && live.truncated };
  }
  if (ids) {
    const rows = ids.length ? await repo(OntoObjects).find({ where: { workspaceId: c.ctx.workspaceId, id: In(ids), deletedAt: IsNull() } }) : [];
    return { records: rows.map((r) => recordOf(t, [], r as never) as Record<string, unknown>), truncated: false };
  }
  const records: Record<string, unknown>[] = [];
  let truncated = false;
  for await (const r of scanRaw(storedTarget(c.ctx, c.rt, t.name), {}, 50_001)) {
    if (records.length >= 50_000) {
      truncated = true;
      break;
    }
    records.push(r as Record<string, unknown>);
  }
  return { records, truncated };
}

/** 一跳聚合用的对端：按关系批量取（团队维护的对端读库，来源对端只有 _oid；外键关系按键对，对端不存在的不算） */
async function peersOf(c: Ctx, records: Record<string, unknown>[]): Promise<(oid: string, link: string) => ExprRecord[]> {
  const oids = records.map((r) => String(r._oid));
  const used = exprRefs(c.expr).links;
  const maps = new Map<string, Map<string, ExprRecord[]>>();
  for (const name of used) {
    const l = c.seg.links[name];
    if (!l) continue;
    const rl = c.rt.links.get(l.link);
    if (rl?.basis === "foreign_key") {
      const r = await peerRecords(c.ctx, c.rt, rl, records, l.dir, { signal: c.signal });
      maps.set(name, r.peers as Map<string, ExprRecord[]>);
      continue;
    }
    const ids = await linkedIds(c.ctx, l.link, oids, l.dir);
    const peerType = c.rt.types.get(l.peer);
    const all = [...new Set([...ids.values()].flat())];
    const recs = new Map<string, ExprRecord>(all.map((id) => [id, { _oid: id }]));
    if (peerType?.origin === "native" && all.length) {
      for (let i = 0; i < all.length; i += 500) {
        const rows = await repo(OntoObjects).find({ where: { workspaceId: c.ctx.workspaceId, id: In(all.slice(i, i + 500)), deletedAt: IsNull() } });
        for (const r of rows) recs.set(r.id, recordOf(peerType, [], r as never) as ExprRecord);
        // 软删的对端不算
        for (const id of all.slice(i, i + 500)) if (!rows.some((r) => r.id === id)) recs.delete(id);
      }
    }
    maps.set(name, new Map([...ids].map(([k, list]) => [k, list.map((id) => recs.get(id)).filter((x): x is ExprRecord => !!x)])));
  }
  return (oid, link) => maps.get(link)?.get(oid) ?? [];
}

type Prefetched = { metric?: (oid: string, name: string, period: string | null) => number | null; daysInRow?: (oid: string, name: string, op: string, value: number) => number };

async function evaluate(c: Ctx, records: Record<string, unknown>[], pre: Prefetched): Promise<Record<string, unknown>[]> {
  // 负责人（P1 N2）：条件里用到 owner 时先把每个对象的负责人算出来写进记录
  const t = c.rt.types.get(c.seg.on)!;
  if (t.owner && ownerIsVirtual(t) && exprCalls(c.expr).owner) {
    const { attachOwners } = await import("./owners.ts");
    await attachOwners(c.ctx, c.rt, t.name, records);
  }
  const peers = await peersOf(c, records);
  // stock()：广告活动主推商品现在的可售库存（几件取最少；对不上商品是 null）
  const stockVals = exprCalls(c.expr).stock ? await stockValues(c, records) : null;
  return records.filter((r) => {
    const oid = String(r._oid);
    return evalBool(c.expr, {
      this: r,
      link: (name) => peers(oid, name),
      now: c.now,
      timezone: c.tz,
      userId: c.userId,
      ...(pre.metric ? { metric: (n, p) => pre.metric!(oid, n, p) } : {}),
      ...(pre.daysInRow ? { daysInRow: (n, op, v) => pre.daysInRow!(oid, n, op, v) } : {}),
      ...(stockVals ? { stock: () => stockVals.get(oid) ?? null } : {}),
    });
  });
}

/** 每个广告活动主推商品的可售库存（server/ontology/context/stock.ts）：只有广告活动有；取不到的是 null */
async function stockValues(c: Ctx, records: Record<string, unknown>[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  // 商品自己的 stock()：这件商品现在的可售库存（在售、跟踪库存的款式合计）；规则只盯点名的那件时一次直接读
  if (c.rt.types.get(c.seg.on)?.name === "product" && records.length) {
    const { productStocks } = await import("./context/stock.ts");
    const r = await productStocks(c.ctx, c.rt, records.map((x) => String(x.handle ?? "")), { signal: c.signal });
    for (const x of records) out.set(String(x._oid), r.stocks.get(String(x.handle ?? "").trim().toLowerCase())?.available ?? null);
    return out;
  }
  if (c.rt.types.get(c.seg.on)?.name !== "campaign" || !records.length) return out;
  const { campaignStock } = await import("./context/stock.ts");
  const r = await campaignStock(c.ctx, c.rt, records.map((x) => ({ oid: String(x._oid), id: x.external_id ? String(x.external_id) : null, name: String(x.name ?? "") })), { signal: c.signal });
  r.items.forEach((it, i) => {
    const vals = it.products.map((p) => p.available).filter((v): v is number => typeof v === "number");
    out.set(String(records[i]._oid), vals.length ? Math.min(...vals) : null);
  });
  return out;
}

// ---------------------------------------------------------------- 用到指标

const groupId = (g: GroupValue | undefined): string | null => (g && typeof g === "object" && g.id ? g.id : null);
const groupTitle = (g: GroupValue | undefined): string | null => (g && typeof g === "object" ? g.title : null);
const CMP: Record<string, (a: number, b: number) => boolean> = { "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b };

async function byMetrics(c: Ctx, calls: ReturnType<typeof exprCalls>): Promise<Omit<SegmentMembers, "segment">> {
  const t = c.rt.types.get(c.seg.on)!;
  const full = (n: string) => c.seg.metrics[n] ?? n;
  const window = c.seg.def.window && c.seg.def.window !== "cumulative" ? c.seg.def.window : SEGMENT_DEFAULT_WINDOW;
  const titles = new Map<string, string>();
  let truncated = false;
  const range = (p: string): DateRange => resolvePeriod(p as Period, c.tz, c.now, { weekStart: c.rt.settings.weekStart });
  const byObject = async (metric: string, r: DateRange, grain?: "day") => {
    const pre = grain === "day" && c.daily ? await c.daily(full(metric), c.seg.on, r) : null;
    if (pre) {
      truncated ||= pre.truncated;
      return pre;
    }
    const res = await computeMetric(c.ctx, c.rt, { metric: full(metric), period: r, groupBy: [c.seg.on], ...(grain ? { grain } : {}), groupsMax: METRIC_GROUPS_FOR_SEGMENT, signal: c.signal });
    truncated ||= res.truncated || res.warnings.some((w) => w.params?.n === METRIC_GROUPS_FOR_SEGMENT);
    return res;
  };

  // metric(name, period)
  const metricVals = new Map<string, Map<string, number | null>>();
  const metricKey = (n: string, p: string | null) => `metric:${n}@${p ?? window}`;
  for (const m of calls.metrics) {
    const key = metricKey(m.name, m.period);
    if (metricVals.has(key)) continue;
    const res = await byObject(m.name, range(m.period ?? window));
    const vals = new Map<string, number | null>();
    for (const row of res.rows) {
      const id = groupId(row.group[c.seg.on]);
      if (!id) continue;
      vals.set(id, row.value);
      const title = groupTitle(row.group[c.seg.on]);
      if (title) titles.set(id, title);
    }
    metricVals.set(key, vals);
  }

  // daysInRow(name, op, value)：最近 14 个已经结束的整天，从昨天往回数
  const today = dateInZone(c.now, c.tz);
  const days = Array.from({ length: DAYS_IN_ROW_LOOKBACK }, (_, i) => addDays(today, -1 - i));
  const daily = new Map<string, Map<string, Map<string, number | null>>>();
  const rowKey = (d: { name: string; op: string; value: number }) => `daysInRow:${d.name}${d.op}${d.value}`;
  const inRow = new Map<string, Map<string, number>>();
  for (const d of calls.daysInRow) {
    if (!daily.has(d.name)) {
      const res = await byObject(d.name, { from: days[days.length - 1], to: days[0] }, "day");
      const per = new Map<string, Map<string, number | null>>();
      for (const row of res.rows) {
        const id = groupId(row.group[c.seg.on]);
        const day = row.group.date;
        if (!id || typeof day !== "string") continue;
        if (!per.has(id)) per.set(id, new Map());
        per.get(id)!.set(day, row.value);
        const title = groupTitle(row.group[c.seg.on]);
        if (title) titles.set(id, title);
      }
      daily.set(d.name, per);
    }
    const per = daily.get(d.name)!;
    // 没有数据的天：合计类（简单指标）当 0，比率、派生当 null（不算满足）
    const simple = findMetric(c.rt, full(d.name)).def.type === "simple";
    const counts = new Map<string, number>();
    for (const [id, byDay] of per) {
      let n = 0;
      for (const day of days) {
        const v = byDay.has(day) ? byDay.get(day)! : simple ? 0 : null;
        if (v === null || !CMP[d.op]?.(v, d.value)) break;
        n++;
      }
      counts.set(id, n);
    }
    inRow.set(rowKey(d), counts);
  }

  // 看哪些对象：有指标数据的；超过 500 个时按花费（没有就按第一个指标）从高到低取
  let population = [...new Set([...[...metricVals.values()].flatMap((m) => [...m.keys()]), ...[...daily.values()].flatMap((m) => [...m.keys()])])];
  if (population.length > SEGMENT_OBJECTS_MAX) {
    truncated = true;
    let rank: Map<string, number | null> | undefined = [...metricVals.entries()].find(([k]) => /^metric:([^@]*\.)?spend@/.test(k))?.[1];
    if (!rank && c.rt.metrics.has("spend")) {
      try {
        const res = await byObject("spend", range(window));
        rank = new Map(res.rows.map((r) => [groupId(r.group[c.seg.on]) ?? "", r.value]));
      } catch {
        rank = undefined;
      }
    }
    rank ??= [...metricVals.values()][0] ?? new Map();
    const score = (id: string) => rank!.get(id) ?? -Infinity;
    population = population.sort((a, b) => score(b) - score(a)).slice(0, SEGMENT_OBJECTS_MAX);
  }

  // 对象的属性：条件里用到属性、关系或负责人时才取
  const refs = exprRefs(c.expr);
  const needRecords = refs.props.length > 0 || refs.links.length > 0 || calls.stock;
  const records: Record<string, unknown>[] = [];
  if (needRecords) {
    const got = await baseRecords(c, population);
    const byId = new Map(got.records.map((r) => [String(r._oid), r]));
    for (const id of population) records.push(byId.get(id) ?? { _oid: id });
  } else for (const id of population) records.push({ _oid: id });

  const hits = await evaluate(c, records, {
    metric: (oid, n, p) => metricVals.get(metricKey(n, p))?.get(oid) ?? null,
    daysInRow: (oid, n, op, v) => inRow.get(rowKey({ name: n, op, value: v }))?.get(oid) ?? 0,
  });
  // 排序：按花费 / 第一个指标从高到低
  const firstKey = [...metricVals.keys()].find((k) => /^metric:([^@]*\.)?spend@/.test(k)) ?? [...metricVals.keys()][0];
  const order = firstKey ? metricVals.get(firstKey)! : new Map<string, number | null>();
  hits.sort((a, b) => (order.get(String(b._oid)) ?? -Infinity) - (order.get(String(a._oid)) ?? -Infinity));
  const values: SegmentMembers["values"] = {};
  for (const h of hits) {
    const oid = String(h._oid);
    const v: Record<string, number | null> = {};
    for (const [k, m] of metricVals) v[k] = m.get(oid) ?? null;
    for (const [k, m] of inRow) v[k] = m.get(oid) ?? 0;
    values[oid] = v;
  }
  const title = (r: Record<string, unknown>) => (r[t.titleProperty] !== undefined && r[t.titleProperty] !== null ? String(r[t.titleProperty]) : (titles.get(String(r._oid)) ?? String(r._oid)));
  return { oids: hits.map((h) => String(h._oid)), count: hits.length, truncated, values, sample: hits.slice(0, SEGMENT_SAMPLE).map((r) => ({ oid: String(r._oid), title: title(r) })), titles: Object.fromEntries(hits.map((r) => [String(r._oid), title(r)])) };
}

// ---------------------------------------------------------------- 界面用（带缓存）

/** 界面「现在 N 个」、对象筛选的结果缓存 5 分钟（键含本体版本与查看的人：me() 因人而异） */
export const SEGMENT_CACHE_MS = 5 * 60_000;
const SEGMENT_CACHE_MAX = 200;
const cache = new Map<string, { at: number; value: SegmentMembers }>();

/**
 * 界面用：按查看的人算一个本体里的分群（分群名是本体里写的名字或全名）。ctx 是查看的人，调用方先判断查看权限。
 */
export async function segmentMembersCached(ctx: Context, ontologyId: string, name: string, o: { signal?: AbortSignal; fresh?: boolean } = {}): Promise<SegmentMembers> {
  const { loadRuntime } = await import("./runtime.ts");
  const rt = await loadRuntime({ ...ctx, trusted: false }, { ids: [ontologyId] });
  const seg = findSegment(rt, name);
  const key = `${ctx.workspaceId}|${ontologyId}|${seg.v}|${seg.name}|${ctx.userId}`;
  const hit = cache.get(key);
  if (hit && !o.fresh && Date.now() - hit.at < SEGMENT_CACHE_MS) return hit.value;
  const value = await segmentMembers(ctx, rt, seg.name, { userId: ctx.userId, signal: o.signal });
  if (cache.size >= SEGMENT_CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** 分群命中的对象 → 对象查询的 where（没有命中时给一个不会命中的值） */
export const segmentWhere = (r: SegmentMembers): Record<string, unknown> => ({ _oid: { in: r.oids.length ? r.oids : ["\u0000none"] } });

// ---------------------------------------------------------------- 谁在用

/**
 * 有几条自动规则（条件是这个分群，或指标只看这个分群）、几个应用在用这个分群（改 / 删分群的确认卡上写明）。
 * 应用（P1 N8）：工作空间里已发布、没下线的应用中，kumi-app.json 的 ontology.use 有这个本体、ontology.segments 写了这个分群的（按清单里的静态引用粗算，「约」）。
 */
export async function segmentUsage(ctx: Context, ontologyId: string, name: string): Promise<{ rules: number; apps: number }> {
  const { rulesUsingSegment } = await import("./rules.ts");
  return { rules: await rulesUsingSegment(ctx.workspaceId, ontologyId, name).catch(() => 0), apps: await appsUsingSegment(ctx, ontologyId, name).catch(() => 0) };
}

/** 声明用到这个分群的已发布应用数（不判权限：确认卡上要让改分群的人知道影响面） */
async function appsUsingSegment(ctx: Context, ontologyId: string, name: string): Promise<number> {
  const { AssetOntologies, Assets } = await import("../db/entities.ts");
  const { repo } = await import("../db/data-source.ts");
  const { listAssets } = await import("../assets/repo.ts");
  const a = await repo(Assets).findOne({ where: { id: ontologyId, workspaceId: ctx.workspaceId }, select: { id: true, locatorId: true } });
  const d = a?.locatorId ? await repo(AssetOntologies).findOne({ where: { id: a.locatorId }, select: { id: true, slug: true, coreMarker: true } }) : null;
  if (!d) return 0;
  const slug = d.coreMarker ? "core" : String(d.slug);
  const local = name.startsWith(`${slug}.`) ? name.slice(slug.length + 1) : name;
  const names = new Set([local, `${slug}.${local}`]);
  const all = await listAssets({ ...ctx, system: true }, { kinds: ["app"], withData: true });
  let n = 0;
  for (const x of all) {
    const data = x.data as { unpublishedAt?: number; manifest?: { ontology?: { use?: string[]; segments?: string[] } } } | undefined;
    const o = data?.manifest?.ontology;
    if (data?.unpublishedAt || !o?.use?.includes(slug)) continue;
    if ((o.segments ?? []).some((g) => names.has(g))) n++;
  }
  return n;
}
