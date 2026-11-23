// 站内触达的停止确认卡（计划 2026-11-22-ptengine-native Task 29；设计 §9.10；静态稿 p5-05「停止确认卡」）：停掉 Ptengine 里的投放、数据保留、之后可以重新开始（再确认一次）；
// 出现时机是页面事件时写明会重新发布这页去掉触发代码。Agent 的 onsite_stop 与编辑页的对话框同一份。
import { useId, type ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { ONSITE_CARD_NOTE, type OnsiteBlock, type OnsitePlan } from "../../../shared/onsite/publish.ts";
import { ONSITE_MIN_SAMPLE } from "../../../shared/onsite/report.ts";
import { ImpactLine, ItemFields, PlanNotes } from "./PublishCard";

export function stopCardSummary(p: Pick<OnsitePlan, "items"> | null): { title: string; confirm: string } {
  const name = p?.items[0]?.name ?? "";
  return { title: name ? t("停止投放「{name}」？", { name }) : t("停止投放？"), confirm: t("停止投放") };
}

/**
 * 停止时记一条结论（Task 31）：对话框里与会话的确认卡上都能勾选、写备注（卡上改的是 onsite_stop 的参数 conclusion / note，记不记进指纹）；
 * 不能改时（已确认、没有权限）只读一行（plan.conclusion）。曝光不到 100 人时勾了也不记（服务端回 small_sample）。
 */
export type StopConclusion = { record: boolean; note: string; onChange: (v: { record: boolean; note: string }) => void };

export function StopCard({ plan, blockingSlot, conclusion }: { plan: OnsitePlan; blockingSlot?: (b: OnsiteBlock) => ReactNode; conclusion?: StopConclusion }) {
  const item = plan.items[0];
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-onsite-stop-card={item?.id}>
      {item && <ItemFields item={item} compact />}
      {item?.pageEvent && <p className="m-0 text-caption text-ink-3">{t("这条是页面里发生某件事时出现的：停止后 Kumi 会重新发布这个页面，去掉触发代码。")}</p>}
      <PlanNotes plan={plan} blockingSlot={blockingSlot} />
      {conclusion ? (
        <div className="flex flex-col gap-2 rounded-md bg-surface-2 px-3 py-2" data-onsite-stop-conclusion={conclusion.record ? "on" : "off"}>
          <div className="flex items-start gap-2">
            <Checkbox id={`${id}-c`} className="mt-0.5" checked={conclusion.record} onCheckedChange={(v) => conclusion.onChange({ record: v === true, note: conclusion.note })} data-onsite-stop-conclude />
            <label htmlFor={`${id}-c`} className="flex min-w-0 cursor-pointer flex-col gap-0.5">
              <span className="text-ui text-ink">{t("onsite-data::停止时记一条结论")}</span>
              <span className="text-caption text-ink-3">{t("onsite-data::把对谁、在哪、什么时候说了什么和效果写成一句话，以后做企划、对同一人群提方案时会用到。")}</span>
              <span className="text-caption text-ink-3" data-onsite-stop-min-sample>{t("onsite-data::曝光不到 {n} 人时不记：数据太少，结论容易把以后的企划带偏。", { n: ONSITE_MIN_SAMPLE })}</span>
            </label>
          </div>
          {conclusion.record && (
            <Textarea aria-label={t("onsite-data::结论的备注（可选）")} value={conclusion.note} maxLength={500} rows={2} placeholder={t("onsite-data::备注（可选）：你觉得为什么是这个结果")} onChange={(e) => conclusion.onChange({ record: true, note: e.target.value })} data-onsite-stop-note />
          )}
        </div>
      ) : plan.conclusion ? (
        <p className="m-0 text-caption text-ink-2" data-onsite-stop-conclusion={plan.conclusion.record ? "on" : "off"}>
          {plan.conclusion.record ? (plan.conclusion.note ? t("onsite-data::停止时会记一条结论（备注：{note}）", { note: plan.conclusion.note }) : t("onsite-data::停止时会记一条结论：这条的效果写成一句话，以后企划、提方案时会用到")) : t("onsite-data::停止时不记结论")}
        </p>
      ) : null}
      <ImpactLine text={t(ONSITE_CARD_NOTE.stop)} />
    </div>
  );
}
