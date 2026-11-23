/**
 * 对话里复用首页「今天」（乔布斯评审 P0-1 / P0-5 / P1-1，fix/jobs-today）：
 *   - todayBrief：读这个人首页「今天」已经算好的那一份（同一口径、同一数字、同样的句子），给对话用。不从头重算：
 *     还没算过（或一天多没算）时才现算一次（与后台同一个 refreshUser，带时限）；
 *   - todayAskOf：这句话是不是从首页「今天」点进来的那一句（「看看 / 准备暂停「X」提醒的 N 个广告活动」、已达成目标的「看看」）——按这个人现在的「今天」
 *     各条生成的按钮句子（中英日）逐字对上才算，找回是哪一条、要做什么；
 *   - 句子与首页同一个 todayView（shared/today.ts），所以首页和对话的说法一字不差。
 * 权限：以这个人自己的身份读（itemsOf 存的就是他自己的检测结果），本体看不到了的不给。
 */
import { repo } from "../db/data-source.ts";
import { HomeToday } from "../db/entities.ts";
import { type Context } from "../store";
import { translate, LOCALES, type Locale } from "../../shared/i18n/index.ts";
import { ymdInZone } from "../../shared/automations.ts";
import { periodPhrase, type FastPeriod } from "../../shared/fast-answer.ts";
import { emptyTodayPrefs, isTodayKind, pickToday, plainMetricTitle, todayGapsView, todayView, type SiteObject, type TodayAsk, type TodayData, type TodayGap, type TodayItem, type TodayPrefs, type Tr } from "../../shared/today.ts";
import { listAssets } from "../assets/repo";
import { schedulerNow } from "../engine/scheduler.ts";

const HOUR = 3_600_000;
/** 首页的结果多旧就不用、现算一次（和首页「当作还没看过」同一个线） */
const STALE_MS = 26 * HOUR;

const json = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
const trOf =
  (locale: Locale): Tr =>
  (s, p) =>
    translate(locale, s, p);

/** 一列数：规则这次算的数（「metric:<指标>@<期间>」/「daysInRow:<指标><比较><值>」），label 是给人看的列名 */
export type BriefColumn = { key: string; label: string; format: "number" | "currency" | "percent" | "ratio" };
export type BriefObject = { oid: string; title: string } & Record<string, number | string | null>;
export type BriefItem = {
  key: string;
  kind: TodayItem["kind"];
  /** 首页上的那一句（同一个 todayView）：回答里照这句说 */
  sentence: string;
  detail: string;
  /** 检测时算出的数（数字的出处） */
  data: Record<string, unknown>;
  /** 规则命中的对象：编号、名字与这次的数（列见 columns） */
  typeTitle?: string;
  count?: number;
  columns?: BriefColumn[];
  objects?: BriefObject[];
  /** 名单之外还有几个（通知最多存 20 个） */
  more?: number;
};
export type TodayBrief = {
  /** 「09:30 看过」 */
  checked: string;
  checkedAt: number | null;
  items: BriefItem[];
  /** 首页没显示出来的其余候选数 */
  others: number;
  /** 这次没取到的数据（展开的那几行）；一行概括在 missingLine */
  missing: string[];
  missingLine: string | null;
  /** 找的那一条不在了（处理过、规则更新了） */
  notFound?: boolean;
};

/** 指标标题：按名字找（传进来的查找函数；找不到用名字本身）。timeless：指标的数不按期间算（落到的度量所在类型都没有时间属性，metric-time.ts；例如落地页区块「这一版上线以来」、此刻的库存），列名不带期间、保留单位括注 */
export type MetricInfo = (name: string) => { title: string; format?: string; timeless?: boolean } | null;

/** 「metric:platform_roas@yesterday」→ 列名「ROAS（昨天）」；「daysInRow:platform_roas<1」→「ROAS < 1 连续天数」 */
export function columnOf(key: string, metric: MetricInfo, locale: Locale): BriefColumn | null {
  const tr = trOf(locale);
  const m = /^metric:([^@]+)@(.+)$/.exec(key);
  if (m) {
    const info = metric(m[1]);
    const f0 = info?.format;
    if (info?.timeless) return { key, label: info.title, format: f0 === "currency" || f0 === "percent" || f0 === "ratio" ? f0 : "number" };
    const title = plainMetricTitle(info?.title ?? m[1].split(".").pop()!);
    const preset = /^(today|yesterday|this_week|last_week|this_month|last_month|last_\d+_days)$/.test(m[2]) ? periodPhrase(m[2] as FastPeriod, locale) : m[2].replace("~", "–");
    const f = info?.format;
    return { key, label: tr("today::{metric}（{period}）", { metric: title, period: preset }), format: f === "currency" || f === "percent" || f === "ratio" ? f : "number" };
  }
  const d = /^daysInRow:(.+?)(<=|>=|==|!=|<|>)(.+)$/.exec(key);
  if (d) {
    const title = plainMetricTitle(metric(d[1])?.title ?? d[1].split(".").pop()!);
    return { key, label: tr("today::{metric} {op} {value} 连续天数", { metric: title, op: d[2], value: d[3] }), format: "number" };
  }
  return null;
}

