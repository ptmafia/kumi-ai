// 自动规则的确认卡（本体 P1 设计 §4.2；计划 N7）：tc.previews 里的 ontology_rule，从上到下——
//   1. 一句话（rulePhrase 的结构，确认卡按界面语言显示）；
//   2. 试跑：最近 30 天按天回放（与真实检查同一套求值 computeHits、同一套边沿与防抖 ruleEdges，所以次数一致）。
//      daysInRow 用的按天指标一次取够 30 + 14 天、按天切（segments.ts 的 DailySource），不逐天查平台；
//      其余（指标期间、整体指标）逐天算，总时长超过 40 秒就只报看过的天数。第一天只记基线（和新规则第一次检查一样）；
//   3. 现在已经符合的：列出来，写明不补发通知（Q12）；确认时把它们记成基线（previewBaseline）；
//   4. 能改的：阈值 / 天数（临时条件里的数字、整体指标的阈值）、检查时间、收件人、要不要请 Agent 分析；
//   5. 花费与额度（请 Agent 分析每天最多几次、记在你名下）、自动执行的警示、数据来源（实时查询哪些平台 · 每次检查约几次调用）。
import { createHash } from "node:crypto";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { Locale } from "../../shared/i18n/index.ts";
import { msg, translate } from "../../shared/i18n/index.ts";
import { dateInZone, exprCalls, ExprError, tryParseExpr } from "../../shared/ontology/expr.ts";
import { metricTypes, segmentKnobsPhrase, toMsg, typePlatforms, type TextMsg } from "../../shared/ontology/readable.ts";
import {
  parseRuleCheck,
  RULE_BACKTEST_DAYS,
  RULE_DEFAULTS,
  ruleByState,
  ruleInTrial,
  withRuleTrial,
  ruleKnobsPhrase,
  rulePhrase,
  type ReadableCatalog,
  type RuleBacktest,
  type RuleDraft,
  type RuleNames,
  type RulePreviewData,
  type RuleThen,
  type RuleWhen,
} from "../../shared/ontology/rules.ts";
import { addDays, type DateRange } from "../../shared/ontology/time.ts";
import { DAYS_IN_ROW_LOOKBACK } from "../../shared/ontology/types.ts";
import { ApiError, type Context } from "../store";
import { repo } from "../db/data-source.ts";
import { Users } from "../db/entities.ts";
import { In } from "typeorm";
import { log } from "../log";
import { computeMetric, type MetricResult } from "./metrics.ts";
import { unitOf, type OntologyRuntime } from "./runtime.ts";
import { canNotifyOthers, computeHits, ruleEdges, ruleOwnersOf, ruleQuota, stepStates, zonedTime, type EdgeState, type Hits } from "./rules.ts";
import type { DailySource } from "./segments.ts";
import { schedulerNow } from "../engine/scheduler.ts";
import { metricTimeless, runtimeTimeLookup } from "../../shared/ontology/metric-time.ts";

/** 试跑最多花多长时间（逐天算的部分） */
export const BACKTEST_BUDGET_MS = 40_000;
/** 确认卡上最多列几次提醒、每次几个对象 */
const FIRES_MAX = 10;
const OBJECTS_PER_FIRE = 5;
const CURRENT_MAX = 5;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const BACKTEST_FAILED = msg("试跑没能完成：{reason}");
/** 带 stock() 的规则：库存只有当前值，不按历史回测，写现在的状态 */
const STOCK_NOW = msg("库存只有当前值，没法按历史回测；{now}");
const STOCK_NOW_UNITS = msg("现在可售 {n} 件，{state}");
const STOCK_STATE_MET = msg("已满足条件");
const STOCK_STATE_UNMET = msg("不满足条件");
const STOCK_NOW_MATCHED = msg("现在符合条件的有 {n} 个");
/** 条件里的数不按天算（挂的类型没有时间属性、用到的指标都不按期间算：落地页区块是这一版上线以来的累计）：回放过去 30 天只会把今天的数重复 30 遍 */
const TIMELESS_NOW = msg("这条规则看的是现在的累计数，没有按天的历史，没法按过去 30 天回测；{now}");
const STOCK_NOW_NONE = msg("现在没有符合条件的");

