import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/CopyButton";
import { locale, t } from "@/lib/i18n";
import { BILLING_TERMS } from "../../../shared/billing/terms";
import type { OfflineInvoice } from "./api";
import { formatBillingDate, invoiceTitle } from "./billingCopy";
import { formatMoney } from "./format";

/**
 * 只打印付款通知书：页面其余部分隐藏，对话框的定位与滚动在打印时取消（升级对话框第三步、「套餐与账单 → 账单」的「查看」都用它）。
 */
const PRINT_CSS = `@media print {
  body * { visibility: hidden !important; }
  [data-offline-invoice], [data-offline-invoice] * { visibility: visible !important; }
  [data-offline-invoice] { position: absolute !important; inset: 0 auto auto 0 !important; width: 100% !important; padding: 24px !important; border: 0 !important; }
  [data-slot="dialog-content"], [data-slot="dialog-body-scroll"] { position: static !important; transform: none !important; max-height: none !important; overflow: visible !important; }
  [data-offline-invoice-actions] { display: none !important; }
}`;

/** 付款通知书的文字（「复制」用）：收款账户、金额、识别码、有效期 */
export function offlineInvoiceText(d: OfflineInvoice): string {
  const inv = d.invoice;
  const amount = formatMoney(inv.total, inv.currency, locale());
  const kv = (label: string, value: string) => t("{label}：{value}", { label, value });
  const lines = [
    `${t(BILLING_TERMS.paymentInstructions)} ${inv.number}`,
    ...(d.payee
      ? [kv(t("收款户名"), d.payee.name), kv(t("开户行"), [d.payee.bank, d.payee.branch].filter(Boolean).join(" ")), kv(t("账号"), [d.payee.type, d.payee.account].filter(Boolean).join(" "))]
      : [t("收款账户请联系我们获取")]),
    kv(t("金额"), amount),
    kv(t("识别码（转账附言）"), inv.reference ?? inv.number),
    ...(inv.dueAt ? [kv(t("付款截止"), formatBillingDate(inv.dueAt))] : []),
  ];
  return lines.join("\n");
}

/**
 * 付款通知书（设计 6.3；计划 B7）：收款户名、开户行、账号、金额、识别码、有效期，「复制」「打印」。
 * 对公转账时附言填识别码；到账后由平台确认，本期积分随即发放。打印样式只印这一块（@media print）。
 */
export function OfflineInvoiceView({ data, className }: { data: OfflineInvoice; className?: string }) {
  const inv = data.invoice;
  const amount = formatMoney(inv.total, inv.currency, locale());
  const rows: [string, string, boolean?][] = [
    ...(data.payee
      ? ([
          [t("收款户名"), data.payee.name],
          [t("开户行"), [data.payee.bank, data.payee.branch].filter(Boolean).join(" ")],
          [t("账号"), [data.payee.type, data.payee.account].filter(Boolean).join(" "), true],
        ] as [string, string, boolean?][])
      : []),
    [t("金额"), amount, true],
    [t("识别码（转账附言）"), inv.reference ?? inv.number, true],
    ...(inv.dueAt ? ([[t("付款截止"), formatBillingDate(inv.dueAt)]] as [string, string][]) : []),
    [t("内容"), invoiceTitle(inv)],
    ...(data.details?.name ? ([[t("付款方"), [data.details.name, data.details.taxId].filter(Boolean).join(" · ")]] as [string, string][]) : []),
    ...(data.jpRegistrationNo ? ([[t("登记号码"), data.jpRegistrationNo]] as [string, string][]) : []),
  ];
  return (
    <section data-offline-invoice aria-label={t(BILLING_TERMS.paymentInstructions)} className={className ?? "flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4"}>
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="m-0 font-serif text-title-sm font-semibold text-ink">{t(BILLING_TERMS.paymentInstructions)}</h3>
        <span className="text-caption text-ink-3">
          {inv.number} · {data.workspaceName}
        </span>
      </div>
      {!data.payee && <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-ui text-warn-fg">{t("收款账户请联系我们获取")}</p>}
      {/* 窄屏上下排（B11 通读：420 宽时账号、识别码被拆成两行，照着转账容易抄错） */}
      <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-0.5 text-ui sm:grid-cols-[minmax(6rem,auto)_1fr] sm:gap-y-2">
        {rows.map(([k, v, strong]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3 max-sm:mt-1.5">{k}</dt>
            <dd className={strong ? "m-0 min-w-0 break-words font-medium text-ink tabular-nums" : "m-0 min-w-0 break-words text-ink"}>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 text-caption text-ink-3">
        {inv.applies.type === "subscription"
          ? t("转账时请在附言里填写识别码。到账后（通常 1–3 个工作日）由我们确认，本期积分随即发放；付款截止日前没有到账，会回到生成这张通知书之前的套餐（例如试用或免费版）。")
          : t("转账时请在附言里填写识别码。到账后（通常 1–3 个工作日）由我们确认，积分随即到账。")}
      </p>
      <div data-offline-invoice-actions className="flex flex-wrap gap-2">
        <CopyButton text={offlineInvoiceText(data)} className="border-border-strong" />
        <Button type="button" variant="ghost" size="sm" onClick={() => window.print()}>
          <Printer />
          {t("打印")}
        </Button>
      </div>
    </section>
  );
}