/** 一条写成给对话用的样子 */
export function briefItemOf(item: TodayItem, o: { locale: Locale; now: number; timeZone?: string; metric: MetricInfo }): BriefItem {
  const v = todayView(item, { tr: trOf(o.locale), locale: o.locale, now: o.now, ...(o.timeZone ? { timeZone: o.timeZone } : {}) });
  const d = item.data;
  const base: BriefItem = { key: item.key, kind: item.kind, sentence: v.title, detail: v.detail, data: {} };
  if (d.kind === "site") return siteBrief(base, d, o.locale);
  if (d.kind !== "rule") {
    const { at: _at, ...rest } = d as TodayData & { at: number };
    void _at;
    return { ...base, data: rest as Record<string, unknown> };
  }
  // 列：对象们这次算过的数，按第一次出现的顺序；同一列名只留一个
  const keys: string[] = [];
  for (const x of d.objects) for (const k of Object.keys(x.values ?? {})) if (!keys.includes(k)) keys.push(k);
  const columns: BriefColumn[] = [];
  for (const k of keys.slice(0, 4)) {
    const c = columnOf(k, o.metric, o.locale);
    if (c && !columns.some((x) => x.label === c.label)) columns.push(c);
  }
  // 列的 key 换成 v1、v2（JSON 路径里不带 @ ~ 这些字）
  const cols = columns.map((c, i) => ({ ...c, src: c.key, key: `v${i + 1}` }));
  const objects: BriefObject[] = d.objects.map((x) => {
    const row: BriefObject = { oid: x.oid, title: x.title };
    for (const c of cols) row[c.key] = typeof x.values?.[c.src] === "number" ? (x.values![c.src] as number) : null;
    return row;
  });
  return {
    ...base,
    data: { ruleTitle: d.title, ontologyId: d.ontologyId, ...(d.prepared ? { prepared: d.prepared } : {}) },
    ...(d.typeTitle ? { typeTitle: d.typeTitle } : {}),
    count: d.count,
    columns: cols.map(({ src: _s, ...c }) => (void _s, c)),
    objects,
    ...(d.count > objects.length ? { more: d.count - objects.length } : {}),
  };
}

/** 广告落地页：活动名单 + 昨天与前 7 天的数（「看看」的表；准备暂停按 oid） */
function siteBrief(base: BriefItem, d: Extract<TodayData, { kind: "site" }>, locale: Locale): BriefItem {
  const tr = trOf(locale);
  // 表头短、不折行：「平时」= 前 7 天（副标题写明「昨天与前 7 天比」）；没到站的看到站率（每 100 次点击有几次到了网站）
  const pct = (v: number | null) => (v === null ? null : v / 100);
  const cols: (BriefColumn & { pick: (x: SiteObject) => number | null })[] =
    d.signal === "bounce"
      ? [
          { key: "v1", label: tr("today::昨天花费"), format: "currency", pick: (x) => x.spend },
          { key: "v2", label: tr("today::昨天跳出率"), format: "percent", pick: (x) => x.bounceRate },
          { key: "v3", label: tr("today::平时跳出率"), format: "percent", pick: (x) => x.baseBounceRate },
          { key: "v4", label: tr("today::昨天到站"), format: "number", pick: (x) => x.visits },
        ]
      : [
          { key: "v1", label: tr("today::昨天花费"), format: "currency", pick: (x) => x.spend },
          { key: "v2", label: tr("today::昨天点击"), format: "number", pick: (x) => x.clicks },
          { key: "v3", label: tr("today::昨天到站"), format: "number", pick: (x) => x.visits },
          { key: "v4", label: tr("today::昨天到站率"), format: "percent", pick: (x) => pct(x.per100) },
          { key: "v5", label: tr("today::平时到站率"), format: "percent", pick: (x) => pct(x.basePer100) },
        ];
  const objects: BriefObject[] = d.objects.map((x) => ({ oid: x.oid, title: x.title, utm: x.utm, ...Object.fromEntries(cols.map((c) => [c.key, c.pick(x)])) }));
  return {
    ...base,
    data: { ontologyId: d.ontologyId, signal: d.signal, day: d.day, platforms: d.platforms, ...(d.currency ? { currency: d.currency } : {}) },
    typeTitle: tr("today::广告活动"),
    count: d.count,
    columns: cols.map(({ pick: _p, ...c }) => (void _p, c)),
    objects,
    ...(d.count > objects.length ? { more: d.count - objects.length } : {}),
  };
}

