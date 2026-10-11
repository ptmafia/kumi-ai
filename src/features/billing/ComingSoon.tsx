import { Hourglass } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "@/features/settings/SettingsHeader";
import { paneLabel } from "@/features/settings/nav";

/** 「套餐与账单」「用量」两个分区的占位（计费 B0）：B7 / B8 换成真正的页面 */
export function BillingComingSoon({ pane }: { pane: "billing" | "usage" }) {
  return (
    <>
      <SettingsHeader
        title={paneLabel(pane)}
        description={pane === "billing" ? t("当前套餐、积分、编辑者席位、付款方式与账单") : t("本周期的积分用量，按来源、成员、Agent 或模型查看")}
      />
      <EmptyState icon={Hourglass} title={t("即将上线")} />
    </>
  );
}
