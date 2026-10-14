/**
 * 按时间的自动化确认卡的标题与按钮（src/features/conversation/approvalSummary.ts 的 create_automation / update_automation）：
 * 「新建自动化「周一投放复盘」」+ 主按钮「创建」；修改是「保存修改」。时间、每次做什么、发给谁在预览面板里（AutomationCardView）。
 */
import { t } from "@/lib/i18n";
import type { PreviewView } from "../../../shared/cards/types";
import type { AutomationCardData } from "../../../shared/automations";

export function automationSummary(preview: PreviewView | undefined, a: Record<string, unknown>, op: "create" | "update"): { title: string; facts: string[]; code: never[]; confirm: string; confirmEdited: string } {
  const d = preview?.component === "automation" ? (preview.data as unknown as AutomationCardData) : null;
  const title = (typeof a.title === "string" && a.title.trim()) || d?.title || "";
  if (op === "update")
    return { title: title ? t("修改自动化「{title}」", { title }) : t("修改自动化"), facts: [], code: [], confirm: t("保存修改"), confirmEdited: t("按修改保存") };
  return { title: title ? t("新建自动化「{title}」", { title }) : t("新建自动化"), facts: [], code: [], confirm: t("创建"), confirmEdited: t("按修改创建") };
}
