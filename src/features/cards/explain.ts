/**
 * 卡片出处的「怎么算的」（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：口径 · 范围 · 数据三行的文字（纯函数，便于测试）。
 * 数据来自 show_card 出处的 metric.explain（compute_metric 结果 + 只给界面的 details，shared/ontology/trust.ts）。
 * 没有独立核对的结果，所以不写「核对」这一行；技术标识只放最底下一行灰字。loc 默认是界面语言（测试里可以指定）。
 */
import type { CardSourceInfo } from "../../../shared/cards/types";
import type { MetricExplain, TrustFormula } from "../../../shared/ontology/trust.ts";
import { perspectiveLabel } from "../../../shared/ontology/labels.ts";
import { msg, translate, LOCALE_TAG, type Locale } from "../../../shared/i18n/index.ts";
import { locale } from "@/lib/i18n";
import { gapDays, gapLine } from "./gaps";
import { basisStatusNow } from "./basisState";

export { gapDays };

type Metric = NonNullable<CardSourceInfo["metric"]>;
const list = (items: string[], loc: Locale) => items.join(loc === "en" ? ", " : "、");

/** 2026-10-08 → 10/8（不是今年的带年份） */
export function shortDate(ymd: string, loc: Locale = locale(), now = Date.now()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const sameYear = Number(m[1]) === new Date(now).getUTCFullYear();
  try {
    return new Intl.DateTimeFormat(LOCALE_TAG[loc], { ...(sameYear ? {} : { year: "numeric" }), month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
  } catch {
    return ymd;
  }
}

/** 时区的叫法（Asia/Shanghai → 中国标准时间 / China Standard Time）；认不出时原样 */
export function timeZoneName(tz: string, loc: Locale = locale()): string {
  try {
    const part = new Intl.DateTimeFormat(LOCALE_TAG[loc], { timeZone: tz, timeZoneName: "long" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
    return part?.value || tz;
  } catch {
    return tz;
  }
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000) + 1;

/** 10/8–10/14（7 天） */
export function periodRange(p: { from: string; to: string }, loc: Locale = locale()): string {
  if (p.from === p.to) return shortDate(p.from, loc);
  return translate(loc, msg("{from}–{to}（{n} 天）"), { from: shortDate(p.from, loc), to: shortDate(p.to, loc), n: daysBetween(p.from, p.to) });
}

const AGG: Record<string, string> = {
  sum: msg("{metric} = 「{on}」的「{property}」之和"),
  avg: msg("{metric} = 「{on}」的「{property}」平均值"),
  min: msg("{metric} = 「{on}」的「{property}」最小值"),
  max: msg("{metric} = 「{on}」的「{property}」最大值"),
  count_distinct: msg("{metric} = 「{on}」的「{property}」有几种"),
};

/** 口径的算法：「ROAS = 转化价值 ÷ 花费」「可售库存 = 「商品款式」的「可售数量」之和」 */
export function formulaText(f: TrustFormula, metric: string, loc: Locale = locale()): string {
  if (f.kind === "ratio") return translate(loc, f.multiplier === 100 ? msg("{metric} = {numerator} ÷ {denominator} × 100") : msg("{metric} = {numerator} ÷ {denominator}"), { metric, numerator: f.numerator, denominator: f.denominator });
  if (f.kind === "derived") return translate(loc, msg("{metric} 由 {parts} 算出"), { metric, parts: list(f.parts, loc) });
  if (f.agg === "count" || !f.property) return translate(loc, msg("{metric} = 「{on}」的个数"), { metric, on: f.on });
  return translate(loc, AGG[f.agg] ?? msg("{metric} = 按「{on}」的「{property}」汇总"), { metric, on: f.on, property: f.property });
}

/** 口径这一行算法后面的那半句：数是谁报的（平台口径 / 自有口径）+ 度量或指标的业务说明 */
export function basisSentence(m: Metric, loc: Locale = locale()): string {
  const who =
    m.perspective === "platform"
      ? translate(loc, msg("数字是平台自己报的（{label}）"), { label: perspectiveLabel(m, loc) })
      : translate(loc, msg("按我们自己的数据算（{label}）"), { label: perspectiveLabel(m, loc) });
  const f = m.explain?.formula;
  const why = f?.kind === "agg" && f.condition ? f.condition : m.summary;
  // i18n-ignore：句号按语言（中日「。」、英文「. 」）
  return why ? `${who}${loc === "en" ? ". " : "。"}${why}` : who;
}

const GRAIN: Record<string, string> = { day: msg("每天一行"), week: msg("每周一行"), month: msg("每月一行") };

/** 条件筛选（服务端写成「contains Regina Pro」「gt 100」）→ 业务话；不是条件的（维度值）返回 null */
const CONDITION: Record<string, string> = {
  contains: msg("只算{title}含「{value}」"),
  startsWith: msg("只算{title}以「{value}」开头"),
  ne: msg("不算{title}是「{value}」的"),
  nin: msg("不算{title}是「{value}」的"),
  gt: msg("只算{title}大于 {value}"),
  gte: msg("只算{title}不低于 {value}"),
  lt: msg("只算{title}小于 {value}"),
  lte: msg("只算{title}不高于 {value}"),
};
const OP_ALIAS: Record<string, string> = { ">": "gt", ">=": "gte", "<": "lt", "<=": "lte", "!=": "ne" };
function conditionOf(v: string): { op: string; value: string } | null {
  const m = /^(contains|startsWith|ne|nin|gt|gte|lt|lte|>=|<=|!=|>|<) (.+)$/s.exec(v);
  if (!m) return null;
  return { op: OP_ALIAS[m[1]] ?? m[1], value: m[2] };
}

/** 范围这一行：期间（或「现在的数」）、时区、分组、筛选 */
export function scopeParts(e: MetricExplain, loc: Locale = locale()): string[] {
  const out: string[] = [];
  if (e.current) out.push(translate(loc, msg("现在的数（不按日期）")));
  else if (e.period) out.push(periodRange(e.period, loc));
  if (e.grain && GRAIN[e.grain]) out.push(translate(loc, GRAIN[e.grain]));
  if (e.timezone && !e.current) out.push(timeZoneName(e.timezone, loc));
  if (e.groupBy?.length) out.push(translate(loc, msg("按「{dims}」分组"), { dims: list(e.groupBy, loc) }));
  const featured = e.featured?.picked.length ? e.featured : null;
  // 商品名后面带链接名：同名的几件看得出是哪件
  if (featured) out.push(translate(loc, msg("按「{record}」记录只算「{title}」"), { record: featured.record?.type ?? "", title: list(featured.picked.map((p) => (p.handle ? translate(loc, msg("{title}（{handle}）"), { title: p.title, handle: p.handle }) : p.title)), loc) }));
  for (const f of e.filters ?? []) {
    if (featured && f.values.every((v) => featured.picked.some((p) => p.oid === v || p.title === v))) continue;
    const title = f.title === "segment" ? translate(loc, msg("分群")) : f.title;
    // 认不出名字的对象（编号）写「某个商品」，不露编号
    const named = f.values.filter(Boolean);
    const conds = named.map(conditionOf);
    if (!named.length) out.push(translate(loc, msg("只算某个{title}"), { title }));
    else if (conds.every(Boolean)) out.push(list(conds.map((c) => translate(loc, CONDITION[c!.op], { title, value: c!.value })), loc));
    else out.push(translate(loc, msg("只算{title}「{values}」"), { title, values: list(sameTitleOnce(named, loc), loc) }));
  }
  if (!featured && !e.filters?.length) out.push(translate(loc, msg("没有别的筛选")));
  return out;
}

/**
 * 同名的几件只写一次名称、后面跟各自的链接名（真实复测 r6 q4b：6 件同名商品的全名加链接名逐一列出，太长）：
 * 「[Regina Pro] …ショートブーツ（boots-reginapro-black）」×6 → 「[Regina Pro] …ショートブーツ（boots-reginapro-black、boots-reginapro-silvergrey…）」
 */
export function sameTitleOnce(values: string[], loc: Locale = locale()): string[] {
  const parse = (v: string) => /^(.*\S)\s*[（(]([^（）()]+)[)）]$/.exec(v);
  const groups = new Map<string, string[]>();
  const order: string[] = [];
  for (const v of values) {
    const m = parse(v);
    const key = m ? m[1] : v;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    if (m) groups.get(key)!.push(m[2]);
  }
  return order.map((k) => {
    const tails = groups.get(k)!;
    return tails.length ? translate(loc, msg("{title}（{handle}）"), { title: k, handle: list(tails, loc) }) : k;
  });
}

/** 时间 → 11:58（不是今天的带日期） */
export function clock(ms: number, loc: Locale = locale(), now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now).toDateString() === d.toDateString();
  try {
    return new Intl.DateTimeFormat(LOCALE_TAG[loc], { ...(today ? {} : { month: "numeric", day: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  } catch {
    return d.toISOString();
  }
}

/** 没取全时写取到多少（出处那一行的提醒与「数据」这一行共用）；取全了返回 null。合计类写「数字偏小」，比率、平均这类写「只算了取到的部分，可能和全量有出入」 */
export function incompleteText(m: Metric, loc: Locale = locale()): string | null {
  // 同步数据还没覆盖整段（S 按需同步）：只含哪天以后
  const sp = m.syncPartial;
  const span = sp ? (sp.to ? translate(loc, msg("{from}–{to}"), { from: shortDate(sp.from, loc), to: shortDate(sp.to, loc) }) : translate(loc, msg("{from} 起"), { from: shortDate(sp.from, loc) })) : "";
  const eta = sp?.etaSeconds ? translate(loc, msg("，预计还要约 {minutes} 分钟"), { minutes: Math.max(1, Math.round(sp.etaSeconds / 60)) }) : "";
  const step = sp?.grainFrom ? translate(loc, sp.grainFrom === "month" ? (sp.grainTo === "day" ? msg("（已同步的不到两个月，先按天给出）") : msg("（已同步的不到两个月，先按周给出）")) : msg("（已同步的不到两周，先按天给出）")) : "";
  const sync = sp ? (sp.backfilling ? translate(loc, msg("还在同步历史数据：这次只算了 {span}{step}{eta}"), { span, step, eta }) : translate(loc, msg("只同步了这一段：这次只算了 {span}{step}"), { span, step })) : null;
  const e = m.explain;
  if (!e) return sync ?? (m.truncated ? translate(loc, msg("没取全，数字偏小")) : null);
  if (e.complete) return sync;
  const effect = translate(loc, e.summable === false ? msg("只算了取到的部分，可能和全量有出入") : msg("数字偏小"));
  const parts: string[] = [];
  const c = e.coverage;
  if (c) {
    const rows = c.rows.toLocaleString(LOCALE_TAG[loc]);
    const reason =
      c.reason === "partial"
        ? translate(loc, msg("有一部分数据这次没取到"))
        : c.reason === "deadline" && c.ratio
          ? translate(loc, msg("时限内只取到约 {percent}（{rows} 条）"), { percent: `${Math.round(c.ratio * 100)}%`, rows })
          : c.through
            ? translate(loc, msg("只覆盖到 {through}"), { through: shortDate(c.through, loc) })
            : translate(loc, msg("只取到 {rows} 条"), { rows });
    parts.push(translate(loc, msg("没取全：{reason}，{effect}"), { reason, effect }));
  } else if (m.truncated) parts.push(translate(loc, msg("没取全，{effect}"), { effect }));
  // 只取到一部分 / 完全没取到的日子不给数（fix/live-partial-1016）：写明是哪几天
  const g = gapDays(e);
  const days = gapLine([...g.partial, ...g.missing], new Map([...g.missing.map((d) => [d, "missing"] as const), ...g.partial.map((d) => [d, "partial"] as const)]), loc);
  if (days) parts.push(days);
  if (e.failedSources?.length) parts.push(translate(loc, msg("{sources} 这次没取到，结果里不含它"), { sources: list(e.failedSources, loc) }));
  if (sync) parts.unshift(sync);
  return parts.length ? parts.join(translate(loc, msg("；"))) : null;
}

/** 数据这一行：从哪取的、什么时候取的、取全了没有、是不是缓存 */
export function dataText(m: Metric, loc: Locale = locale(), now = Date.now()): { text: string; warn: string | null } {
  const parts: string[] = [];
  if (m.mode === "live") {
    parts.push(m.platforms.length ? translate(loc, msg("实时从 {platforms} 取"), { platforms: list(m.platforms, loc) }) : translate(loc, msg("实时取")));
    // 复用了短期缓存时只说「N 秒前取的」，不再同时写取数时刻（一种说法）
    const age = m.explain?.cacheAgeSeconds;
    // 只说多久前取的，不讲缓存策略（乔布斯评审 P2-4）
    if (age !== undefined && age > 0) parts.push(age < 60 ? translate(loc, msg("{n} 秒前取的"), { n: age }) : translate(loc, msg("{n} 分钟前取的"), { n: Math.floor(age / 60) }));
    else if (m.fetchedAt) parts.push(translate(loc, msg("{time} 取的"), { time: clock(m.fetchedAt, loc, now) }));
  } else if (m.synced) {
    // 同步到 Kumi 的来源数据（S 按需同步）
    parts.push(m.platforms.length ? translate(loc, msg("同步到 Kumi 的 {platforms} 数据"), { platforms: list(m.platforms, loc) }) : translate(loc, msg("同步到 Kumi 的数据")));
    if (m.asOf) parts.push(translate(loc, msg("截至 {time}"), { time: clock(m.asOf, loc, now) }));
  } else {
    parts.push(translate(loc, msg("团队维护的数据")));
    if (m.asOf) parts.push(translate(loc, msg("截至 {time}"), { time: clock(m.asOf, loc, now) }));
  }
  const warn = incompleteText(m, loc);
  const used = m.explain?.usedOnly;
  if (used?.length) {
    const days = m.explain?.byDate && used.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) ? [...used].sort() : null;
    const span = days ? (days.length > 1 ? `${shortDate(days[0], loc)}–${shortDate(days.at(-1)!, loc)}` : shortDate(days[0], loc)) : null;
    parts.push(span ? translate(loc, msg("这次取数没取全，卡片只用了其中取全的 {days}"), { days: span }) : translate(loc, msg("这次取数没取全，卡片只用了其中取全的那几行")));
  } else if (!warn && m.explain?.complete) parts.push(translate(loc, msg("取全了")));
  return { text: parts.join(" · "), warn };
}

/** 认证的日期：10/20（不是今年的带年份），按本地时区 */
export function certDay(ms: number, loc: Locale = locale(), now = Date.now()): string {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  try {
    return new Intl.DateTimeFormat(LOCALE_TAG[loc], { ...(sameYear ? {} : { year: "numeric" }), month: "numeric", day: "numeric" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** 默认口径的那句说明（来源行标记的悬停、「怎么算的」的「认证」一行共用） */
export const DEFAULT_BASIS_NOTE = msg("按数据包的通行算法算的，团队还没确认");

/**
 * 「认证」一行的说明（T 可信与可控，设计 §1.2）：已认证写谁、何时认证为团队口径（系统身份不写人，离开的成员写「已离开的成员」）；
 * 默认口径写「按数据包的通行算法算的，团队还没确认」；都没有时 null（不显示这一行）。默认口径确认过（basisConfirmed）由调用方先去掉 defaultBasis
 */
export function certificationText(m: Metric, loc: Locale = locale(), now = Date.now()): string | null {
  const c = m.certified;
  if (c) {
    const date = certDay(c.at, loc, now);
    // 认证人是当前用户：写「你」
    if (c.id && c.id === basisStatusNow()?.me) return translate(loc, msg("{name} · {date} 认证为团队口径"), { name: translate(loc, msg("你")), date });
    if (!c.by && !c.left) return translate(loc, msg("{date} 认证为团队口径"), { date });
    return translate(loc, msg("{name} · {date} 认证为团队口径"), { name: c.by ?? translate(loc, msg("已离开的成员")), date });
  }
  return m.defaultBasis ? translate(loc, DEFAULT_BASIS_NOTE) : null;
}

/** 最底下一行灰字：技术标识（指标名、口径版本、本体版本、时区标识） */
export function techLine(m: Metric, loc: Locale = locale()): string {
  return [
    translate(loc, msg("技术细节：指标 {name}"), { name: m.name }),
    translate(loc, msg("口径 v{v}"), { v: m.version }),
    ...(m.ontologyV ? [translate(loc, msg("本体 v{v}"), { v: m.ontologyV })] : []),
    ...(m.explain?.timezone ? [m.explain.timezone] : []),
  ].join(" · ");
}

/**
 * 卡片只引用了结果里的几行（出处的 refRows）：没取全的提示按这几行写（真实复测 r5 q8：第一次算的 9/28–10/11 没取全，卡片只用了
 * 其中取全的 9/28–10/4，另一列用的是补算结果，提示行却按第一次写「10/7、10/9、10/11 没取到」）。
 * 引用的行都取全了：这个出处不再提醒，「数据」一行写明卡片只用了取全的日子；引用到了没取全的行：只列引用到的那几天。
 */
export function narrowSources(sources: CardSourceInfo[]): CardSourceInfo[] {
  return sources.map((s) => {
    const e = s.metric?.explain;
    if (!s.metric || !e || e.complete || !s.refRows?.length || !e.rows?.length || e.failedSources?.length) return s;
    const used = s.refRows.map((i) => e.rows![i]);
    if (used.some((r) => !r)) return s;
    const labels = new Set(used.map((r) => r.label));
    const g = gapDays(e);
    const partial = g.partial.filter((d) => labels.has(d));
    const missing = g.missing.filter((d) => labels.has(d));
    if (used.some((r) => r.incomplete) || partial.length || missing.length)
      return { ...s, metric: { ...s.metric, explain: { ...e, ...(e.coverage ? { coverage: { ...e.coverage, partialDays: partial, missingDays: missing } } : {}) } } };
    return { ...s, metric: { ...s.metric, truncated: false, explain: { ...e, complete: true, usedOnly: used.map((r) => r.label) } } };
  });
}

/** 出处那一行要不要变成提醒色：有指标没取全 */
/**
 * 回填完以后，更早给的部分结果（复评 I5）：去掉「回填中」与预计时间，换成「早先的部分结果」（灰字，sourceNotes 写明完整结果在后面）。
 * 只动带 syncPartial 的出处；没有时原样返回。
 */
export function supersededSources(sources: CardSourceInfo[]): CardSourceInfo[] {
  if (!sources.some((s) => s.metric?.syncPartial?.backfilling)) return sources;
  return sources.map((s) => {
    const sp = s.metric?.syncPartial;
    // 只换回填中途的；同步窗口本来就晚于期间起点的那种（不会补全）照旧写清楚
    if (!sp?.backfilling) return s;
    const { syncPartial: _done, ...metric } = s.metric!;
    return { ...s, metric: { ...metric, syncSuperseded: { from: sp.from, ...(sp.to ? { to: sp.to } : {}) } } };
  });
}
/** 出处里有同步数据还在回填（卡片的提醒写「回填中」，不写「没取全」） */
export const syncingSources = (sources: CardSourceInfo[]): boolean => sources.some((s) => !!s.metric?.syncPartial);
export const anyIncomplete = (sources: CardSourceInfo[]): boolean => sources.some((s) => !!s.metric && incompleteText(s.metric) !== null);

/** 筛选里的对象说法（商品名带链接名），用来区分同一指标的几次计算 */
function filterText(e: MetricExplain | undefined, loc: Locale): string {
  if (!e) return "";
  const picked = e.featured?.picked.map((p) => (p.handle ? translate(loc, msg("{title}（{handle}）"), { title: p.title, handle: p.handle }) : p.title)) ?? [];
  return list([...picked, ...(e.filters ?? []).flatMap((f) => f.values.map((v) => v || translate(loc, msg("某个{title}"), { title: f.title })))].filter((v, i, a) => a.indexOf(v) === i), loc);
}

/**
 * 「怎么算的」里分几块（真实模型走查 10-16：30 天卡引用了 30 天与 7 天两次计算、黑色与黑红两件的可售库存，原来按出处文字去重只剩一块）：
 * 每次计算（步骤）一块；同一指标算了几次时，标题后面写这一块的日期或对象。范围完全一样的重复计算只留一块。
 */
export function explainBlocks(sources: CardSourceInfo[], loc: Locale = locale()): { source: CardSourceInfo; heading: string | null }[] {
  const seen = new Set<string>();
  const ms = sources.filter((s) => {
    if (!s.metric) return false;
    const k = JSON.stringify([s.metric.name, s.metric.version, s.metric.explain ? scopeParts(s.metric.explain, loc) : s.stepId]);
    if (seen.has(s.stepId) || seen.has(k)) return false;
    seen.add(s.stepId);
    seen.add(k);
    return true;
  });
  if (ms.length < 2) return ms.map((source) => ({ source, heading: null }));
  const titleOf = (s: CardSourceInfo) => (s.metric!.display && s.metric!.display.lang === loc ? s.metric!.display.title : s.metric!.title);
  const periodOf = (s: CardSourceInfo) => (s.metric!.explain?.period ? periodRange(s.metric!.explain.period, loc) : "");
  return ms.map((source) => {
    const title = titleOf(source);
    const same = ms.filter((x) => titleOf(x) === title);
    if (same.length < 2) return { source, heading: title };
    const extra = new Set(same.map(periodOf)).size > 1 ? periodOf(source) : new Set(same.map((x) => filterText(x.metric!.explain, loc))).size > 1 ? filterText(source.metric!.explain, loc) : "";
    return { source, heading: extra ? `${title} · ${extra}` : title };
  });
}
