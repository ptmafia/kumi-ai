/**
 * 卡片底部「来源：」的文字（纯函数，便于测试）：本体指标的出处按界面语言写口径（shared/ontology/labels.ts metricSourceLabel），
 * 标了我方口径指标名却引用平台自报字段的出处加「平台口径」；结果被截断、含多个币种时给一句提示（设计 §4.5，计划 M1-8）。
 * loc 默认是界面语言（测试里可以指定）。
 */
import type { CardSourceInfo } from "../../../shared/cards/types";
import { metricSourceLabel } from "../../../shared/ontology/labels.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { locale } from "@/lib/i18n";

/** 出处标「平台口径」 */
const PLATFORM_TAG = msg("平台口径");
const list = (items: string[], loc: Locale) => items.join(loc === "en" ? ", " : "、");

export function sourceLabel(s: CardSourceInfo, loc: Locale = locale()): string {
  if (s.metric) return metricSourceLabel(s.metric, loc);
  return s.platformReported ? [s.label, translate(loc, PLATFORM_TAG)].join(" · ") : s.label;
}

/** 截断、多币种的提示（按指标去重） */
export function sourceNotes(sources: CardSourceInfo[], loc: Locale = locale()): string[] {
  const out: string[] = [];
  const truncated = [...new Set(sources.filter((s) => s.metric?.truncated).map((s) => s.metric!.title))];
  if (truncated.length) out.push(translate(loc, msg("{metrics} 的数据被截断（实时查询有上限），数字偏小"), { metrics: list(truncated, loc) }));
  for (const s of sources.filter((x) => (x.metric?.currencies?.length ?? 0) > 1))
    out.push(translate(loc, msg("{metric} 含多个币种（{currencies}），按币种分别计算，没有合计"), { metric: s.metric!.title, currencies: list(s.metric!.currencies!, loc) }));
  return out;
}
