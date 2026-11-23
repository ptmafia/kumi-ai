// 站内触达的停止确认卡（计划 2026-11-22-ptengine-native Task 29；设计 §9.10；静态稿 p5-05「停止确认卡」）：停掉 Ptengine 里的投放、数据保留、之后可以重新开始（再确认一次）；
// 出现时机是页面事件时写明会重新发布这页去掉触发代码。Agent 的 onsite_stop 与编辑页的对话框同一份。
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import { ONSITE_CARD_NOTE, type OnsiteBlock, type OnsitePlan } from "../../../shared/onsite/publish.ts";
import { ImpactLine, ItemFields, PlanNotes } from "./PublishCard";

export function stopCardSummary(p: Pick<OnsitePlan, "items"> | null): { title: string; confirm: string } {
  const name = p?.items[0]?.name ?? "";
  return { title: name ? t("停止投放「{name}」？", { name }) : t("停止投放？"), confirm: t("停止投放") };
}

export function StopCard({ plan, blockingSlot }: { plan: OnsitePlan; blockingSlot?: (b: OnsiteBlock) => ReactNode }) {
  const item = plan.items[0];
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-onsite-stop-card={item?.id}>
      {item && <ItemFields item={item} compact />}
      {item?.pageEvent && <p className="m-0 text-caption text-ink-3">{t("这条是页面里发生某件事时出现的：停止后 Kumi 会重新发布这个页面，去掉触发代码。")}</p>}
      <PlanNotes plan={plan} blockingSlot={blockingSlot} />
      <ImpactLine text={t(ONSITE_CARD_NOTE.stop)} />
    </div>
  );
}
