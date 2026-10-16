/**
 * 取数没取全的日子（fix/live-partial-1016 → 界面）：按天 / 周 / 月分组的指标结果里，只取到一部分或完全没取到的那几行不给数
 * （value 为 null、incomplete = partial / missing）。卡片的表格、图表、「怎么算的」里这些日子写「只取到一部分」「没取到」，
 * 不显示成 0 或空白。键是结果行的分组值（日期 YYYY-MM-DD、周的第一天、月 YYYY-MM），和卡片里 $ref 引用到的 x 值一致。
 */
import { createContext, useContext } from "react";
import type { CardSourceInfo } from "../../../shared/cards/types";
import type { MetricExplain } from "../../../shared/ontology/trust.ts";
import { msg, translate, LOCALE_TAG, type Locale } from "../../../shared/i18n/index.ts";
import { locale } from "@/lib/i18n";

export type GapKind = "partial" | "missing";
export type Gaps = ReadonlyMap<string, GapKind>;

export const CardGapsContext = createContext<Gaps>(new Map());
export const useCardGaps = () => useContext(CardGapsContext);
/**
 * 按格子记的不全日子（show_card 核对时按每个格子引用的那一行认出来，card.gaps：data/rows/i/key → 种类）：
 * 模型在日期列写「10/2」「周六」也认得出（真实复测 r2 q8）
 */
export const CardCellGapsContext = createContext<Readonly<Record<string, GapKind>>>({});
export const useCardCellGaps = () => useContext(CardCellGapsContext);

/**
 * 没取全的日子按实际结果行分：取数时只取到一部分（coverage.partialDays）、可结果里一行都没有的日子，对看的人来说就是「没取到」
 * （真实复测 r3 q3b：9/19、9/22 在「只取到一部分」的日子里，结果和卡片上却没有这几天）。结果行列全了（rowCount 不超过带的行数）才这样分。
 */
export function gapDays(e: MetricExplain): { partial: string[]; missing: string[] } {
  const c = e.coverage;
  const partial = c?.partialDays ?? [];
  const missing = c?.missingDays ?? [];
  const rows = e.rows ?? [];
  if (!e.byDate || !rows.length || (e.rowCount ?? rows.length) > rows.length) return { partial, missing };
  const have = new Set(rows.map((r) => r.label));
  return { partial: partial.filter((d) => have.has(d)), missing: [...new Set([...missing, ...partial.filter((d) => !have.has(d))])].sort() };
}

/** 卡片出处里没给数的那几行（同一个值两个出处说法不一时按「只取到一部分」） */
export function gapsOf(sources: CardSourceInfo[]): Gaps {
  const out = new Map<string, GapKind>();
  for (const s of sources) {
    const e = s.metric?.explain;
    // 取全了（或卡片只引用了其中取全的行，narrowSources）：没有要标的日子
    if (e?.complete) continue;
    for (const r of e?.rows ?? []) if (r.incomplete && r.label) out.set(r.label, out.get(r.label) === "partial" ? "partial" : r.incomplete);
    // 按天的结果只带了前 30 行：其余的日子按 coverage 补上（按结果行重新分过：见 gapDays）
    if (e?.byDate) {
      const g = gapDays(e);
      for (const d of g.partial) out.set(d, "partial");
      for (const d of g.missing) if (!out.has(d)) out.set(d, "missing");
    }
  }
  return out;
}

const GAP_TEXT: Record<GapKind, string> = { partial: msg("只取到一部分"), missing: msg("没取到") };
export const gapText = (k: GapKind, loc: Locale = locale()) => translate(loc, GAP_TEXT[k]);

/** 表格的一行里有没有落在没给数的日子上（任一格的值是那个日期） */
export function gapOfRow(row: Record<string, unknown>, gaps: Gaps): GapKind | undefined {
  if (!gaps.size) return undefined;
  for (const v of Object.values(row)) if (typeof v === "string" && gaps.has(v)) return gaps.get(v);
  return undefined;
}

/** 「只取到一部分：9/18、9/23；没取到：9/20（这几天没给数）」；没有返回 null */
export function gapLine(keys: string[], gaps: Gaps, loc: Locale = locale()): string | null {
  if (!gaps.size) return null;
  const by = (k: GapKind) => spans([...new Set(keys.filter((x) => gaps.get(x) === k))].sort(), loc);
  const partial = by("partial");
  const missing = by("missing");
  if (!partial.length && !missing.length) return null;
  const list = (xs: string[]) => xs.join(loc === "en" ? ", " : "、");
  const parts = [
    ...(partial.length ? [translate(loc, msg("{days} 只取到一部分"), { days: list(partial) })] : []),
    ...(missing.length ? [translate(loc, msg("{days} 没取到"), { days: list(missing) })] : []),
  ];
  return translate(loc, msg("{parts}，没给数"), { parts: parts.join(translate(loc, msg("；"))) });
}

/** 连着的日子并成一段：10/2、10/3 … 10/15 → 10/2–10/15 */
function spans(keys: string[], loc: Locale): string[] {
  const out: string[] = [];
  const next = (d: string) => new Date(Date.parse(d + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);
  for (let i = 0; i < keys.length; i++) {
    let j = i;
    while (j + 1 < keys.length && /^\d{4}-\d{2}-\d{2}$/.test(keys[j]) && keys[j + 1] === next(keys[j])) j++;
    out.push(j - i >= 2 ? `${shortKey(keys[i], loc)}–${shortKey(keys[j], loc)}` : shortKey(keys[i], loc));
    if (j - i === 1) out.push(shortKey(keys[j], loc));
    i = j;
  }
  return out;
}

/** 2026-09-18 → 9/18（周、月的键原样） */
function shortKey(k: string, loc: Locale): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
  if (!m) return k;
  try {
    return new Intl.DateTimeFormat(LOCALE_TAG[loc], { month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
  } catch {
    return k;
  }
}