// ---------------------------------------------------------------- 试跑

/**
 * 最近 days 天的回放：每天在规则的检查时间（本体时区）算一次命中，按边沿与防抖数提醒次数。
 * 第一个点只记基线；返回每次提醒的对象（负责人在 owners 里，按 notify 是否含 owner 由调用方决定要不要取）。
 */
export async function backtestRule(
  ctx: Context,
  rt: OntologyRuntime,
  rule: { when: RuleWhen; check?: string; ontologyId: string; createdBy: string; then?: RuleThen[] },
  tz: string,
  now: number,
  o: { days?: number; budgetMs?: number; signal?: AbortSignal; clock?: () => number } = {},
): Promise<{ days: number; fires: { at: number; day: string; oids: string[] }[]; titles: Map<string, string>; type: string | null }> {
  const days = o.days ?? RULE_BACKTEST_DAYS;
  const c = parseRuleCheck(rule.check ?? RULE_DEFAULTS.check);
  const [hour, minute] = c && !c.hourly ? [c.hour, c.minute] : [Number(RULE_DEFAULTS.check.slice(6, 8)), Number(RULE_DEFAULTS.check.slice(9, 11))];
  const today = dateInZone(now, tz);
  // 第一个点是基线：再往前一天
  // 最近 days 次已经过去的检查（今天的检查时间还没到就从昨天往回数），再往前一次当基线
  const points = Array.from({ length: days + 2 }, (_, i) => addDays(today, i - days - 1))
    .map((day) => ({ day, at: zonedTime(day, hour, minute, tz) }))
    .filter((p) => p.at <= now)
    .slice(-(days + 1));
  if (!points.length) return { days: 0, fires: [], titles: new Map(), type: null };
  const daily = dailySource(ctx, rt, { from: addDays(points[0].day, -DAYS_IN_ROW_LOOKBACK - 1), to: addDays(points.at(-1)!.day, -1) }, o.signal);
  const clock = o.clock ?? Date.now;
  const started = clock();
  const states = new Map<string, EdgeState>();
  const titles = new Map<string, string>();
  const fires: { at: number; day: string; oids: string[] }[] = [];
  const leave = "segment" in rule.when && rule.when.on === "leave";
  // 按状态提醒（指标、临时条件默认）：每次检查都提醒当时符合的；第一个点仍只当回放的起点
  const state = ruleByState(rule.when, rule.then ?? []);
  let type: string | null = null;
  let seen = 0;
  for (const [i, p] of points.entries()) {
    if (i > 0 && clock() - started > (o.budgetMs ?? BACKTEST_BUDGET_MS)) break;
    const hits: Hits = await computeHits(ctx, rt, { when: rule.when, ontologyId: rule.ontologyId, createdBy: rule.createdBy, lastCheckAt: null }, tz, p.at, o.signal, { daily });
    type ??= hits.type;
    for (const [k, v] of hits.titles) titles.set(k, v);
    const e = ruleEdges({ states, hits: hits.oids, truncated: hits.truncated, leave, baseline: i === 0, now: p.at, state });
    stepStates(states, e, p.at);
    if (e.fire.length) fires.push({ at: p.at, day: p.day, oids: e.fire });
    seen = i;
  }
  return { days: seen, fires, titles, type };
}

/** daysInRow 用的按天指标：同一个指标、同一种分组一次取整段（30 + 14 天），按每天要的范围切 */
function dailySource(ctx: Context, rt: OntologyRuntime, span: DateRange, signal?: AbortSignal): DailySource {
  const cache = new Map<string, Promise<MetricResult>>();
  return async (metric, groupBy, range) => {
    if (range.from < span.from || range.to > span.to) return null;
    const key = `${metric}|${groupBy}`;
    if (!cache.has(key)) cache.set(key, computeMetric(ctx, rt, { metric, period: span, groupBy: [groupBy], grain: "day", groupsMax: 5_000, signal }));
    const res = await cache.get(key)!;
    return { ...res, rows: res.rows.filter((r) => typeof r.group.date === "string" && r.group.date >= range.from && r.group.date <= range.to) };
  };
}

// ---------------------------------------------------------------- 确认卡

