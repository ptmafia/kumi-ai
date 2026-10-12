// 平台管理「订阅」共用的小件：状态与流水的显示名、金额输入（按元 / 円 / 美元输入，存最小货币单位整数）、
// 抽屉与价目里就地展开的操作表单（字段 + 必填的原因 + 取消 / 确认），不另开对话框。
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { locale, t } from "@/lib/i18n";
import { msg } from "../../../../shared/i18n/index.ts";
import { PLAN_IDS, type Currency, type PlanId, type SubscriptionStatus } from "../../../../shared/billing/types";
import { PLAN_LABEL } from "../../../../shared/billing/plans";
import { packName } from "../billingCopy";
import { formatMoney } from "../format";

const isPlanId = (v: string): boolean => (PLAN_IDS as readonly string[]).includes(v);

export const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  trialing: msg("试用中"),
  active: msg("生效中"),
  pending_payment: msg("等待到账"),
  past_due: msg("逾期"),
  canceled: msg("已取消，到期后转为免费版"),
};

export const LEDGER_REASON_LABEL: Record<string, string> = {
  period_reset: msg("每月积分"),
  purchase: msg("购买积分"),
  grant: msg("发放积分"),
  expire: msg("到期作废"),
  upgrade: msg("升级补发"),
  clawback: msg("扣回积分"),
  adjust: msg("更改套餐时调整"),
  usage: msg("使用"),
};

/** 系统自己写进流水备注的标识（不是平台管理员填的原因）→ 显示名：界面上不出现 offline_paid、trial、pack_10k 这类实现词（计费走查 B11） */
const LEDGER_NOTE_LABEL: Record<string, string> = {
  trial: msg("专业版试用"),
  offline_paid: msg("对公转账到账"),
  period: msg("每月积分"),
  purchase: msg("购买积分"),
  grant: msg("发放积分"),
};
export function ledgerNoteText(note: string | null | undefined): string {
  if (!note || note === "open") return "";
  if (LEDGER_NOTE_LABEL[note]) return t(LEDGER_NOTE_LABEL[note]);
  const pack = /^pack_(\d+)k$/.exec(note);
  if (pack) return packName(Number(pack[1]) * 1000);
  // 换套餐时的调整：「pro → starter」写成套餐名
  const change = /^([a-z_]+) → ([a-z_]+)$/.exec(note);
  if (change && isPlanId(change[1]!) && isPlanId(change[2]!)) return `${t(PLAN_LABEL[change[1] as PlanId])} → ${t(PLAN_LABEL[change[2] as PlanId])}`;
  return note;
}

export const INVOICE_STATUS_LABEL: Record<string, string> = {
  open: msg("未付"),
  paid: msg("已付"),
  void: msg("已作废"),
  uncollectible: msg("无法收回"),
};

export const PAUSE_REASON_LABEL: Record<string, string> = {
  velocity: msg("短时间内用量异常"),
  dispute: msg("收到拒付"),
  overdue: msg("付款逾期"),
};

export const CURRENCY_LABEL: Record<Currency, string> = { CNY: msg("人民币"), JPY: msg("日元"), USD: msg("美元") };
export const CURRENCIES: Currency[] = ["CNY", "JPY", "USD"];
const MINOR: Record<Currency, number> = { CNY: 100, JPY: 1, USD: 100 };

export const money = (amount: number, currency: Currency) => formatMoney(amount, currency, locale());
export const num = (n: number) => new Intl.NumberFormat(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US").format(n);
export const day = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleDateString(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US") : "—");

/** 最小货币单位整数 → 输入框里的文字（¥799、¥199.50；日元没有小数） */
export function moneyInput(minor: number | null | undefined, currency: Currency): string {
  if (minor == null) return "";
  const m = MINOR[currency];
  if (m === 1) return String(minor);
  const whole = Math.floor(minor / m);
  const cents = minor % m;
  return cents ? `${whole}.${String(cents).padStart(2, "0")}` : String(whole);
}

/** 输入框里的文字 → 最小货币单位整数（不经过浮点）；空 = null；写错了 = NaN */
export function parseMoney(s: string, currency: Currency): number | null {
  const v = s.trim().replace(/,/g, "");
  if (!v) return null;
  const m = MINOR[currency];
  const re = m === 1 ? /^\d+$/ : /^(\d+)(?:\.(\d{1,2}))?$/;
  const hit = re.exec(v);
  if (!hit) return NaN;
  if (m === 1) return Number(v);
  return Number(hit[1]) * m + Number((hit[2] ?? "").padEnd(2, "0") || 0);
}

/** 正整数（积分、天数）；空或写错 = null */
export const parsePositive = (s: string): number | null => (/^\d+$/.test(s.trim()) && Number(s.trim()) > 0 ? Number(s.trim()) : null);

/** 抽屉里的一节：小标题 + 内容 */
export function Section({ title, aside, children, name }: { title: string; aside?: ReactNode; children: ReactNode; name: string }) {
  return (
    <section data-admin-section={name} className="flex flex-col gap-3 border-t border-divider pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 min-w-0 flex-1 text-ui font-semibold text-ink">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** 名称 — 值 的两列（抽屉里的概要） */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-1.5 text-ui">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="m-0 min-w-0 break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 就地展开的操作表单：上面是这次操作的字段，最后一行是必填的原因；「确认」时原因为空提示、不提交。
 * onSubmit 抛错时 toast 显示原因、表单留着；成功后由调用方收起。
 */
export function ActionForm({
  id,
  title,
  children,
  confirmLabel,
  reasonLabel = msg("原因"),
  reasonHint,
  tone = "primary",
  onCancel,
  onSubmit,
}: {
  id: string;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  reasonLabel?: string;
  reasonHint?: string;
  tone?: "primary" | "danger";
  onCancel: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const missing = !reason.trim();
  return (
    <form
      data-admin-form={id}
      className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface-2 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setTried(true);
        if (missing || busy) return;
        setBusy(true);
        try {
          await onSubmit(reason.trim());
        } catch (err) {
          toast.error((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="m-0 text-ui font-medium text-ink">{title}</p>
      {children}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-reason`}>{t(reasonLabel)}</Label>
        <Input id={`${id}-reason`} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} aria-invalid={tried && missing ? true : undefined} />
        {tried && missing ? <p className="m-0 text-caption text-err-fg">{t("请填写原因")}</p> : reasonHint ? <p className="m-0 text-caption text-ink-3">{reasonHint}</p> : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {t("取消")}
        </Button>
        <Button type="submit" variant={tone} size="sm" disabled={busy}>
          {confirmLabel}
        </Button>
      </div>
    </form>
  );
}

/** 表单里的一个输入：标签 + 输入框 + 说明 */
export function Row({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? <p className="m-0 text-caption text-err-fg">{error}</p> : hint ? <p className="m-0 text-caption text-ink-3">{hint}</p> : null}
    </div>
  );
}
