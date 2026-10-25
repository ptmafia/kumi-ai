/**
 * 首页「今天」的「广告落地页」（site，P 流 docs/superpowers/specs/2026-10-25-p-design.md §二 A）：钱还在花、网站却接不住。
 *
 * 两边各按单一来源算（同一个 compute_metric，实时缓存让同一段数据只取一次），在这里按广告活动对齐——只比较，不出跨平台的新口径数字：
 *   - 广告：花费、点击按「广告活动 × 天」；
 *   - 网站（Ptengine）：活动访问次数、活动跳出率按「活动参数（utm_campaign）× 天」。
 * 活动怎么对上（确定规则，不猜）：活动的落地页链接里实际带的 utm_campaign（Meta「活动落地页」，取得到时），否则活动名称；
 * 两边按 matchKey 规范化后相等。落地页带了实际的参数就只认它（不是动态宏）；同一个活动参数对上几个活动的不下结论；对不上的不提。
 * 网站上全部活动参数的访问昨天一起掉了一半以上（数据没处理完、全站埋点出问题）时不报「没到站」。
 *
 * 两种信号（阈值见下方常量）：
 *   - bounce：昨天跳出率比前 7 天（按访问次数加权）高 ≥ 15 个百分点且 ≥ 1.25 倍；昨天 ≥ 30 次访问；前 7 天 ≥ 5 天有访问；
 *             昨天花费 > 0 且不低于前 7 天日均的 80%（没在收量）；
 *   - arrival：昨天点击 ≥ 50、昨天还在花钱；网站访问 ÷ 点击 ≤ 前 7 天这个比例的一半；前 7 天这个比例 ≥ 0.2、≥ 5 天有点击。
 */
import type { Context } from "../store";
import { addDays } from "../../shared/ontology/time.ts";
import type { SiteObject, TodayData } from "../../shared/today.ts";
import type { OntologyRuntime } from "../ontology/runtime.ts";

export const SITE_MIN_VISITS = 30;
export const SITE_BOUNCE_MIN_PP = 0.15;
export const SITE_BOUNCE_MIN_RATIO = 1.25;
export const SITE_SPEND_KEEP = 0.8;
export const SITE_MIN_CLICKS = 50;
export const SITE_ARRIVAL_DROP = 0.5;
export const SITE_ARRIVAL_BASE_MIN = 0.2;
export const SITE_BASE_MIN_DAYS = 5;
/** 名单最多几个（准备暂停按名单里的编号；超出的在句子里写清只暂停花费最高的这些） */
export const SITE_OBJECTS_MAX = 20;
/** 网站上全部活动参数的访问昨天比前 7 天日均少了一半以上：多半是数据还没处理完或全站埋点出问题，不报「没到站」 */
export const SITE_DROP = 0.5;
const BASE_DAYS = 7;

/** 活动名 / 活动参数的对比键：先按网址解码（%20、+ 都是空格），再 Unicode NFKC、去首尾空白、合并空白、不分大小写 */
export const matchKey = (s: string): string => decoded(String(s ?? "")).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
/** 落地页里写的是投放平台的动态宏（{{campaign.name}}）：不是实际的值，按名称对 */
const isMacro = (s: string) => /[{}]/.test(s);

export type SiteAd = { oid: string; title: string; spend: Map<string, number>; clicks: Map<string, number> | null; landingUtm?: string | null };
export type SiteVisits = { utm: string; visits: Map<string, number>; bounced: Map<string, number> };
/** total：全站每天的访问（Ptengine 网站每日访问）；没有时按活动参数合计（至少两个活动参数时才判断全站下跌） */
export type SiteInput = { day: string; base: string[]; ads: SiteAd[]; site: SiteVisits[]; total?: Map<string, number> };

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const sum = (m: Map<string, number> | null | undefined, days: string[]) => days.reduce((a, d) => a + (m?.get(d) ?? 0), 0);