/** 现在符合的对象，确认时记成基线（不补发通知）。键 = 会话 + 规则参数；30 分钟有效 */
const baselines = new Map<string, { at: number; oids: string[] }>();
const BASELINE_TTL_MS = 30 * 60_000;
const baselineKey = (sessionId: string, ontologyId: string, when: RuleWhen) => `${sessionId}|${ontologyId}|${createHash("sha256").update(JSON.stringify(when)).digest("hex").slice(0, 16)}`;
export function previewBaseline(sessionId: string, ontologyId: string, when: RuleWhen): string[] | undefined {
  const k = baselineKey(sessionId, ontologyId, when);
  const hit = baselines.get(k);
  if (!hit || Date.now() - hit.at > BASELINE_TTL_MS) return undefined;
  return hit.oids;
}
function rememberBaseline(sessionId: string, ontologyId: string, when: RuleWhen, oids: string[]): void {
  if (baselines.size > 500) baselines.delete(baselines.keys().next().value!);
  baselines.set(baselineKey(sessionId, ontologyId, when), { at: Date.now(), oids });
}

async function userNames(ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await repo(Users).find({ where: { id: In(list) }, select: { id: true, name: true, email: true } });
  return new Map(rows.map((u) => [u.id, u.name || u.email || u.id]));
}

/** 规则用到的数据来自哪些平台、每次检查大约几次调用（每个指标查询 × 来源平台数；只用 Kumi 里的数据时 native） */
function sourcesOf(rt: OntologyRuntime, cat: ReadableCatalog, when: RuleWhen): RulePreviewData["sources"] {
  if ("gap" in when) return null;
  const typeNames = new Set<string>();
  let queries = 0;
  const metricTypesOf = (name: string) => {
    const m = rt.metrics.get(name) ?? [...rt.metrics.values()].find((x) => x.name.endsWith(`.${name}`) || x.def.name === name);
    if (!m) return;
    queries++;
    for (const t of metricTypes(m.def, cat.def, cat.core)) typeNames.add(t);
  };
  if ("metric" in when) metricTypesOf(when.metric.name);
  else {
    const seg = "segment" in when ? rt.segments?.get(when.segment) : null;
    const on = seg ? seg.on : "where" in when ? when.type : null;
    const where = seg ? seg.def.where : "where" in when ? when.where : "";
    const parsed = tryParseExpr(where);
    const calls = "expr" in parsed ? exprCalls(parsed.expr) : { metrics: [], daysInRow: [] };
    for (const m of [...new Set([...calls.metrics.map((x) => x.name), ...calls.daysInRow.map((x) => x.name)])]) metricTypesOf(seg?.metrics[m] ?? m);
    if (on) typeNames.add(on);
  }
  const platforms = new Set<string>();
  for (const n of typeNames) {
    const t = rt.types.get(n) ?? [...rt.types.values()].find((x) => x.name === n || x.name.endsWith(`.${n}`));
    if (t && t.origin === "source") for (const p of typePlatforms(t)) platforms.add(p);
  }
  if (!platforms.size) return { native: true };
  return { platforms: [...platforms], calls: Math.max(1, queries) * platforms.size };
}

/**
 * 试跑报错里的标识名换成显示名（真实模型走查 11 严重 3：「不能按 store_event 分组（可以按：store, store.city, event_name）」）：
 * 类型名 → 类型标题；「类型或关系.属性」→「标题 · 属性标题」；属性名 → 属性标题；逗号隔开的列表逐个换。认不出的原样。
 */
