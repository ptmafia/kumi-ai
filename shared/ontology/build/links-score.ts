/**
 * 跨源关系的覆盖率（计划 M2-3 score_links；设计 §3.4 第 5 步）：两边各一批记录，按一个字段的值对上，算
 * 「带值的比例」「带值的里面能对上的比例」「格式一致的比例」和对不上的高频值。全部确定性，可以复现。
 * 例：「近 30 天 72% 的订单带 utm_campaign，其中 85% 能对上 Meta 的广告活动」。
 * 对不上的值只在会话里给人看；像邮箱 / 电话的值打码。覆盖率低时附上可以直接粘贴的修复写法（只建议，不代改）。
 */
import { msg } from "../../i18n/index.ts";
import { getPointer } from "../map-expr.ts";
import { maskPii } from "../pii.ts";
import type { Platform } from "../types.ts";
import type { BuildNote } from "./profile.ts";
import { formatOf } from "./values.ts";

export type LinkNormalize = {
  /** 默认 true */
  trim?: boolean;
  lower?: boolean;
  /** 去掉这些前缀再比（Meta 账户的 act_） */
  stripPrefix?: string[];
  /** 只留数字（「#1001」→「1001」） */
  digitsOnly?: boolean;
  /** 值是网址时，取这个查询参数（utm_campaign / utm_id） */
  urlParam?: string;
};

export type LinkFix = { platform: Platform; where: BuildNote; paste: string };

export type LinkScore = {
  /** A 边的记录数 */
  rows: number;
  /** A 边带值的记录数 */
  withValue: number;
  /** 带值的比例（withValue / rows） */
  presence: number;
  /** 带值且能在 B 边找到的记录数 */
  matched: number;
  /** 带值的里面能对上的比例（matched / withValue） */
  coverage: number;
  /** 全部记录里能对上的比例（matched / rows） */
  overall: number;
  /** A 边的值和 B 边主流写法一致的比例（数字 / 小写短横线 / 大小写混合 / 带空格） */
  formatConsistency: number;
  /** 对不上的高频值（最多 top 个；像个人信息的打码） */
  unmatchedTop: { value: string; count: number }[];
  /** 一句话结论与建议（源文案 + 参数） */
  notes: BuildNote[];
  /** 覆盖率低于 50% 时，可以直接粘贴的修复写法 */
  fixes: LinkFix[];
};

/** 覆盖率低于这个值时给修复写法 */
export const LOW_COVERAGE = 0.5;

/** 让订单的 UTM 对上平台广告活动的写法（Meta 的网址参数、Google Ads 的最终到达网址后缀） */
export const LINK_FIXES: Partial<Record<Platform, LinkFix>> = {
  meta: { platform: "meta", where: { message: msg("在 Meta 广告的「网址参数」里加上这一段，订单就能按广告活动编号对上") }, paste: "utm_source=meta&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_id={{campaign.id}}" },
  google_ads: { platform: "google_ads", where: { message: msg("在 Google Ads 账户设置的「最终到达网址后缀」里加上这一段，订单就能按广告活动编号对上") }, paste: "utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_id={campaignid}" },
};

const valueAt = (rec: unknown, path: string): unknown => (path.startsWith("/") ? getPointer(rec, path) : rec && typeof rec === "object" ? (rec as Record<string, unknown>)[path] : undefined);

export function normalizeLinkValue(v: unknown, o: LinkNormalize = {}): string | null {
  if (v === null || v === undefined) return null;
  let s = typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;
  if (s === null) return null;
  if (o.urlParam) {
    const m = new RegExp(`(?:^|[?&#])${o.urlParam.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=([^&#]*)`, "i").exec(s);
    if (!m) return null;
    try {
      s = decodeURIComponent(m[1].replace(/\+/g, " "));
    } catch {
      s = m[1];
    }
  }
  if (o.trim !== false) s = s.trim();
  for (const p of o.stripPrefix ?? []) if (s.startsWith(p)) s = s.slice(p.length);
  if (o.digitsOnly) s = s.replace(/\D/g, "");
  if (o.lower) s = s.toLowerCase();
  return s === "" ? null : s;
}

/** 值的写法：digits（纯数字）/ slug（小写、数字、_-）/ mixed（有大写）/ text（带空格或其他字符） */
export function valueShape(s: string): "digits" | "slug" | "mixed" | "text" {
  if (/^\d+$/.test(s)) return "digits";
  if (/^[a-z0-9_-]+$/.test(s)) return "slug";
  if (/^[A-Za-z0-9_-]+$/.test(s)) return "mixed";
  return "text";
}

