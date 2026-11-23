// 站内触达的「更新投放」确认卡（计划 2026-11-22-ptengine-native Task 29；设计 §9.10、§9.18 Q9；静态稿 p5-05「更新投放卡」）。
// 投放中改人群 / 页面 / 出现时机 / 频次 / 排期 / 文案都走这张卡（Agent 的 onsite_update 与编辑页的对话框同一份）：只列改动，人群或页面变了高亮，
// 并写明「之前的数据保留，之后按新的算」；在 Ptengine 里被改过、用 Kumi 的设置盖回时（resync）也列在这里。文字由服务端写好。
// 结束可选 A/B（Task 32，action end_ab；Agent 的 onsite_ab_end 与数据页签的对话框同一份）也是这张卡：改了什么（A/B 测试 → 只留哪一版、两版创意留下版本 B 时的文案）
// + 现在的判胜结论 + 结论记不记（facts，服务端写好）。
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ONSITE_CARD_NOTE, type OnsiteBlock, type OnsitePlan } from "../../../shared/onsite/publish.ts";
import { ImpactLine, PlanNotes } from "./PublishCard";

export function updateCardSummary(p: (Pick<OnsitePlan, "items" | "resync"> & Partial<Pick<OnsitePlan, "action" | "ab">>) | null): { title: string; confirm: string } {
  const name = p?.items[0]?.name ?? "";
  if (p?.action === "end_ab") return { title: name ? t("结束「{name}」的 A/B 测试？", { name }) : t("结束这条站内触达的 A/B 测试？"), confirm: p.ab ? t("结束测试，留下「{name}」", { name: p.ab.keepLabel }) : t("结束测试") };
  return { title: name ? t("更新投放中的「{name}」？", { name }) : t("更新投放中的站内触达？"), confirm: p?.resync ? t("用 Kumi 的设置重新发布") : t("更新投放") };
}

export function UpdateCard({ plan, blockingSlot }: { plan: OnsitePlan; blockingSlot?: (b: OnsiteBlock) => ReactNode }) {
  const item = plan.items[0];
  // 「人群或页面变了」只在这两项真的变了时说；A/B 测试那一行另说一句
  const scope = plan.changes.some((c) => c.highlight && (c.field === "audience" || c.field === "pages"));
  const abChanged = plan.action !== "end_ab" && plan.changes.some((c) => c.field === "ab");
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-onsite-update-card={item?.id}>
      {item && (
        <p className="m-0 text-caption break-words text-ink-2">
          {item.formLabel}
          {item.copy && (
            <>
              {" · "}
              <span className="text-ink" data-user-content>
                「{item.copy}」
              </span>
            </>
          )}
        </p>
      )}
      {plan.changes.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label={t("改了什么")}>
          {plan.changes.map((c, i) => (
            <li key={i} className={cn("grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] gap-x-3 rounded-md px-2 py-1.5 text-caption", c.highlight ? "bg-warn-surface" : "bg-surface-2")} data-change={c.field} data-highlight={c.highlight || undefined}>
              <span className={cn("text-ink-3", c.highlight && "font-medium text-warn-fg")}>{c.label}</span>
              {c.field === "ptengine" ? (
                <span className="min-w-0 break-words text-ink">{c.after}</span>
              ) : (
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 break-words">
                  <span className="whitespace-pre-line text-ink-3 line-through decoration-ink-4" data-user-content>
                    {c.before}
                  </span>
                  <ArrowRight aria-label={t("改成")} className="size-3 shrink-0 self-center text-ink-3" />
                  <span className="font-medium whitespace-pre-line text-ink" data-user-content>
                    {c.after}
                  </span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {scope && plan.action !== "end_ab" && <p className="m-0 text-caption text-warn-fg">{t("人群或页面变了：之前的数据保留，之后的数据按新的设置算，数据页签里会标出分界。")}</p>}
      {abChanged && (
        <p className="m-0 text-caption text-warn-fg" data-onsite-update-ab-note>
          {t("A/B 测试变了：从更新生效那一刻重新算这一轮的天数和数据，之前的数不算进去。")}
        </p>
      )}
      {plan.action === "end_ab" && !!plan.facts?.length && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption text-ink-2" data-onsite-ab-end-facts>
          {plan.facts.map((f, i) => (
            <li key={i} className={cn("[overflow-wrap:anywhere]", i === 0 && "font-medium text-ink")} data-user-content={i > 0 || undefined}>
              {f}
            </li>
          ))}
        </ul>
      )}
      <PlanNotes plan={plan} blockingSlot={blockingSlot} />
      <ImpactLine text={plan.action === "end_ab" ? t("影响真实访客：确认后访客不再分组，都看到留下的这一版，通常几分钟内生效。") : t(ONSITE_CARD_NOTE.update)} />
    </div>
  );
}