async function rowOf(ctx: Context) {
  return repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
}
const itemsOf = (s: string | null | undefined): TodayItem[] => json<TodayItem[]>(s, []).filter((x) => x && isTodayKind(x.kind));

/** 他现在看得到的本体（读的时候再滤一遍） */
async function visibleOntologies(ctx: Context): Promise<Set<string>> {
  const list = await listAssets({ ...ctx, trusted: false, system: false }, { kinds: ["ontology"], withData: false });
  return new Set(list.map((a) => a.id));
}
const ontologyOf = (d: TodayData): string | null => ("ontologyId" in d && d.ontologyId ? d.ontologyId : null);

/**
 * 这个人首页「今天」的那一份（对话用）。key：只要这一条（首页点进来的）；没有 key：和首页同样挑出来的最多 3 条。
 * 还没算过、或一天多没算：现算一次（refreshUser，全量带时限），之后首页也是这一份。
 */
export async function todayBrief(ctx: Context, o: { key?: string; locale: Locale; timeZone?: string; metric: MetricInfo; now?: number; signal?: AbortSignal }): Promise<TodayBrief> {
  const now = o.now ?? schedulerNow();
  let row = await rowOf(ctx);
  if (!row?.computedAt || now - Number(row.computedAt) > STALE_MS) {
    const { refreshUser } = await import("./service.ts");
    await refreshUser(ctx, { now, full: !row?.fullAt || now - Number(row.fullAt) > STALE_MS, ...(o.signal ? { signal: o.signal } : {}) });
    row = await rowOf(ctx);
  }
  const vis = await visibleOntologies(ctx);
  const all = itemsOf(row?.items).filter((x) => {
    const id = ontologyOf(x.data);
    return !id || vis.has(id);
  });
  const { workspaceTimezone } = await import("../workspace-timezone.ts");
  const tz = o.timeZone ?? (await workspaceTimezone(ctx.workspaceId));
  const day = ymdInZone(now, tz);
  const prefs: TodayPrefs = { ...emptyTodayPrefs(), ...json<Partial<TodayPrefs>>(row?.prefs, {}) };
  let picked: TodayItem[];
  let notFound = false;
  if (o.key) {
    // 规则的键带着通知的时间：同一条规则后来又提醒了（合并成新的一条），按规则认
    const rulePrefix = o.key.startsWith("rule:") ? o.key.split(":").slice(0, 2).join(":") + ":" : null;
    const hit = all.find((x) => x.key === o.key) ?? (rulePrefix ? all.find((x) => x.key.startsWith(rulePrefix)) : undefined);
    picked = hit ? [hit] : [];
    notFound = !hit;
  } else picked = pickToday(all, prefs, day);
  const gaps = json<TodayGap[]>(row?.gaps, []).filter((x) => x && isTodayKind(x.check));
  const gv = todayGapsView(gaps, trOf(o.locale));
  const checkedAt = row?.computedAt ? Number(row.computedAt) : null;
  const time = checkedAt ? new Intl.DateTimeFormat(o.locale === "en" ? "en-US" : o.locale === "ja" ? "ja-JP" : "zh-CN", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(checkedAt)) : "";
  return {
    checked: time ? translate(o.locale, "today::{time} 看过", { time }) : "",
    checkedAt,
    items: picked.map((x) => briefItemOf(x, { locale: o.locale, now, timeZone: tz, metric: o.metric })),
    others: o.key ? 0 : Math.max(0, all.length - picked.length),
    missing: gv.full,
    missingLine: gv.line,
    ...(notFound ? { notFound: true } : {}),
  };
}

/**
 * 这句话是不是首页「今天」某个按钮发出来的（「看看 / 准备暂停「X」提醒的 N 个…」）：按这个人现在存的各条、三种语言生成按钮句子，逐字对上才算。
 * 对不上返回 null（照常交给模型）。
 */
export async function todayAskOf(ctx: Context, text: string, now = schedulerNow()): Promise<(TodayAsk & { item: TodayItem }) | null> {
  const t = text.trim();
  if (!t || t.length > 300 || !ctx.userId) return null;
  const row = await rowOf(ctx);
  for (const item of itemsOf(row?.items)) {
    // 规则提醒、广告落地页（看看 / 准备暂停）与已达成目标的「看看」带着这一条
    if (item.kind !== "rule" && item.kind !== "goal" && item.kind !== "site") continue;
    for (const locale of LOCALES) {
      const v = todayView(item, { tr: trOf(locale), locale, now });
      for (const a of v.actions) if ("prompt" in a && a.today && a.prompt.trim() === t) return { ...a.today, item };
    }
  }
  return null;
}