/** 两种信号各自的活动（按昨天花费从高到低，全部；调用方截到 SITE_OBJECTS_MAX）。纯函数 */
export function siteSignals(i: SiteInput): { bounce: SiteObject[]; arrival: SiteObject[]; siteDrop: boolean } {
  // 网站一侧按对比键合并（大小写不同的同一个参数算一个）
  const site = new Map<string, SiteVisits>();
  for (const s of i.site) {
    const k = matchKey(s.utm);
    if (!k) continue;
    const hit = site.get(k);
    if (!hit) site.set(k, { utm: s.utm, visits: new Map(s.visits), bounced: new Map(s.bounced) });
    else
      for (const [m, from] of [
        [hit.visits, s.visits],
        [hit.bounced, s.bounced],
      ] as const)
        for (const [d, v] of from) m.set(d, (m.get(d) ?? 0) + v);
  }
  // 活动 → 活动参数：落地页实际带的（不是动态宏）就只认它，名称只在落地页没带时用（名称恰好和邮件等别的流量同名时不对错，代码复核 I1）；
  // 同一个参数对上几个活动的都不要
  const claim = new Map<string, SiteAd[]>();
  for (const a of i.ads) {
    const landing = a.landingUtm && !isMacro(a.landingUtm) ? matchKey(a.landingUtm) : "";
    const k = landing || matchKey(a.title);
    if (k && site.has(k)) claim.set(k, [...(claim.get(k) ?? []), a]);
  }
  // 全站同步下跌（全部活动参数的访问合计昨天比前 7 天日均少一半以上）：多半是数据还没处理完、全站埋点出问题，不是哪个落地页的事（代码复核 I2）
  const all = [...site.values()];
  const totalY = i.total ? (i.total.get(i.day) ?? 0) : all.reduce((x, v) => x + (v.visits.get(i.day) ?? 0), 0);
  const totalBase = (i.total ? sum(i.total, i.base) : all.reduce((x, v) => x + sum(v.visits, i.base), 0)) / i.base.length;
  const siteDrop = (!!i.total || all.length >= 2) && totalBase > 0 && totalY <= totalBase * SITE_DROP;
  const bounce: SiteObject[] = [];
  const arrival: SiteObject[] = [];
  for (const [k, ads] of claim) {
    if (ads.length !== 1) continue;
    const a = ads[0];
    const s = site.get(k)!;
    const spend = a.spend.get(i.day) ?? 0;
    if (spend <= 0) continue;
    const yv = s.visits.get(i.day) ?? 0;
    const yb = s.bounced.get(i.day) ?? 0;
    const yc = a.clicks ? (a.clicks.get(i.day) ?? 0) : null;
    const visitDays = i.base.filter((d) => (s.visits.get(d) ?? 0) > 0);
    const baseVisits = sum(s.visits, visitDays);
    const baseRate = baseVisits ? sum(s.bounced, visitDays) / baseVisits : null;
    const yRate = yv ? yb / yv : null;
    const clickDays = a.clicks ? i.base.filter((d) => (a.clicks!.get(d) ?? 0) > 0) : [];
    const baseClicks = sum(a.clicks, clickDays);
    const baseRatio = baseClicks ? sum(s.visits, clickDays) / baseClicks : null;
    const o: SiteObject = {
      oid: a.oid,
      title: a.title,
      utm: s.utm,
      spend,
      clicks: yc,
      visits: yv,
      bounceRate: yRate === null ? null : r3(yRate),
      baseBounceRate: baseRate === null ? null : r3(baseRate),
      per100: yc ? Math.round((yv / yc) * 100) : null,
      basePer100: baseRatio === null ? null : Math.round(baseRatio * 100),
    };
    const spendMean = sum(a.spend, i.base) / i.base.length;
    if (
      yRate !== null &&
      baseRate !== null &&
      yv >= SITE_MIN_VISITS &&
      visitDays.length >= SITE_BASE_MIN_DAYS &&
      yRate - baseRate >= SITE_BOUNCE_MIN_PP - 1e-9 &&
      yRate >= baseRate * SITE_BOUNCE_MIN_RATIO - 1e-9 &&
      spend >= spendMean * SITE_SPEND_KEEP - 1e-9
    )
      bounce.push(o);
    if (!siteDrop && yc !== null && yc >= SITE_MIN_CLICKS && baseRatio !== null && clickDays.length >= SITE_BASE_MIN_DAYS && baseRatio >= SITE_ARRIVAL_BASE_MIN && yv / yc <= baseRatio * SITE_ARRIVAL_DROP + 1e-9) arrival.push(o);
  }
  const bySpend = (x: SiteObject, y: SiteObject) => y.spend - x.spend || (x.title < y.title ? -1 : 1);
  return { bounce: bounce.sort(bySpend), arrival: arrival.sort(bySpend), siteDrop };
}

