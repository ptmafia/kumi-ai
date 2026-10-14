// 卡片副标题声称做了对比、卡片里却没有对比数据（复测 P1-5：「上周 ROAS 最差的 3 个活动」副标题写「对比上周」，表里只有本期的数）：
// 去掉副标题里那一段（按「·」「|」分段），不让卡片说没做的事。纯函数。
import type { CardSpec } from "./types.ts";

// i18n-ignore：按文字认（三语）
const CLAIM = /(对比|对照|环比|同比|比上(周|月|期|年)|较上(周|月|期|年)|和上(周|月|期)比|\bvs\.?(?=\s|$)|\bcompared? (to|with)\b|\bweek[- ]over[- ]week\b|\bWoW\b|\bMoM\b|\bYoY\b|前週比|前月比|前年比|との比較)/i;
/** 列、系列名里表示「这是对比数」的字样 */
// i18n-ignore：同上
const COMPARE_FIELD = /(对比|环比|同比|变化|增减|涨跌|上周|上期|上月|去年|change|delta|prev|previous|last (week|period|month)|前週|前期|前月|増減)/i;

/** 副标题里说了对比 */
export const claimsComparison = (text: string | undefined): boolean => !!text && CLAIM.test(text);

/** 卡片里有没有对比数据 */
export function hasComparisonData(spec: Pick<CardSpec, "type" | "data">): boolean {
  const d = spec.data as Record<string, unknown> | undefined;
  if (!d) return false;
  if (spec.type === "compare" || spec.type === "diff") return true;
  if (spec.type === "kpi") return Array.isArray(d.items) && d.items.some((i) => !!(i as { compare?: unknown })?.compare);
  const named = (xs: unknown) => Array.isArray(xs) && xs.some((x) => COMPARE_FIELD.test(`${(x as { key?: string })?.key ?? ""} ${(x as { label?: string })?.label ?? ""}`));
  if (spec.type === "table") return named(d.columns);
  if (spec.type === "chart") return named(d.series);
  return false;
}

/** 去掉副标题里声称对比、卡片却没有对比数据的那一段；不用改时原样返回 */
export function dropUnbackedComparison<T extends Pick<CardSpec, "type" | "data" | "subtitle">>(spec: T): T {
  if (!claimsComparison(spec.subtitle) || hasComparisonData(spec)) return spec;
  const parts = String(spec.subtitle)
    .split(/\s*[·|｜]\s*/)
    .filter((p) => p && !CLAIM.test(p));
  const subtitle = parts.join(" · ");
  const { subtitle: _old, ...rest } = spec;
  return (subtitle ? { ...rest, subtitle } : rest) as T;
}