const pct = (r: number) => `${Math.round(r * 100)}%`;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

function maskValue(s: string): string {
  const f = formatOf(s);
  if (f === "email") return String(maskPii({ pii: "contact", type: "email" }, s));
  if (f === "phone") return String(maskPii({ pii: "contact", type: "phone" }, s));
  if (f === "national_id") return String(maskPii({ pii: "personal", type: "text" }, s));
  return s.length > 80 ? s.slice(0, 80) + "…" : s;
}

/**
 * A 边（例如订单）的 aPath 对 B 边（例如广告活动）的 bPath。path 是 JSON Pointer（"/utm/campaign"）或顶层键名。
 * o.titles 给结论句用（「订单」「Meta 的广告活动」「广告活动编号」）；o.platform 决定覆盖率低时给哪种修复写法。
 */
export function scoreLinks(
  aRows: unknown[],
  aPath: string,
  bRows: unknown[],
  bPath: string,
  o: { normalize?: LinkNormalize; normalizeB?: LinkNormalize; top?: number; titles?: { a: string; b: string; field: string }; platform?: Platform } = {},
): LinkScore {
  const na = o.normalize ?? {};
  const nb = o.normalizeB ?? { ...na, urlParam: undefined };
  const bValues = new Set<string>();
  const bShapes = new Map<string, number>();
  for (const r of bRows) {
    const v = normalizeLinkValue(valueAt(r, bPath), nb);
    if (v === null) continue;
    bValues.add(v);
    const sh = valueShape(v);
    bShapes.set(sh, (bShapes.get(sh) ?? 0) + 1);
  }
  const mainShape = [...bShapes].sort((x, y) => y[1] - x[1])[0]?.[0];
  let withValue = 0;
  let matched = 0;
  let sameShape = 0;
  const misses = new Map<string, number>();
  for (const r of aRows) {
    const v = normalizeLinkValue(valueAt(r, aPath), na);
    if (v === null) continue;
    withValue++;
    if (mainShape && valueShape(v) === mainShape) sameShape++;
    if (bValues.has(v)) matched++;
    else misses.set(v, (misses.get(v) ?? 0) + 1);
  }
  const rows = aRows.length;
  const presence = rows ? r4(withValue / rows) : 0;
  const coverage = withValue ? r4(matched / withValue) : 0;
  const overall = rows ? r4(matched / rows) : 0;
  const formatConsistency = withValue && mainShape ? r4(sameShape / withValue) : 0;
  const unmatchedTop = [...misses]
    .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .slice(0, o.top ?? 5)
    .map(([value, count]) => ({ value: maskValue(value), count }));

  const t = o.titles ?? { a: msg("build::记录"), b: msg("build::对方"), field: msg("build::关联字段") };
  const notes: BuildNote[] = [];
  if (!rows) notes.push({ message: msg("{a}没有数据，算不了覆盖率"), params: { a: t.a } });
  else if (!bValues.size) notes.push({ message: msg("{b}没有数据，算不了覆盖率"), params: { b: t.b } });
  else {
    notes.push({ message: msg("{n} 条{a}里 {presence} 带了{field}，其中 {coverage} 能对上{b}"), params: { n: rows, a: t.a, presence: pct(presence), field: t.field, coverage: pct(coverage), b: t.b } });
    if (withValue && formatConsistency < 0.8)
      notes.push({ message: msg("{field}的写法不统一：只有 {pct} 和{b}的写法一样（例如有的是编号、有的是名称），统一写法后能对上更多"), params: { field: t.field, pct: pct(formatConsistency), b: t.b } });
    if (unmatchedTop.length) notes.push({ message: msg("对不上的值里最多的是：{values}"), params: { values: unmatchedTop.map((u) => `${u.value}（${u.count}）`).join("、") } });
  }
  const low = rows > 0 && overall < LOW_COVERAGE;
  const fixes = low && o.platform && LINK_FIXES[o.platform] ? [LINK_FIXES[o.platform]!] : [];
  if (low && bValues.size) notes.push({ message: msg("覆盖率低于 {pct}：没对上的{a}会归到「未归因」，回答里会写明占比"), params: { pct: pct(LOW_COVERAGE), a: t.a } });
  return { rows, withValue, presence, matched, coverage, overall, formatConsistency, unmatchedTop, notes, fixes };
}
