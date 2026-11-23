// 站内触达的发布确认卡（计划 2026-11-22-ptengine-native Task 29；设计 §9.10；静态稿 p5-05；docs/CARDS.md「站内触达的确认卡」）。
// 正文 PublishCard：会话里 Agent 的 onsite_publish 确认卡（PreviewPanel，只读；MCP Apps 的确认卡也打包它，所以这里不引接口与对话框）
// 与编辑页「发布…」的对话框（PublishDialog.tsx）是同一份——形式 + 一句文案、人群（名 + 规模）、页面（逐条）、何时出现、频次、设备、排期、档案与月投放人数配额；
// 企划里批量时列 N 条；影响真实访客写明。文字由服务端按看卡的人的语言写好。界面只叫「站内触达 / 弹窗 / 悬浮条」。
import type { ReactNode } from "react";
import { CircleAlert, TriangleAlert, Users } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ONSITE_CARD_NOTE, type OnsiteBlock, type OnsiteCardItem, type OnsitePlan } from "../../../shared/onsite/publish.ts";

/** 确认卡的标题与主按钮（会话的 approvalSummary 与对话框共用） */
export function publishCardSummary(p: Pick<OnsitePlan, "items" | "resumeFrom"> | null): { title: string; confirm: string } {
  const n = p?.items.length ?? 1;
  if (p?.resumeFrom) return { title: t("接着发布站内触达"), confirm: t("接着发布") };
  return n > 1 ? { title: t("开始投放 {n} 条站内触达？", { n }), confirm: t("开始投放 {n} 条", { n }) } : { title: t("开始投放这条站内触达？"), confirm: t("开始投放") };
}

