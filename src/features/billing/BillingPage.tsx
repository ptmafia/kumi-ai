import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { go, replaceRoute } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill } from "@/components/StatusPill";
import { useConfirm } from "@/components/useConfirm";
import { locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LoadError, SettingsHeader } from "@/features/settings/SettingsHeader";
import { paneLabel } from "@/features/settings/nav";
import { BILLING_TERMS } from "../../../shared/billing/terms";
import type { BillingDetails } from "../../../shared/billing/types";
import { billingApi, type BillingOverview, type InvoiceView, type OfflineInvoice } from "./api";
import {
  PRIMARY_LABEL,
  canCancel,
  cancelFacts,
  checkoutDoneText,
  checkoutResultFrom,
  formatBillingDate,
  invoiceStatusText,
  planName,
  invoiceTitle,
  overQuotaLine,
  planCard,
  primaryAction,
  taxInvoiceText,
} from "./billingCopy";
import { onBillingChanged } from "./billingEvents";
import { formatMoney } from "./format";
import { CREDITS_REFERENCE, CREDITS_REFERENCE_FREE, chargeBreakdown, heroPrice, outNeed, seatsLine, entitlementValue, forecastRows, forecastView, planIncludes, termsLine, whenOutRows, seatCanLine, seatPendingLine, seatReduce } from "./billingCopy";
import { Facts } from "./Facts";
import { SeatReduceDialog } from "./SeatReduceDialog";
import { ENTITLEMENT_FIELDS } from "../../../shared/billing/entitlements";
import { OfflineInvoiceView } from "./OfflineInvoiceView";
import { KeepDates } from "./KeepDates";
import { BillingDetailsForm, UpgradeDialog, type UpgradeTab } from "./UpgradeDialog";

/** 逾期时那张未付的付款通知书（最近的一张） */
export const openOfflineInvoice = (o: BillingOverview): InvoiceView | null => o.invoices.find((i) => i.channel === "offline" && i.status === "open") ?? null;

/** 「Visa •••• 4242」；没有卡品牌时写「银行卡」 */
function cardLabel(c: { brand: string; last4: string }): string {
  const brand = c.brand ? c.brand[0]!.toUpperCase() + c.brand.slice(1) : t("银行卡");
  return `${brand} •••• ${c.last4}`;
}