type Note = (e: unknown, o: { whole?: boolean; platform?: string | null }) => void;
/** 一组：GroupValue 对象（{ id, title }）或字符串 */
const groupTitle = (g: unknown): string => (g && typeof g === "object" ? String((g as { title?: unknown }).title ?? "") : String(g ?? ""));
const groupId = (g: unknown): string => (g && typeof g === "object" ? String((g as { id?: unknown }).id ?? "") : "");

/**
 * 跑一次联合检测，结果推进 out（最多每种信号一条）。缺指标（没接广告平台或 Ptengine）直接返回；
 * 有来源出错、没取全：不下结论，记进 note（首页缺数据那一行）；多个币种：不下结论（花费不能跨币种比）。
 */
export async function detectSite(ctx: Context, rt: OntologyRuntime, yesterday: string, o: { signal?: AbortSignal; now: number }, out: TodayData[], note: Note): Promise<void> {
  const need = ["spend", "campaign_visits", "campaign_bounce_rate"];
  if (!need.every((n) => rt.metrics.has(n))) return;
  const { computeMetric } = await import("../ontology/metrics.ts");
  const from = addDays(yesterday, -BASE_DAYS);
  const base = Array.from({ length: BASE_DAYS }, (_, i) => addDays(from, i));
  const period = { from, to: yesterday };
  const run = async (metric: string, groupBy: string[], platform: string | null, whole = true) => {
    try {
      const res = await computeMetric(ctx, rt, { metric, period, groupBy, grain: "day", signal: o.signal });
      if (res.sourceErrors?.length) {
        for (const e of res.sourceErrors) note(e, { whole, platform });
        return null;
      }
      if (res.truncated) {
        note({ code: (res.coverage?.failed ?? []).some((f) => f.timeout) ? "timeout" : "truncated" }, { whole, platform });
        return null;
      }
      return res;
    } catch (e) {
      if (o.signal?.aborted) throw e;
      note(e, { whole, platform });
      return null;
    }
  };
  const spend = await run("spend", ["campaign", "date"], null);
  if (!spend || spend.totals?.length) return;
  // 点击取不到只影响「没到站」，跳出率照常看：记成部分没取到（代码复核 m2）
  const clicks = rt.metrics.has("clicks") ? await run("clicks", ["campaign", "date"], null, false) : null;
  const visits = await run("campaign_visits", ["utm_campaign", "date"], "Ptengine");
  if (!visits) return;
  const bounced = await run("campaign_bounce_rate", ["utm_campaign", "date"], "Ptengine");
  if (!bounced) return;

  const ads = new Map<string, SiteAd>();
  const adOf = (g: Record<string, unknown>) => {
    const id = groupId(g.campaign);
    if (!id) return null;
    const a = ads.get(id) ?? { oid: id, title: groupTitle(g.campaign), spend: new Map(), clicks: clicks ? new Map() : null };
    ads.set(id, a);
    return a;
  };
  for (const r of spend.rows) {
    const a = adOf(r.group);
    if (a && typeof r.group.date === "string" && typeof r.value === "number") a.spend.set(r.group.date, r.value);
  }
  for (const r of clicks?.rows ?? []) {
    const a = adOf(r.group);
    if (a?.clicks && typeof r.group.date === "string" && typeof r.value === "number") a.clicks.set(r.group.date, r.value);
  }
  const site = new Map<string, SiteVisits>();
  const siteOf = (g: Record<string, unknown>) => {
    const utm = groupTitle(g.utm_campaign);
    if (!utm || utm === "(not set)") return null;
    const s = site.get(utm) ?? { utm, visits: new Map(), bounced: new Map() };
    site.set(utm, s);
    return s;
  };
  for (const r of visits.rows) {
    const s = siteOf(r.group);
    if (s && typeof r.group.date === "string" && typeof r.value === "number") s.visits.set(r.group.date, r.value);
  }
  for (const r of bounced.rows) {
    const s = siteOf(r.group);
    if (s && typeof r.group.date === "string" && typeof r.numerator === "number") s.bounced.set(r.group.date, r.numerator);
  }
  // 昨天在花钱的活动：取一次落地页实际带的活动参数（Meta「活动落地页」，按编号批量取；取不到就按名称，不报）
  const spending = [...ads.values()].filter((a) => (a.spend.get(yesterday) ?? 0) > 0);
  if (spending.length && rt.types.has("campaign_landing")) await landingUtms(ctx, rt, spending, o.signal).catch(() => undefined);

  // 全站每天的访问（判断是不是全站一起掉；取不到就按活动参数合计）
  let total: Map<string, number> | undefined;
  if (rt.metrics.has("site_visits")) {
    const t = await run("site_visits", ["date"], "Ptengine", false);
    if (t) total = new Map(t.rows.flatMap((r) => (typeof r.group.date === "string" && typeof r.value === "number" ? [[r.group.date, r.value] as [string, number]] : [])));
  }
  const { bounce, arrival, siteDrop } = siteSignals({ day: yesterday, base, ads: [...ads.values()], site: [...site.values()], ...(total ? { total } : {}) });
  // 全站一起掉：「没到站」这次不下结论，写进没取到的数据（下个整点再看）
  if (siteDrop) note({ source: "ptengine_campaign_daily", code: "site_drop" }, { whole: false, platform: "Ptengine" });
  const platforms = [...new Set([...(spend.provenance?.platforms ?? []), ...(visits.provenance?.platforms ?? [])])];
  const currency = spend.currency || spend.total.currency;
  const ontologyId = rt.metrics.get("campaign_visits")!.ontologyId;
  for (const [signal, list] of [
    ["arrival", arrival],
    ["bounce", bounce],
  ] as const)
    if (list.length) out.push({ kind: "site", ontologyId, signal, day: yesterday, count: list.length, objects: list.slice(0, SITE_OBJECTS_MAX), ...(currency ? { currency } : {}), platforms, at: o.now });
}