/** 一行：左边字段名，右边内容（窄处换行不截断） */
export function Field({ label, children, highlight }: { label: string; children: ReactNode; highlight?: boolean }) {
  return (
    <div className={cn("grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption", highlight && "-mx-2 rounded-md bg-warn-surface px-2 py-1")}>
      <dt className={cn("text-ink-3", highlight && "font-medium text-warn-fg")}>{label}</dt>
      <dd className="m-0 min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

/** 卡上的一条（批量时每条一块；compact 只列名字、文案、人群） */
export function ItemFields({ item, compact, quota, profile }: { item: OnsiteCardItem; compact?: boolean; quota?: OnsitePlan["quota"]; profile?: { name: string } | null }) {
  return (
    <dl className="m-0 flex min-w-0 flex-col gap-1.5" data-onsite-card-item={item.id}>
      <Field label={t("形式")}>
        <span>{item.formLabel}</span>
        {item.copy && (
          <>
            {" · "}
            <span className="font-medium" data-user-content>
              「{item.copy}」
            </span>
          </>
        )}
      </Field>
      <Field label={t("人群")}>
        <span data-user-content>{item.audience.label}</span>
        {item.audience.size && <span className="text-ink-3">{` · ${item.audience.size}`}</span>}
      </Field>
      {!compact && (
        <>
          <Field label={t("页面")}>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {item.pages.map((p, i) => (
                <li key={i} className="text-caption break-all text-ink-2" data-user-content>
                  {p}
                </li>
              ))}
            </ul>
          </Field>
          <Field label={t("何时出现")}>
            <span>{item.start}</span>
            {item.notes.map((n, i) => (
              <span key={i} className="block text-ink-3">
                {n}
              </span>
            ))}
          </Field>
          <Field label={t("频次")}>{item.frequency}</Field>
          <Field label={t("设备")}>{item.device}</Field>
          <Field label={t("排期")}>{item.schedule}</Field>
          {profile && (
            <Field label={t("档案")}>
              <span data-user-content>{profile.name}</span>
              <span className="block text-ink-3" data-onsite-quota>
                {t(ONSITE_CARD_NOTE.quota, { name: profile.name })}
                {quota?.limit != null && quota.limit >= 0 && <span className="text-ink-3">{t("（本月已用 {used} / {limit} 人）", { used: (quota.used ?? 0).toLocaleString(), limit: quota.limit.toLocaleString() })}</span>}
              </span>
            </Field>
          )}
        </>
      )}
    </dl>
  );
}

/** 提醒与阻止项（三种卡共用）；blockingSlot：对话框在阻止项下面放就地修复 */
export function PlanNotes({ plan, blockingSlot }: { plan: OnsitePlan; blockingSlot?: (b: OnsiteBlock) => ReactNode }) {
  // 批量时阻止项写明是哪一条
  const whose = (b: OnsiteBlock) => (plan.items.length > 1 && b.id ? plan.items.find((x) => x.id === b.id) : undefined);
  return (
    <>
      {plan.warnings.length > 0 && (
        <div className="flex min-w-0 gap-2 rounded-md bg-warn-surface px-2.5 py-2 text-caption text-warn-fg" data-onsite-plan-warnings>
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <ul className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0">
            {plan.warnings.map((w, i) => (
              <li key={i} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.blocking.length > 0 && (
        <div role="alert" className="flex min-w-0 gap-2 rounded-md bg-err-surface px-2.5 py-2 text-caption text-err-fg" data-onsite-plan-blocking>
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <ul className="m-0 flex min-w-0 list-none flex-col gap-1.5 p-0">
            <li className="font-medium">{t("先处理这些才能继续：")}</li>
            {plan.blocking.map((b, i) => (
              <li key={i} className="flex min-w-0 flex-col gap-1 break-words" data-block={b.code}>
                <span>
                  {whose(b) && (
                    <strong className="font-medium" data-user-content>
                      {t("「{name}」：", { name: whose(b)!.copy ?? whose(b)!.name })}
                    </strong>
                  )}
                  {b.text}
                </span>
                {blockingSlot?.(b)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** 影响真实访客（卡底一行） */
export function ImpactLine({ text }: { text: string }) {
  return (
    <p className="m-0 flex min-w-0 items-start gap-1.5 text-caption text-ink-2" data-onsite-impact>
      <Users aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}

/** 发布确认卡正文（只读部分）：会话里与对话框里同一份 */
export function PublishCard({ plan, blockingSlot }: { plan: OnsitePlan; blockingSlot?: (b: OnsiteBlock) => ReactNode }) {
  const batch = plan.items.length > 1;
  const profile = plan.profiles.length === 1 ? plan.profiles[0]! : null;
  const first = plan.items[0];
  // 批量：各条只列名字、文案、人群；共用的页面与出现时机写一次（企划里批量建时共用）
  const sameForm = batch && !!first && plan.items.every((x) => x.formLabel === first.formLabel);
  const shared = batch && first && plan.items.every((x) => x.pages.join("\n") === first.pages.join("\n") && x.start === first.start && x.frequency === first.frequency && x.schedule === first.schedule && x.device === first.device);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-onsite-publish-card={plan.items.map((x) => x.id).join(",")}>
      {plan.resumeFrom && (
        <p className="m-0 rounded-md bg-surface-2 px-2.5 py-1.5 text-caption text-ink-2" data-onsite-resume>
          {t("上次停在了某一步：从那一步接着做，前面做完的不会重做，Ptengine 里不会多建。")}
        </p>
      )}
      {/* 阻止项与提醒放最前：先看到要处理什么 */}
      <PlanNotes plan={plan} blockingSlot={blockingSlot} />
      {batch ? (
        <>
          {/* 一行一条：文案、人群（标题与形式不重复写；形式相同时在下面写一次） */}
          <ol className="m-0 flex list-none flex-col divide-y divide-divider rounded-md bg-surface-2 p-0" data-onsite-card-rows>
            {plan.items.map((x) => {
              const blocked = plan.blocking.some((b) => b.id === x.id);
              return (
                <li key={x.id} className={cn("grid min-w-0 grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5 px-2.5 py-2 text-caption", blocked && "bg-err-surface/60")} data-onsite-card-item={x.id}>
                  <span className="min-w-0 font-medium break-words text-ink" data-user-content>
                    「{x.copy ?? x.name}」
                    {!sameForm && <span className="font-normal text-ink-3">{` · ${x.formLabel}`}</span>}
                  </span>
                  <span className={cn("min-w-0 break-words", blocked ? "text-err-fg" : "text-ink-2")} data-user-content>
                    {x.audience.label}
                  </span>
                </li>
              );
            })}
          </ol>
          {first && (
            <dl className="m-0 flex min-w-0 flex-col gap-1.5">
              {sameForm && <Field label={t("形式")}>{first.formLabel}</Field>}
              {shared && (
                <>
                  <Field label={t("页面")}>
                    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                      {first.pages.map((x, i) => (
                        <li key={i} className="text-caption break-all text-ink-2" data-user-content>
                          {x}
                        </li>
                      ))}
                    </ul>
                  </Field>
                  <Field label={t("何时出现")}>{first.start}</Field>
                  <Field label={t("频次")}>{first.frequency}</Field>
                  <Field label={t("排期")}>{first.schedule}</Field>
                </>
              )}
              {profile && (
                <Field label={t("档案")}>
                  <span data-user-content>{profile.name}</span>
                  <span className="block text-ink-3" data-onsite-quota>
                    {t(ONSITE_CARD_NOTE.quota, { name: profile.name })}
                    {plan.quota?.limit != null && plan.quota.limit >= 0 && t("（本月已用 {used} / {limit} 人）", { used: (plan.quota.used ?? 0).toLocaleString(), limit: plan.quota.limit.toLocaleString() })}
                  </span>
                </Field>
              )}
            </dl>
          )}
          {!shared && <p className="m-0 text-caption text-ink-3">{t("各条的页面与出现时机不同，打开每一条可以看。")}</p>}
        </>
      ) : (
        first && <ItemFields item={first} quota={plan.quota} profile={profile} />
      )}
      {plan.items.some((x) => x.pageEvent) && <p className="m-0 text-caption text-ink-3">{t("出现时机是页面里发生的事：开始投放后 Kumi 会重新发布这个页面，加上一小段触发代码。")}</p>}
      <ImpactLine text={t(ONSITE_CARD_NOTE.publish)} />
    </div>
  );
}
