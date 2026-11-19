import { Lightbulb } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { t } from "@/lib/i18n";
import { OFFICIAL_MODULES } from "../../../shared/modules/registry.ts";

/**
 * 企划的列表、新建、编辑三个地址（#/plans、#/plans/new、#/plans/<id>[/<step>]）在企划界面做好之前的占位页：
 * 入口（工作空间菜单、⌘K、资产库打开企划）已经按注册表指过来，这里说清现在还不能用，不出现空白页。企划界面一做好就整页换掉。
 */
export function PlanPlaceholderPage() {
  const plan = OFFICIAL_MODULES.find((m) => m.id === "plan")!;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-module-list="plan">
      <PageHeader title={t("kind::企划")} description={t(plan.description)} />
      <EmptyState icon={Lightbulb} title={t("企划正在准备中")} description={t("很快就能在这里做企划；现在可以先在对话里和 Kumi 聊聊页面要给谁看、卖什么。")} />
    </div>
  );
}
