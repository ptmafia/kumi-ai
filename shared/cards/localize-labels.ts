/**
 * 卡片列名按界面语言（真实复测 r14 P1-1：泰语卡片的列名是本体里的中文「花费」）：表格列、图表系列、指标卡项的名字**整个就是**本体里的
 * 中文叫法（指标、度量、类型、选项……）时，换成这套本体发布后生成的界面语言叫法（WP17，server/ontology/name-labels.ts 的 termDict），
 * 没有时用内置词表（term-dictionary 的 termIn）。界面是中文、名字只是含着叫法（「上周转化价值」）的不动——不猜卡片是什么语言、不拼半句。
 * 只改给人看的卡片（show_card 的 details），给模型的结果文字不变。纯函数，返回新的卡片。
 */
import type { ResolvedCard } from "./types.ts";
import { termIn, type TermDict } from "../ontology/term-dictionary.ts";

export function localizeCardLabels(card: ResolvedCard, lang: string, dict: TermDict): ResolvedCard {
  if (lang === "zh") return card;
  const label = (s: string): string => {
    const t = s.trim() ? termIn(s, lang, dict) : null;
    if (!t || t === s) return s;
    // 英文译名是小写的（「ad spend」），列名句首大写
    return lang === "en" ? t[0].toUpperCase() + t.slice(1) : t;
  };
  const relabel = <T extends { label: string }>(xs: readonly T[]): T[] => xs.map((x) => ({ ...x, label: label(x.label) }));
  const d = card.data as unknown as Record<string, unknown>;
  if (card.type === "table" && Array.isArray(d.columns)) return { ...card, data: { ...d, columns: relabel(d.columns as { label: string }[]) } as never };
  if (card.type === "chart" && Array.isArray(d.series)) return { ...card, data: { ...d, series: relabel(d.series as { label: string }[]) } as never };
  if (card.type === "kpi" && Array.isArray(d.items)) return { ...card, data: { ...d, items: relabel(d.items as { label: string }[]) } as never };
  return card;
}