export function readableParams(rt: OntologyRuntime, params: Record<string, string | number>): Record<string, string | number> {
  const typeOf = (n: string) => rt.types.get(n) ?? [...rt.types.values()].find((t) => t.name.endsWith(`.${n}`));
  const linkOf = (n: string) => rt.links.get(n) ?? [...rt.links.values()].find((l) => l.name.endsWith(`.${n}`));
  const propTitle = (n: string) => {
    for (const t of rt.types.values()) {
      const p = t.properties.find((x) => x.name === n && !x.retired);
      if (p) return p.title || n;
    }
    return null;
  };
  const one = (raw: string): string => {
    const v = raw.trim();
    // 可选维度带了给模型看的说明（「product（商品：每个商品一行，同名的也分开）」，metrics.ts 的 dimensionGuide）：给人看只写标题
    const guided = /^([a-z][a-z0-9_.]*)（.*）$/s.exec(v);
    if (guided) return one(guided[1]);
    if (!/^[a-z][a-z0-9_.]*$/.test(v)) return raw;
    if (v === "date") return msg("日期");
    const ty = typeOf(v);
    if (ty) return ty.title || v;
    const dot = v.lastIndexOf(".");
    if (dot > 0) {
      const head = v.slice(0, dot);
      const tail = v.slice(dot + 1);
      const ht = typeOf(head);
      const hl = ht ? null : linkOf(head);
      const target = ht ?? (hl ? rt.types.get(hl.toType) : undefined);
      if (target) return `${ht?.title || hl?.title || head} · ${target.properties.find((p) => p.name === tail)?.title || tail}`;
    }
    return propTitle(v) ?? raw;
  };
  return Object.fromEntries(Object.entries(params).map(([k, val]) => [k, typeof val === "string" ? val.split(/,\s*/).map(one).join(val.includes(",") ? "、" : "") : val]));
}

export type RulePreviewInput = {
  op: RulePreviewData["op"];
  ruleId?: string;
  ontologyId: string;
  ontologyName: string;
  draft: RuleDraft & { title: string };
  /** 改规则：改之前的样子（句子写「改之前」） */
  before?: RuleDraft;
  /** 运行规则的人（创建者）；看的人能不能通知别人 */
  createdBy: string;
  level: Parameters<typeof canNotifyOthers>[0];
  tz: string;
  rt: OntologyRuntime;
  locale: Locale;
  /** Agent 名字（then.agent 里的 id → 名字） */
  agentName: (id: string) => string | undefined;
  /** 「同时请 Agent 分析」的候选（没开的时候卡上可以打开） */
  agentOption?: { id: string; name: string };
  sessionId: string;
  /** 只要一句话（暂停 / 恢复），不试跑 */
  sentenceOnly?: boolean;
  /** 同一个对话里上一版卡上的句子（条件变了时写在卡上） */
  previous?: TextMsg;
  /** 试跑遇到改得了的错误（接口 4xx：条件、分组写错）时调它：确认卡不出，原因交给模型先改好（真实模型走查 11 严重 3） */
  onFixable?: (e: ApiError, readable: string) => never;
  signal?: AbortSignal;
  now?: number;
  /** 改别人的规则：原运行身份的名字；switches = 改了要做的事、确认后改为以看卡的人的身份运行（这时 createdBy 已经是看卡的人） */
  runAs?: { fromName: string; switches: boolean };
};

/** 条件按主键钉住的对象（「handle == 'boots-reginapro-black'」→ 商品「[Regina Pro] …」）：最多 5 件；商品带现在的可售库存 */
async function watchedObjects(ctx: Context, rt: OntologyRuntime, type: string, where: string, signal?: AbortSignal): Promise<RulePreviewData["watching"]> {
  const t = rt.types.get(type) ?? [...rt.types.values()].find((x) => x.name.endsWith(`.${type}`));
  const parsed = tryParseExpr(where);
  if (!t || !("expr" in parsed) || t.primaryKey.length !== 1) return undefined;
  const pk = t.primaryKey[0];
  const { pinnedWhere } = await import("./segments.ts");
  const pinned = pinnedWhere(parsed.expr)?.[pk];
  if (pinned === undefined) return undefined;
  const keys = (pinned && typeof pinned === "object" && "in" in pinned ? (pinned as { in: unknown[] }).in : [pinned]).slice(0, 5);
  let rows: Record<string, unknown>[];
  if (t.origin === "native") {
    const { queryObjects } = await import("./objects.ts");
    rows = (await queryObjects(ctx, rt, t.name, { where: { [pk]: { in: keys } }, limit: 5 })).rows as Record<string, unknown>[];
  } else {
    const { fetchLive } = await import("./live.ts");
    rows = (await fetchLive(ctx, rt, t.name, { where: { [pk]: keys.length === 1 ? keys[0] : { in: keys } }, signal })).rows;
  }
  let stocks: Map<string, { available: number | null }> | null = null;
  if (t.name === "product" && exprCalls(parsed.expr).stock) {
    const { productStocks } = await import("./context/stock.ts");
    stocks = (await productStocks(ctx, rt, keys.map(String), { signal }).catch(() => null))?.stocks ?? null;
  }
  return keys.map((k) => {
    const row = rows.find((r) => String(r[pk]).toLowerCase() === String(k).toLowerCase());
    const st = stocks?.get(String(k).trim().toLowerCase());
    return { type: t.title || t.name, title: row ? String(row[t.titleProperty] ?? k) : String(k), key: String(k), ...(stocks ? { stock: st?.available ?? null } : {}) };
  });
}