/** 这些活动的落地页实际带的 utm_campaign（写进 landingUtm）：按活动编号一次取 */
async function landingUtms(ctx: Context, rt: OntologyRuntime, ads: SiteAd[], signal?: AbortSignal): Promise<void> {
  const { keysOfOids, fetchLive } = await import("../ontology/live.ts");
  // 逐个认（缓存里没有的、不是 Meta 的跳过，不让一个认不出拖累整批，代码复核 m5）
  const byKey = new Map<string, SiteAd>();
  for (const a of ads) {
    const k = keysOfOids(ctx.workspaceId, "campaign", [a.oid])?.[0];
    if (k && k.platform === "meta") byKey.set(`${k.platform}|${k.external_id}`, a);
  }
  if (!byKey.size) return;
  const keys = [...byKey.keys()].map((k) => ({ external_id: k.split("|")[1] }));
  const r = await fetchLive(ctx, rt, "campaign_landing", { where: { campaign_id: { in: keys.map((k) => String(k.external_id)) } }, signal });
  for (const row of r.rows) {
    const a = byKey.get(`${row.platform}|${row.campaign_id}`);
    const utm = typeof row.utm_campaign === "string" ? row.utm_campaign : "";
    if (a && utm) a.landingUtm = utm;
  }
}

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};
