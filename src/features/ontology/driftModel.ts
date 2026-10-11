/**
 * 「检查变化」结果的界面逻辑（纯函数，计划 M2-7）：按「已自动应用 / 待处理 / 提醒」分组，句子翻成当前语言；
 * 交给助手处理时的预填。
 */
import { locale, t } from "@/lib/i18n";
import { noteText, type BuildNote } from "../../../shared/ontology/build/profile.ts";
import { hasTranslation, stripContext, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { Phrase } from "./readable";
import type { DriftItem, DriftReport } from "../../../shared/ontology/drift.ts";

/**
 * 「检查变化」改了待处理（检查完、撤销别名、撤销自动应用）：结果写在草稿的构建元数据里，不改 draftHash，
 * 概览「待处理」（ChangesPanel）不会因为 draftHash 变化重读——靠这个事件通知它重读。
 */
export const ONTOLOGY_PENDING_EVENT = "kumi:ontology-pending-changed";
export const notifyPendingChanged = () => window.dispatchEvent(new Event(ONTOLOGY_PENDING_EVENT));

/** 概览「待处理」里检查变化的发现一行（公共本体）：上面列了变更时说「另有」，只有发现时直接说有几项、去哪处理 */
export const pendingFindingsLine = (n: number, hasChanges: boolean): string =>
  hasChanges ? t("另有 {n} 项是检查变化的发现，见下方「检查变化」", { n }) : t("{n} 项是检查变化的发现，到下方「检查变化」里处理", { n });

export type DriftLine = { id: string; text: string; phrase: Phrase; item: DriftItem };
export type DriftSections = { applied: DriftLine[]; pending: DriftLine[]; info: DriftLine[]; clear: boolean };

export const driftLine = (i: DriftItem): DriftLine => ({ id: i.id, item: i, text: noteText(i.text, locale()), phrase: notePhrase(i.text) });

/**
 * 构建说明（BuildNote）→ 界面的一句话（readable 的 Phrase，用 <Say> 渲染）：模板按界面语言翻，参数里的名字（类型标题、
 * 字段名、营销活动名……）原样当用户内容（data-user-content），英文里不会把中文名混进英文句子当界面文字；
 * 只有带 build:: 语境的词（数字、文字……）是我们写的，先翻好（同 noteText）。
 */
export function notePhrase(n: BuildNote, lang: Locale = locale()): Phrase {
  const params: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(n.params ?? {})) {
    if (typeof v !== "string") params[k] = v as number;
    else if (v.startsWith("build::")) params[k] = lang !== "zh" && hasTranslation(lang, v) ? translate(lang, v) : stripContext(v);
    else params[k] = v;
  }
  return { source: n.message, params };
}

/**
 * 分组：待处理以服务端算的「还没处理掉的」为准（发布或撤掉后就不算），已自动应用与提醒取最近一次检查。
 */
export function driftSections(report: DriftReport | null, pending: DriftItem[]): DriftSections {
  const items = report?.items ?? [];
  const applied = items.filter((i) => i.status === "applied").map(driftLine);
  const info = items.filter((i) => i.status === "info").map(driftLine);
  const open = pending.map(driftLine);
  return { applied, pending: open, info, clear: !!report && !applied.length && !open.length && !info.length };
}

/** 交给本体构建助手（它会整理成本体变更清单并发起评审，计划 M2-5）的预填 */
export function assistantPrefill(name: string, id: string, lines: DriftLine[]): string {
  // 改进建议的缺指标（P1 E1）带预填：「补指标「复购率」：……；口径写好后提交评审」
  const textOf = (l: DriftLine) => (l.item.next?.kind === "assistant" && l.item.next.prefill ? noteText(l.item.next.prefill, locale()) : l.text);
  const list = lines.slice(0, 20).map((l, i) => `${i + 1}. ${textOf(l)}`).join("\n");
  return t("处理「{name}」（{id}）检查变化发现的 {n} 项待处理：整理成本体变更清单，需要评审的发起评审。\n{list}", { name, id, n: lines.length, list });
}