/** 区块外框：标题 + 正文 + 右侧操作（窄屏操作换到下一行） */
function Block({ id, title, actions, children }: { id: string; title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section data-billing-section={id} aria-labelledby={`billing-${id}`} className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`billing-${id}`} className="m-0 text-ui font-semibold text-ink">
          {title}
        </h2>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export type BillingHandlers = {
  primary: () => void;
  cancel: () => void;
  buyCredits: () => void;
  manageMembers: () => void;
  openPortal: () => void;
  editDetails: () => void;
  viewInvoice: (inv: InvoiceView) => void;
  /** 减少额外编辑者席位（B2：打开确认框）；撤回已安排的减少 */
  reduceSeats?: () => void;
  undoSeatReduction?: () => void;
  /** 正在处理的按钮（portal / renew / 某张账单） */
  busy?: string | null;
};

/**
 * 「套餐与账单」的五块（设计 7.2，自上而下、不加页签）：当前套餐 · 积分 · 编辑者席位 · 付款方式与开票信息 · 账单。
 * 不计费的工作空间（内部套餐）只有前三块：不付款、不开票，没有「付款方式与开票信息」；账单没有时也不显示（有过的照常列出）。
 * 纯展示（组件测试直接渲染）；取数、对话框与跳转在 BillingPage。
 */
export function BillingSections({ overview, now = Date.now(), h, detailsEditor }: { overview: BillingOverview; now?: number; h: BillingHandlers; detailsEditor?: ReactNode }) {
  const sub = overview.subscription;
  const open = openOfflineInvoice(overview);
  const card = planCard(sub, { now, openInvoice: open, offers: overview.plans, currency: overview.currency, salesEmail: overview.salesEmail });
  const primary = primaryAction(sub, { openInvoice: open });
  const bal = overview.balance;
  const l = locale();
  const internal = sub.plan === "internal";
  const unlimitedCredits = internal || sub.entitlements.monthlyCredits === null;
  const seatLimit = sub.entitlements.editorSeatsIncluded === null ? null : Math.max(sub.entitlements.editorSeatsIncluded, sub.seats);
  const card4 = sub.paymentMethod && "last4" in sub.paymentMethod ? sub.paymentMethod : null;
  const bank = sub.paymentMethod && "kind" in sub.paymentMethod;
  const details = sub.billingDetails;
  const fmtCredits = (n: number) => n.toLocaleString(l === "zh" ? "zh-CN" : l === "ja" ? "ja-JP" : "en-US");
  const breakdown = chargeBreakdown(sub);
  const terms = termsLine(sub);
  const out = !!bal && !unlimitedCredits && bal.available <= 0;
  const forecast = unlimitedCredits ? null : overview.forecast;
  const fv = forecastView(forecast ?? null, now);
  const frows = forecast && fv ? forecastRows(forecast) : [];
  const hero = heroPrice(sub);
  const seatsNote = seatsLine(sub);
  const canBuy = !unlimitedCredits && sub.plan !== "free";
  const need = out ? outNeed(forecast ?? null) : null;
  const reduceSeatsSubject = t("减少额外编辑者席位");
  const reduce = seatReduce(sub);
  const pendingLine = seatPendingLine(sub);
  // 没带 trial 的旧数据：试用中按加购那一档都是试用积分算
  const trial = bal ? Math.min(bal.trial ?? (sub.status === "trialing" ? bal.purchased : 0), bal.purchased) : 0;
  const bought = bal ? Math.max(0, bal.purchased - trial) : 0;

  // 进度条：套餐包含剩余 / 加购剩余，按「本期总额（月额度 + 加购剩余）」算比例（整数百分比）
  const total = bal ? Math.max(bal.monthly, bal.included) + bal.purchased : 0;
  const pct = (n: number) => (total > 0 ? Math.max(0, Math.min(100, Math.round((n * 100) / total))) : 0);

  return (
    <div className="flex flex-col gap-4">
      <Block
        id="plan"
        title={t(BILLING_TERMS.currentPlan)}
        actions={
          <>
            {canCancel(sub) && (
              <Button variant="ghost" size="sm" data-billing-cancel onClick={h.cancel}>
                {t(BILLING_TERMS.cancelPlan)}
              </Button>
            )}
            {primary && (
              <Button size="sm" data-billing-primary={primary} disabled={!!h.busy} onClick={h.primary}>
                {h.busy === "primary" && <Spinner aria-hidden />}
                {PRIMARY_LABEL[primary]()}
              </Button>
            )}
          </>
        }
      >
        <div className="flex flex-col gap-1">
          <p className="m-0 flex flex-wrap items-center gap-2 font-serif text-title-sm font-semibold text-ink" data-billing-plan-title>
            {card.title}
            {hero && (
              <span className="font-sans text-title-sm font-semibold text-ink tabular-nums" data-billing-hero-price>
                {hero}
              </span>
            )}
            {card.tone !== "neutral" && card.tone !== "ok" && (sub.status === "past_due" || sub.status === "canceled") && (
              <StatusPill tone={card.tone}>{sub.status === "past_due" ? t("付款逾期") : t("已取消")}</StatusPill>
            )}
          </p>
          <p className="m-0 text-ui text-ink-2" data-billing-plan-line>
            <KeepDates text={card.line} />
          </p>
          {breakdown && (
            <p className="m-0 text-caption text-ink-3" data-billing-charge-breakdown>
              {breakdown}
            </p>
          )}
          {terms && (
            <p className="m-0 text-caption text-ink-3" data-billing-terms>
              <KeepDates text={terms} />
            </p>
          )}
        </div>
        {/* 得到什么（B 定价透明）：按实际权益写几项，「查看全部」展开完整权益表（原生 details：键盘可达、不依赖动画） */}
        {!internal && (
          <div className="flex flex-col gap-1.5 border-t border-divider pt-3" data-billing-includes>
            <p className="m-0 text-caption text-ink-3">{t("这个套餐包含")}</p>
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {planIncludes(sub.entitlements).map((x, i) => (
                <li key={i} className="rounded-full bg-surface-2 px-2.5 py-0.5 text-caption text-ink">
                  {x}
                </li>
              ))}
            </ul>
            <details className="group text-caption text-ink-3" data-billing-all-entitlements>
              <summary className="w-fit cursor-pointer rounded-xs text-ink-2 underline-offset-2 outline-none hover:underline focus-visible:shadow-focus">
                <span className="group-open:hidden">{t("查看全部")}</span>
                <span className="hidden group-open:inline">{t("收起")}</span>
              </summary>
              {/* 窄屏上下排；宽屏两列，名字列给够宽度（日文的名字长，不能被值挤成一列） */}
              <dl className="m-0 mt-2 flex flex-col gap-1.5 sm:gap-1">
                {ENTITLEMENT_FIELDS.map((f) => (
                  <div key={f.key} data-entitlement-row className="flex flex-col sm:grid sm:grid-cols-[minmax(12rem,1fr)_minmax(0,1.2fr)] sm:gap-x-4">
                    <dt className="min-w-0 text-ink-3">{t(f.label)}</dt>
                    <dd className="m-0 min-w-0 text-ink-2 tabular-nums">{entitlementValue(f.key, sub.entitlements)}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </div>
        )}
        {sub.overQuota.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-1 rounded-md bg-warn-bg p-0 px-3 py-2 text-ui text-warn-fg" data-billing-over-quota>
            {sub.overQuota.map((q) => (
              <li key={q.key}>{overQuotaLine(q)}</li>
            ))}
          </ul>
        )}
      </Block>

      <Block
        id="credits"
        title={t(BILLING_TERMS.credits)}
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={() => go({ name: "settings", tab: "usage" })}>
              {t("查看用量")}
            </Button>
            {!unlimitedCredits && sub.plan !== "free" && (
              <Button variant="secondary" size="sm" data-billing-buy onClick={h.buyCredits}>
                {t(BILLING_TERMS.buyCredits)}
              </Button>
            )}
          </>
        }
      >
        {unlimitedCredits || !bal ? (
          <p className="m-0 text-ui text-ink-2">{t("不限额度")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-ui text-ink-2">
              <span className={cn("font-serif text-title-sm font-semibold tabular-nums", out ? "text-err-fg" : "text-ink")} data-billing-available>{fmtCredits(bal.available)}</span>
              {t("可用积分")}
            </p>
            <div
              role="img"
              aria-label={[
                bal.monthly > 0 ? t("套餐包含 {a} / {b}", { a: fmtCredits(bal.included), b: fmtCredits(bal.monthly) }) : null,
                bought > 0 || (bal.monthly === 0 && trial === 0) ? t("加购 {n}", { n: fmtCredits(bought) }) : null,
                trial > 0 ? t("试用积分 {n}", { n: fmtCredits(trial) }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              className="flex h-2 w-full overflow-hidden rounded-full bg-surface-2"
            >
              <span className="h-full bg-ink" style={{ width: `${pct(bal.included)}%` }} />
              <span className="h-full bg-ink-3" style={{ width: `${pct(bal.purchased)}%` }} />
            </div>
            <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-3">
              {bal.monthly > 0 && (
                <span>
                  <span aria-hidden className="mr-1 inline-block size-2 rounded-full bg-ink align-middle" />
                  {t("套餐包含 {a} / {b}", { a: fmtCredits(bal.included), b: fmtCredits(bal.monthly) })}
                </span>
              )}
              {/* 试用送的积分与真正买的加购分开写（都记在加购那一档，B3 / B10；B11 通读：试用的被写成「加购」会以为被收了钱） */}
              {(bought > 0 || (bal.monthly === 0 && trial === 0)) && (
                <span>
                  <span aria-hidden className="mr-1 inline-block size-2 rounded-full bg-ink-3 align-middle" />
                  {t("加购 {n}", { n: fmtCredits(bought) })}
                </span>
              )}
              {trial > 0 && (
                <span>
                  <span aria-hidden className="mr-1 inline-block size-2 rounded-full bg-ink-3 align-middle" />
                  {sub.trialEndsAt ? t("试用积分 {n}（{date} 失效）", { n: fmtCredits(trial), date: formatBillingDate(sub.trialEndsAt) }) : t("试用积分 {n}", { n: fmtCredits(trial) })}
                </span>
              )}
              {/* 用超的部分（透支，记在套餐包含那一档的负数）：之后有了积分先补上它（B11 通读：可用数和各档加起来对不上） */}
              {bal.included < 0 && (
                <span>{t("积分不够时让正在写的回答借用了 {n} 积分写完，不另收费：本周期内买的积分会先抵掉这部分，到新周期一笔勾销", { n: fmtCredits(-bal.included) })}</span>
              )}
              {sub.status === "trialing" ? (
                <span>{t("试用期间用的是试用积分和加购的积分；升级后按套餐每月发放积分（不结转），加购的 12 个月内有效")}</span>
              ) : (
                <span>{t("本周期到 {date}，之后套餐包含的积分重新发放（不结转）", { date: formatBillingDate(bal.periodEnd) })}</span>
              )}
            </p>
            {sub.plan === "free" && <p className="m-0 text-caption text-ink-3">{t("免费版不能购买积分：升级后可以购买")}</p>}
            {/* 会不会超（B 定价透明）：按近 7 天的用法预测本周期，按来源拆开 */}
            {fv && (
              <div className={cn("mt-1 flex flex-col gap-2 rounded-md px-3 py-2.5", fv.tone === "warn" ? "bg-warn-bg" : "bg-surface-2")} data-billing-forecast data-forecast-tone={fv.tone}>
                <p className="m-0 flex flex-col gap-0.5 text-ui">
                  <span className="text-caption font-medium text-ink-3">{t("本周期预计")}</span>
                  <span className={fv.tone === "warn" ? "text-warn-fg" : "text-ink"}>
                    <KeepDates text={fv.text} />
                  </span>
                </p>
                {frows.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <p className="m-0 text-caption text-ink-3">{t("按来源（占本周期预计）")}</p>
                    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                      {frows.map((r) => (
                        <li key={r.key} data-forecast-source={r.key} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_2.75rem] items-center gap-x-3 text-caption sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_3rem]">
                          <span className="min-w-0 break-words text-ink-2">{r.label}</span>
                          <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-surface">
                            <span className="block h-full rounded-full bg-ink-3" style={{ width: `${Math.max(2, r.share)}%` }} />
                          </span>
                          <span className="text-right text-ink-2 tabular-nums">{r.share}%</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {fv.tone === "warn" && (
                  <div className="flex flex-col gap-2">
                    {frows[0] && frows[0].key !== "rest" && (
                      <p className="m-0 text-caption text-warn-fg">{t("主要用在「{source}」（占 {n}%）。", { source: frows[0].label, n: frows[0].share })}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {canBuy && (
                        <Button size="sm" data-forecast-buy onClick={h.buyCredits}>
                          {t(BILLING_TERMS.buyCredits)}
                        </Button>
                      )}
                      {primary && (primary === "upgrade" || primary === "change") && (
                        <Button size="sm" variant="secondary" data-forecast-upgrade onClick={h.primary}>
                          {PRIMARY_LABEL[primary]()}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" data-forecast-usage onClick={() => go({ name: "settings", tab: "usage" })}>
                        {t("查看用量")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {/* 积分怎么算：收进可展开的说明，不挡在余额和预计之间 */}
            <details className="group text-caption text-ink-3" data-billing-credits-how>
              <summary className="w-fit cursor-pointer rounded-xs text-ink-2 underline-offset-2 outline-none hover:underline focus-visible:shadow-focus">{t("积分怎么算")}</summary>
              <p className="m-0 mt-1.5">{t(sub.plan === "free" ? CREDITS_REFERENCE_FREE : CREDITS_REFERENCE)}</p>
            </details>
          </div>
        )}
      </Block>

      {/* 超了会怎样（B 定价透明）：常驻说明；已经用完时高亮 */}
      {bal && !unlimitedCredits && (
        <section
          data-billing-section="when-out"
          data-when-out={out ? "now" : "later"}
          aria-labelledby="billing-when-out"
          className={cn("flex flex-col gap-2 rounded-lg border bg-surface p-4", out ? "border-err-fg" : "border-border-soft")}
        >
          <h2 id="billing-when-out" className={cn("m-0 text-ui font-semibold", out ? "text-err-fg" : "text-ink")}>
            {out ? <KeepDates text={t("积分已用完 · {date} 自动恢复", { date: formatBillingDate(bal.periodEnd) })} /> : t("积分用完后")}
          </h2>
          {out && (need || canBuy || primary === "upgrade" || primary === "change") && (
            <div className="flex flex-col gap-2">
              {need && (
                <p className="m-0 text-ui text-ink">
                  <KeepDates text={need} />
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {canBuy && (
                  <Button size="sm" data-when-out-buy onClick={h.buyCredits}>
                    {t(BILLING_TERMS.buyCredits)}
                  </Button>
                )}
                {primary && (primary === "upgrade" || primary === "change") && (
                  <Button size="sm" variant={canBuy ? "secondary" : "primary"} data-when-out-upgrade onClick={h.primary}>
                    {PRIMARY_LABEL[primary]()}
                  </Button>
                )}
              </div>
            </div>
          )}
          <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-1.5 text-ui sm:grid-cols-[minmax(7rem,max-content)_1fr]">
            {(() => {
              const r = whenOutRows(sub, bal);
              return (
                <>
                  <dt className="text-ink-3">{t("会暂停")}</dt>
                  <dd className="m-0 text-ink-2">{r.pause}</dd>
                  <dt className="text-ink-3">{t("照常可用")}</dt>
                  <dd className="m-0 text-ink-2">{r.keep}</dd>
                  <dt className="text-ink-3">{t("不会自动扣费")}</dt>
                  <dd className="m-0 text-ink-2">{r.nofee}</dd>
                  <dt className="text-ink-3">{t("怎么继续")}</dt>
                  <dd className="m-0 text-ink">
                    <KeepDates text={r.next} />
                  </dd>
                </>
              );
            })()}
          </dl>
        </section>
      )}

      <Block
        id="seats"
        title={t(BILLING_TERMS.editorSeats)}
        actions={
          <Button variant="secondary" size="sm" onClick={h.manageMembers}>
            {t("管理成员")}
          </Button>
        }
      >
        <p className="m-0 text-ui text-ink-2" data-billing-seats>
          {seatLimit === null ? t("编辑者 {n} 位 · 不限", { n: sub.editors }) : t("编辑者 {used} / {limit}", { used: sub.editors, limit: seatLimit })}
          <span className="ml-2 text-caption text-ink-3">{t("（含所有者；成员和查看者不占席位）")}</span>
        </p>
        {seatsNote && (
          <p className="m-0 text-caption text-ink-3" data-billing-extra-seats>
            {seatsNote}
            {reduce.kind === "contact" && (
              <>
                {l === "en" ? " " : ""}
                {t("要减少额外席位：")}
                {l === "en" ? " " : ""}
                {overview.salesEmail ? (
                  <a className="text-ink-2 underline underline-offset-2" href={`mailto:${overview.salesEmail}?subject=${encodeURIComponent(reduceSeatsSubject)}`}>
                    {t("联系我们")}
                  </a>
                ) : (
                  t("联系你的 Kumi 对接人")
                )}
              </>
            )}
          </p>
        )}
        {/* 减少额外席位（B2）：下个周期生效、本期不退、生效前可撤回 */}
        {reduce.kind === "can" && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-divider pt-3">
            <p className="m-0 min-w-0 flex-1 basis-64 text-caption text-ink-2">
              <KeepDates text={seatCanLine(sub) ?? ""} />
            </p>
            <Button variant="secondary" size="sm" data-seat-reduce onClick={h.reduceSeats}>
              {t("减少席位")}
            </Button>
          </div>
        )}
        {reduce.kind === "full" && (
          <p className="m-0 border-t border-divider pt-3 text-caption text-ink-2" data-seat-full>
            {t("额外席位都有人在用。要减少，先到「成员」页，把不需要搭建内容的人改为「成员」或「查看者」角色（不占席位），再回来减少。")}{" "}
            <button type="button" data-seat-full-members className="relative hit-area rounded-xs text-ink-2 underline underline-offset-2 outline-none focus-visible:shadow-focus" onClick={h.manageMembers}>
              {t("去成员页")}
            </button>
          </p>
        )}
        {reduce.kind === "scheduled" && (
          <p className="m-0 border-t border-divider pt-3 text-caption text-ink-2" data-seat-scheduled>
            <KeepDates text={t("已安排 {date} 改为{plan}：席位要等那之后再调。", { date: formatBillingDate(reduce.at), plan: planName(reduce.plan) })} />
          </p>
        )}
        {pendingLine && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md bg-surface-2 px-3 py-2.5" data-seat-pending>
            <p className="m-0 min-w-0 flex-1 basis-64 text-ui text-ink">
              <KeepDates text={pendingLine} />
            </p>
            {reduce.kind === "pending" && reduce.canUndo ? (
              <Button variant="secondary" size="sm" data-seat-undo disabled={h.busy === "seat-undo"} onClick={h.undoSeatReduction}>
                {h.busy === "seat-undo" && <Spinner aria-hidden />}
                {t("撤回减少")}
              </Button>
            ) : (
              sub.scheduled && (
                <p className="m-0 w-full text-caption text-ink-2">
                  <KeepDates text={t("已安排 {date} 改为{plan}：席位要等那之后再调。", { date: formatBillingDate(sub.scheduled.at), plan: planName(sub.scheduled.plan) })} />
                </p>
              )
            )}
          </div>
        )}
      </Block>

      {/* 不计费（内部套餐，走查 12 建议）：不付款、不开票，「付款方式与开票信息」整块不显示；账单没有时也不显示（有过的照常列出） */}
      {!internal && (
        <Block id="payment" title={t("付款方式与开票信息")}>
          <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-2 text-ui sm:grid-cols-[8rem_1fr_auto] sm:items-center">
            <dt className="text-ink-3">{t(BILLING_TERMS.paymentMethod)}</dt>
            <dd className="m-0 min-w-0 text-ink" data-billing-payment-method>
              {card4 ? cardLabel(card4) : bank ? t(BILLING_TERMS.bankTransfer) : t("还没有：选择套餐付款时添加")}
            </dd>
            <div>
              {card4 && (
                <Button variant="secondary" size="sm" disabled={h.busy === "portal"} onClick={h.openPortal}>
                  {h.busy === "portal" ? <Spinner aria-hidden /> : <ExternalLink />}
                  {t("管理")}
                </Button>
              )}
            </div>
            <dt className="text-ink-3">{t(BILLING_TERMS.billingDetails)}</dt>
            <dd className="m-0 min-w-0 break-words text-ink" data-billing-details>
              {details?.name ? [details.name, details.taxId].filter(Boolean).join(" · ") : <span className="text-ink-3">{t("还没有填写")}</span>}
            </dd>
            <div>
              {!detailsEditor && (
                <Button variant="secondary" size="sm" onClick={h.editDetails}>
                  {t("编辑")}
                </Button>
              )}
            </div>
          </dl>
          {detailsEditor}
        </Block>
      )}

      {(!internal || overview.invoices.length > 0) && (
        <Block id="invoices" title={t(BILLING_TERMS.invoices)}>
          {overview.invoices.length === 0 ? (
            <p className="m-0 text-ui text-ink-3">{t("还没有账单")}</p>
          ) : (
            <div className="-mx-4 overflow-x-auto px-4">
              <table className="w-full min-w-[34rem] border-collapse text-ui">
                <thead>
                  <tr className="text-left text-caption text-ink-3">
                    <th className="py-1.5 pr-3 font-normal">{t("日期")}</th>
                    <th className="py-1.5 pr-3 font-normal">{t("内容")}</th>
                    <th className="py-1.5 pr-3 text-right font-normal">{t("金额")}</th>
                    <th className="py-1.5 pr-3 font-normal">{t("状态")}</th>
                    <th className="py-1.5 pr-3 font-normal">{t("发票")}</th>
                    <th className="py-1.5 font-normal">
                      <span className="sr-only">{t("操作")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {overview.invoices.map((inv) => (
                    <tr key={inv.id} className="border-t border-divider" data-invoice={inv.number}>
                      <td className="py-2 pr-3 whitespace-nowrap text-ink-2 tabular-nums">{formatBillingDate(inv.createdAt)}</td>
                      <td className="py-2 pr-3 text-ink">
                        <span className="block">{invoiceTitle(inv)}</span>
                        <span className="block text-caption text-ink-3">{inv.number}</span>
                      </td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap text-ink tabular-nums">{formatMoney(inv.total, inv.currency, l)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <StatusPill tone={inv.status === "paid" ? "ok" : inv.status === "open" ? "warn" : "neutral"}>{invoiceStatusText(inv.status)}</StatusPill>
                        {/* 逾期时取消（B2）后那张没扣成功的银行卡账单：订阅已经不在，写清不会再扣（作不作废待拍板） */}
                        {inv.status === "open" && inv.channel === "stripe" && sub.channel !== "stripe" && (
                          <span className="mt-0.5 block text-caption whitespace-normal text-ink-3" data-invoice-canceled-note>
                            {t("订阅已取消，不会再自动扣款")}
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-caption text-ink-2">{taxInvoiceText(inv)}</td>
                      <td className="py-2 text-right">
                        {inv.hostedUrl ? (
                          <Button variant="ghost" size="sm" asChild>
                            <a href={inv.hostedUrl} target="_blank" rel="noreferrer">
                              {t("查看")}
                            </a>
                          </Button>
                        ) : inv.channel === "offline" ? (
                          <Button variant="ghost" size="sm" disabled={h.busy === inv.id} onClick={() => h.viewInvoice(inv)}>
                            {t("查看")}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Block>
      )}
    </div>
  );
}

/** 付款回来的结果提示：处理中（轮询）/ 完成 / 超时 / 取消 */
type CheckoutNote = { tone: "info" | "ok" | "warn"; text: string } | null;
const POLL_MS = 2000;
const POLL_MAX_MS = 30_000;
/** 付款页跳回来的结果（#/settings/billing?checkout=success|cancel，路由保留这个参数）：读到就换回不带参数的地址，结果留到轮询结束 */
let pendingCheckout: { result: "success" | "cancel"; at: number } | null = null;
function takeCheckoutResult(): typeof pendingCheckout {
  const result = checkoutResultFrom(window.location.hash);
  if (result) {
    pendingCheckout = { result, at: Date.now() };
    replaceRoute({ name: "settings", tab: "billing" });
  }
  return pendingCheckout;
}
/** 付款成功的那张账单：最近 15 分钟内付的 */
const recentPaid = (o: BillingOverview, now: number) => o.invoices.find((i) => i.status === "paid" && (i.paidAt ?? i.createdAt) >= now - 15 * 60_000);

/**
 * 工作空间设置 →「套餐与账单」（仅所有者；设计 7.2；计划 B7）。五块自上而下；升级 / 改套餐 / 买积分都是同一个升级对话框。
 * 从 Stripe Checkout（或测试付款页）回来时地址带 ?checkout=success|cancel：顶部一句结果；订阅由 webhook 晚一步开通，
 * 成功时显示「付款处理中…」并每 2 秒取一次，最多 30 秒。
 */
export function BillingPage() {
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState<UpgradeTab | null>(null);
  const [invoice, setInvoice] = useState<OfflineInvoice | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<CheckoutNote>(null);
  const [reducing, setReducing] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const alive = useRef(true);
  useEffect(() => {
    // 开发模式的 StrictMode 会先卸载再挂载一次：挂载时要重新置 true
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const o = await billingApi.overview();
      if (alive.current) {
        setOverview(o);
        setError(null);
      }
      return o;
    } catch (e) {
      if (alive.current) setError((e as Error).message);
      return null;
    }
  }, []);
  useEffect(() => onBillingChanged(() => void load()), [load]);

  // 从付款页回来：结果记在模块里直到轮询结束（页面在启动过程中可能被重新挂载，地址里的 ?checkout= 只读一次就清掉）
  useEffect(() => {
    const pending = takeCheckoutResult();
    if (pending?.result === "cancel") {
      setNote({ tone: "warn", text: t("已取消付款，没有扣款") });
      pendingCheckout = null;
    }
    void (async () => {
      let o = await load();
      if (pending?.result !== "success") return;
      while (alive.current && pendingCheckout === pending) {
        const done = o && recentPaid(o, pending.at);
        if (done) {
          pendingCheckout = null;
          return setNote({ tone: "ok", text: checkoutDoneText(done) });
        }
        if (Date.now() - pending.at >= POLL_MAX_MS) {
          pendingCheckout = null;
          return setNote({ tone: "warn", text: t("付款已提交，开通可能还要几分钟：稍后刷新本页查看") });
        }
        setNote({ tone: "info", text: t("付款处理中…") });
        await new Promise((r) => setTimeout(r, POLL_MS));
        o = await load();
      }
    })();
  }, [load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  // 不计费（内部套餐）没有付款方式与账单那两块：说明行也不提
  const header = (
    <SettingsHeader
      title={paneLabel("billing")}
      description={overview?.subscription.plan === "internal" ? t("当前套餐、积分与编辑者席位") : t("当前套餐、积分、编辑者席位、付款方式与账单")}
    />
  );
  if (invoice)
    return (
      <>
        {header}
        <div className="mx-4 mb-8 flex max-w-3xl flex-col gap-3 md:mx-8">
          <div>
            <Button variant="ghost" size="sm" onClick={() => setInvoice(null)}>
              <ArrowLeft />
              {t("返回套餐与账单")}
            </Button>
          </div>
          <OfflineInvoiceView data={invoice} />
        </div>
      </>
    );

  const sub = overview?.subscription;
  const open = overview ? openOfflineInvoice(overview) : null;
  const h: BillingHandlers = {
    busy,
    primary: () => {
      if (!overview || !sub) return;
      const a = primaryAction(sub, { openInvoice: open });
      setNote(null);
      if (a === "upgrade" || a === "change") setUpgrade("plans");
      else if (a === "renew")
        void run("primary", async () => {
          await billingApi.renew();
          toast.success(t("已恢复订阅"));
          await load();
        });
      else if (a === "update_payment") void run("portal", async () => window.location.assign((await billingApi.portal()).url));
      else if (a === "view_instructions" && open) void run(open.id, async () => setInvoice(await billingApi.invoice(open.id)));
    },
    cancel: () => {
      if (!sub) return;
      // 四问（B2）：什么时候生效、钱、哪些会变、能不能撤回；付款逾期时立即改为免费版
      const unpaid = overview?.invoices.find((i) => i.channel === "stripe" && i.status === "open");
      const f = cancelFacts(sub, { balance: overview?.balance ?? null, unpaid: unpaid ? { total: unpaid.total, currency: unpaid.currency } : null });
      ask({
        title: f.title,
        description: <Facts rows={f.rows} />,
        confirmLabel: f.confirm,
        cancelLabel: f.keep,
        errorPrefix: t("取消订阅失败："),
        successMessage: f.success,
        onConfirm: async () => {
          await billingApi.cancel();
          await load();
        },
      });
    },
    buyCredits: () => {
      setNote(null);
      setUpgrade("credits");
    },
    manageMembers: () => go({ name: "settings", tab: "members" }),
    reduceSeats: () => setReducing(true),
    undoSeatReduction: () =>
      void run("seat-undo", async () => {
        const r = await billingApi.undoSeatReduction();
        toast.success(t("已撤回，席位保持 {n} 个", { n: r.seats }));
        await load();
      }),
    openPortal: () => void run("portal", async () => window.location.assign((await billingApi.portal()).url)),
    editDetails: () => setEditing(true),
    viewInvoice: (inv) => void run(inv.id, async () => setInvoice(await billingApi.invoice(inv.id))),
  };
  const saveDetails = (d: BillingDetails) =>
    void run("details", async () => {
      await billingApi.saveDetails(d);
      setEditing(false);
      toast.success(t("开票信息已保存"));
      await load();
    });

  return (
    <>
      {header}
      <div className="mx-4 mb-8 flex max-w-3xl flex-col gap-4 md:mx-8">
        {note && (
          <p
            role="status"
            data-checkout-note={note.tone}
            className={cn(
              "m-0 flex items-center gap-2 rounded-md px-3 py-2 text-ui",
              note.tone === "ok" ? "bg-ok-bg text-ok-fg" : note.tone === "warn" ? "bg-warn-bg text-warn-fg" : "bg-surface-2 text-ink-2",
            )}
          >
            {note.tone === "info" && <Spinner aria-hidden />}
            {note.text}
          </p>
        )}
        {error && !overview && <LoadError what={paneLabel("billing")} message={error} onRetry={() => void load()} />}
        {!overview && !error && (
          <p className="m-0 flex items-center gap-2 text-ui text-ink-3">
            <Spinner aria-hidden />
            {t("加载中…")}
          </p>
        )}
        {overview && (
          <BillingSections
            overview={overview}
            h={h}
            detailsEditor={
              editing ? (
                <div className="flex flex-col gap-3 border-t border-divider pt-3">
                  <BillingDetailsForm id="billing-details-edit" initial={overview.subscription.billingDetails} onSubmit={saveDetails} />
                  <div className="flex justify-end gap-2">
                    <Button variant="secondary" size="sm" disabled={busy === "details"} onClick={() => setEditing(false)}>
                      {t("取消")}
                    </Button>
                    <Button size="sm" type="submit" form="billing-details-edit" disabled={busy === "details"}>
                      {busy === "details" && <Spinner aria-hidden />}
                      {t("保存")}
                    </Button>
                  </div>
                </div>
              ) : undefined
            }
          />
        )}
      </div>
      <UpgradeDialog open={upgrade !== null} initialTab={upgrade ?? "plans"} onClose={() => setUpgrade(null)} onChanged={() => void load()} />
      {confirmEl}
      {reducing && sub && (
        <SeatReduceDialog
          sub={sub}
          onClose={() => setReducing(false)}
          onManageMembers={() => {
            setReducing(false);
            go({ name: "settings", tab: "members" });
          }}
        />
      )}
    </>
  );
}
