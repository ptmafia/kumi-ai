/**
 * 「检查变化」结果的界面逻辑（纯函数，计划 M2-7）：按「已自动应用 / 待处理 / 提醒」分组，句子翻成当前语言；
 * 交给助手处理时的预填。
 */
import { locale, t } from "@/lib/i18n";
import { noteText } from "../../../shared/ontology/build/profile.ts";
import type { DriftItem, DriftReport } from "../../../shared/ontology/drift.ts";

export type DriftLine = { id: string; text: string; item: DriftItem };
export type DriftSections = { applied: DriftLine[]; pending: DriftLine[]; info: DriftLine[]; clear: boolean };

export const driftLine = (i: DriftItem): DriftLine => ({ id: i.id, item: i, text: noteText(i.text, locale()) });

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
  const list = lines.slice(0, 20).map((l, i) => `${i + 1}. ${l.text}`).join("\n");
  return t("处理「{name}」（{id}）检查变化发现的 {n} 项待处理：整理成本体变更清单，需要评审的发起评审。\n{list}", { name, id, n: lines.length, list });
}
