// 站内触达的「接着做 / 放弃 / 删除」确认卡（计划 2026-11-22-ptengine-native Task 29 评审：Agent 的 onsite_job / onsite_delete，forced）：
// 这一条是谁（与停止卡同样的摘要）+ 会怎样（facts，服务端按看的人的语言写好）+ 提醒 / 阻止项。编辑页的进度条上同样的操作直接是按钮（人就在那一页）。
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import type { OnsiteBlock, OnsitePlan } from "../../../shared/onsite/publish.ts";
import { ItemFields, PlanNotes } from "./PublishCard";

export function actionCardSummary(p: Pick<OnsitePlan, "action" | "items"> | null): { title: string; confirm: string; danger: boolean } {
  const name = p?.items[0]?.name ?? "";
  if (p?.action === "delete") return { title: name ? t("删除站内触达「{name}」？", { name }) : t("删除这条站内触达？"), confirm: t("移到回收站"), danger: true };
  if (p?.action === "discard") return { title: name ? t("放弃「{name}」这一次的发布 / 更新？", { name }) : t("放弃这一次的发布 / 更新？"), confirm: t("放弃"), danger: true };
  return { title: name ? t("接着做「{name}」停下的那一步？", { name }) : t("接着做停下的那一步？"), confirm: t("接着做"), danger: false };
}

export function ActionCard({ plan, blockingSlot }: { plan: OnsitePlan; blockingSlot?: (b: OnsiteBlock) => ReactNode }) {
  const item = plan.items[0];
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-onsite-action-card={plan.action}>
      {item && <ItemFields item={item} compact />}
      {!!plan.facts?.length && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption text-ink-2" data-onsite-action-facts>
          {plan.facts.map((f) => (
            <li key={f} className="[overflow-wrap:anywhere]">
              {f}
            </li>
          ))}
        </ul>
      )}
      <PlanNotes plan={plan} blockingSlot={blockingSlot} />
    </div>
  );
}