export async function rulePreview(ctx: Context, p: RulePreviewInput): Promise<PreviewView> {
  const u = unitOf(p.rt, p.ontologyId);
  const cat: ReadableCatalog = { def: u?.def ?? { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] }, core: u?.layer === "scenario" ? (p.rt.core?.def ?? null) : null };
  const names = await userNames([p.createdBy, ...p.draft.then.flatMap((t) => ("notify" in t ? t.notify : []))]);
  const nameOpts: RuleNames = { user: (id) => names.get(id), agent: p.agentName, ...(ctx.userId !== p.createdBy && names.get(p.createdBy) ? { creator: names.get(p.createdBy) } : {}) };
  // 自动执行先试运行（设计 2026-11-01）：卡上的句子与保存后一致（服务端 withRuleTrial 决定，改规则时没变的沿用原来的）
  // 暂停 / 恢复：用规则现在存的（试运行与否原样）；建 / 改：按保存时的规则算
  const trialThen = p.op === "pause" || p.op === "resume" ? p.draft.then : withRuleTrial(p.draft.then, p.before?.then);
  const sentence = toMsg(rulePhrase({ ...p.draft, then: trialThen }, cat, nameOpts));
  const now = p.now ?? schedulerNow();
  const w = p.draft.when;
  const notifies = p.draft.then.filter((t): t is { notify: string[] } => "notify" in t).flatMap((t) => t.notify);
  const ruleType = "segment" in w ? (p.rt.segments?.get(w.segment)?.on ?? null) : "where" in w ? w.type : "metric" in w ? (w.metric.of ?? null) : null;
  const hasOwner = !!ruleType && !!(p.rt.types.get(ruleType) ?? [...p.rt.types.values()].find((x) => x.name.endsWith(`.${ruleType}`)))?.owner;

  let backtest: RulePreviewData["backtest"] = null;
  let current: RulePreviewData["current"] = null;
  const whereText = "where" in w ? w.where : null;
  const whereType = "where" in w ? w.type : null;
  const watching = whereText && whereType && !p.sentenceOnly ? await watchedObjects(asUser(ctx), p.rt, whereType, whereText, p.signal).catch(() => undefined) : undefined;
  // 条件里有 stock()（库存只有当前值）：不按过去 30 天回放（回放出来永远是「一次也不会提醒」），写现在的状态
  const condText = whereText ?? ("segment" in w ? (p.rt.segments?.get(w.segment)?.def.where ?? null) : null);
  const condExpr = condText ? tryParseExpr(condText) : null;
  const stockOnly = !!condExpr && "expr" in condExpr && exprCalls(condExpr.expr).stock;
  const timelessOnly = (() => {
    if (!condExpr || !("expr" in condExpr) || !("where" in w || "segment" in w)) return false;
    const on = "where" in w ? w.type : p.rt.segments?.get(w.segment)?.def.on;
    const t = on ? (p.rt.types.get(on) ?? [...p.rt.types.values()].find((x) => x.name.endsWith(`.${on}`))) : undefined;
    if (!t || t.timeProperty) return false;
    const look = runtimeTimeLookup(p.rt);
    return exprCalls(condExpr.expr).metrics.every((c) => {
      const m = look.metric(c.name);
      return !!m && metricTimeless(m, look);
    }) && exprCalls(condExpr.expr).daysInRow.length === 0;
  })();
  if (!p.sentenceOnly && !("gap" in w)) {
    const user = asUser(ctx);
    try {
      const hits = await computeHits(user, p.rt, { when: w, ontologyId: p.ontologyId, createdBy: p.createdBy, lastCheckAt: null }, p.tz, now, p.signal);
      current = { count: hits.oids.size, titles: [...hits.oids].slice(0, CURRENT_MAX).map((oid) => hits.titles.get(oid) ?? oid), truncated: hits.truncated, ...(ruleByState(w, p.draft.then) ? { byState: true as const } : {}) };
      rememberBaseline(p.sessionId, p.ontologyId, w, [...hits.oids]);
      if (timelessOnly && !stockOnly) {
        backtest = { currentOnly: { message: TIMELESS_NOW, params: { now: hits.oids.size > 0 ? { message: STOCK_NOW_MATCHED, params: { n: hits.oids.size } } : { message: STOCK_NOW_NONE } } } };
      } else if (stockOnly) {
        const one = watching?.length === 1 && typeof watching[0].stock === "number" ? watching[0] : null;
        const met = hits.oids.size > 0;
        const nowMsg: TextMsg = one
          ? { message: STOCK_NOW_UNITS, params: { n: one.stock!.toLocaleString("en-US"), state: { message: met ? STOCK_STATE_MET : STOCK_STATE_UNMET } } }
          : met
            ? { message: STOCK_NOW_MATCHED, params: { n: hits.oids.size } }
            : { message: STOCK_NOW_NONE };
        backtest = { currentOnly: { message: STOCK_NOW, params: { now: nowMsg } } };
      } else {
        const bt = await backtestRule(user, p.rt, { when: w, check: p.draft.check, ontologyId: p.ontologyId, createdBy: p.createdBy, then: p.draft.then }, p.tz, now, { signal: p.signal });
        const shown = bt.fires.slice(-FIRES_MAX).reverse();
        const owners = notifies.includes("owner") && bt.type ? await ruleOwnersOf(user, p.rt, bt.type, [...new Set(shown.flatMap((f) => f.oids.slice(0, OBJECTS_PER_FIRE)))]).catch(() => new Map<string, string | null>()) : new Map<string, string | null>();
        const ownerNames = await userNames([...owners.values()].filter((x): x is string => !!x));
        const result: RuleBacktest = {
          days: bt.days,
          count: bt.fires.reduce((n, f) => n + f.oids.length, 0),
          fires: shown.map((f) => ({
            day: f.day,
            objects: f.oids.slice(0, OBJECTS_PER_FIRE).map((oid) => {
              const owner = owners.get(oid);
              return { title: bt.titles.get(oid) ?? oid, ...(owner ? { owner: ownerNames.get(owner) ?? "" } : {}) };
            }),
            more: Math.max(0, f.oids.length - OBJECTS_PER_FIRE),
          })),
        };
        backtest = result;
      }
    } catch (raw) {
      log.warn("自动规则试跑失败", { err: raw });
      // 表达式 / 期间写错（ExprError，例如不认识的期间）：也是改得了的接口错误，参数要带上（走查 12 N5：原因里露出「{period}」占位符）
      const e = raw instanceof ExprError ? new ApiError(400, raw.message, { params: raw.params as Record<string, string | number> }) : raw;
      // 接口错误：原因也是结构（按界面语言翻），参数里的标识名换成显示名；其余是原始报错，原样
      const params = e instanceof ApiError && e.params ? readableParams(p.rt, Object.fromEntries(Object.entries(e.params).filter((x): x is [string, string | number] => x[1] !== null && x[1] !== undefined))) : undefined;
      if (e instanceof ApiError && e.status < 500 && p.onFixable) p.onFixable(e, translate("zh", e.source, params));
      const reason: string | TextMsg = e instanceof ApiError ? { message: e.source, ...(params ? { params } : {}) } : String(e instanceof Error ? e.message : e).slice(0, 200);
      const note: TextMsg = { message: BACKTEST_FAILED, params: { reason } };
      backtest = { failed: note };
    }
  }

  const agentThen = p.draft.then.find((t): t is { agent: string; ask: string } => "agent" in t);
  const limits = { ...RULE_DEFAULTS.limits, ...(p.draft.limits ?? {}) };
  // 费用上限与实际执行的额度同一个来源（takeAgentRun）：每条规则每天 min(规则的, 默认上限)，工作空间每天按套餐（ruleQuota，计费 B12）；
  // 每条规则的次数不会超过工作空间的。套餐不含请 Agent 分析时工作空间是 0
  const showQuota = p.op === "create" || p.op === "update";
  const workspaceRuns = showQuota ? await ruleQuota(ctx.workspaceId, "agentRunsPerDay") : null;
  const perRule = Math.min(limits.agentRunsPerDay, RULE_DEFAULTS.limits.agentRunsPerDay, workspaceRuns ?? Infinity);
  const agent = agentThen
    ? { id: agentThen.agent, name: p.agentName(agentThen.agent) ?? "", on: true, perDay: perRule, ask: agentThen.ask ?? "" }
    : p.agentOption && canNotifyOthers(p.level)
      ? { id: p.agentOption.id, name: p.agentOption.name, on: false, perDay: perRule, ask: "" }
      : undefined;
  const autoActions = p.draft.then.filter((t): t is Extract<RuleThen, { action: string }> => "action" in t && t.mode === "auto");
  const auto = autoActions.length
    ? {
        actions: autoActions.map((t) => p.rt.actions.get(t.action)?.title ?? [...p.rt.actions.values()].find((a) => a.name.endsWith(`.${t.action}`))?.title ?? t.action),
        platforms: [...new Set(autoActions.flatMap((t) => {
          const a = p.rt.actions.get(t.action) ?? [...p.rt.actions.values()].find((x) => x.name.endsWith(`.${t.action}`));
          const ty = a?.on ? (p.rt.types.get(a.on) ?? [...p.rt.types.values()].find((x) => x.name.endsWith(`.${a.on}`))) : undefined;
          return ty ? typePlatforms(ty) : [];
        }))],
        ...(ruleInTrial(trialThen) ? { trial: true as const } : {}),
      }
    : undefined;
  const data: RulePreviewData = {
    op: p.op,
    ...(p.ruleId ? { ruleId: p.ruleId } : {}),
    ...(p.runAs ? { runAs: p.runAs } : {}),
    ontology: { id: p.ontologyId, name: p.ontologyName },
    title: p.draft.title,
    sentence,
    ...(p.before ? { before: toMsg(rulePhrase(p.before, cat, nameOpts)) } : {}),
    knobs: ruleKnobsPhrase(p.draft, cat).map((k) => ({ ...k, label: toMsg(k.label) })),
    ...(whereText !== null && whereType ? { where: { text: whereText, knobs: segmentKnobsPhrase({ on: whereType, where: whereText }, cat).map((k) => ({ ...k, label: toMsg(k.label) })) } } : {}),
    backtest,
    current,
    recipients: { canOthers: canNotifyOthers(p.level), owner: notifies.includes("owner"), hasOwner },
    ...(agent ? { agent } : {}),
    ...(auto ? { auto } : {}),
    sources: sourcesOf(p.rt, cat, w),
    ...(p.previous && JSON.stringify(p.previous) !== JSON.stringify(sentence) ? { previous: p.previous } : {}),
    ...(watching?.length ? { watching } : {}),
    // 试跑没能完成就不能开始运行：确认按钮禁用，写原因
    ...(backtest && "failed" in backtest ? { blocked: backtest.failed } : {}),
    ...(showQuota && workspaceRuns !== null ? { quota: { perRule, workspace: workspaceRuns } } : {}),
  };
  // 能改的：阈值 / 天数 / 检查时间 → /when、/check；收件人与请 Agent 分析 → /then。暂停 / 恢复没有可改的
  const editable = p.op === "pause" || p.op === "resume" ? [] : ["/when", "/check", "/then"];
  return { component: "ontology_rule", data: data as unknown as Record<string, unknown>, impact: [], editable, schema: RULE_ARGS_SCHEMA, fields: {}, warnings: [] };
}

/** 修改后执行时校验参数用的 schema（宽松：形状由 createRule / updateRule 的校验把关） */
export const RULE_ARGS_SCHEMA: Record<string, unknown> = { type: "object", properties: { when: { type: "object" }, check: { type: "string" }, then: { type: "array" } } };

