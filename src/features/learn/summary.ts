/**
 * 学一下确认卡的摘要（src/features/conversation/approvalSummary.ts 的 save_learnings）：标题一句，主按钮随勾选变（「记下这 N 条」/
 * 成员「记下：A 条给我，B 条交给 X」），一条都没勾时不能点；拒绝写「不用」；勾选框在预览面板里直接改参数。
 */
import { t } from "@/lib/i18n";
import type { PreviewView } from "../../../shared/cards/types";
import type { LearnCardData } from "../../../shared/learn.ts";
import type { ApprovalSummary } from "../conversation/approvalSummary";
import { confirmOf } from "./model";

export function learnSummary(preview: PreviewView | undefined, args: Record<string, unknown>): ApprovalSummary {
  const data = preview?.component === "learn" ? (preview.data as unknown as LearnCardData) : null;
  const title = t("learn::记下学到的内容");
  if (!data) return { title, facts: [], code: [] };
  const label = (a: Record<string, unknown>) => {
    const c = confirmOf(data, a);
    return c ? t(c.m, c.p) : null;
  };
  return { title, facts: [], code: [], confirm: label(args) ?? undefined, confirmFor: label, blockedFor: t("learn::一条都没勾"), confirmEmpty: t("learn::记下"), deny: t("learn::不用"), inlineEdit: true };
}
