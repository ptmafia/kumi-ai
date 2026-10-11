import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Drawer } from "@/components/Drawer";
import { Pick } from "@/components/Field";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { msg } from "../../../../shared/i18n/index.ts";
import { PLAN_LABEL, INTERVAL_LABEL } from "../../../../shared/billing/plans";
import { PLAN_IDS, GRANT_VALID_DAYS_DEFAULT, type Currency, type Entitlements, type PlanId } from "../../../../shared/billing/types";
import { BILLING_TERMS } from "../../../../shared/billing/terms";
import { adminApi, type AdminInvoice, type AdminWorkspaceDetail } from "./api";
import { EntitlementsEditor } from "./EntitlementsEditor";
import {
  ActionForm,
  CURRENCIES,
  CURRENCY_LABEL,
  Facts,
  INVOICE_STATUS_LABEL,
  LEDGER_REASON_LABEL,
  ledgerNoteText,
  PAUSE_REASON_LABEL,
  Row,
  STATUS_LABEL,
  Section,
  day,
  money,
  num,
  parseMoney,
  parsePositive,
} from "./parts";

type Open = null | "change" | "grant" | "clawback" | "register" | "resume" | { paid: string } | { void: string } | { tax: string };
const UNLOCKED: PlanId[] = ["internal", "free"];
const DAY_MS = 86_400_000;
const dateInput = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");
const fromDateInput = (s: string): number | null => (s ? Date.parse(`${s}T00:00:00Z`) : null);

/**
 * 「订阅」里点一行打开的右侧抽屉（设计 7.4）：订阅 / 积分 / 账单 / 风控四节。每个操作在本节里就地展开表单（原因必填），不另开对话框。
 * onChanged：改了东西之后让列表刷新（套餐、状态、标记会变）。
 */
export function WorkspaceDrawer({ workspaceId, onClose, onChanged }: { workspaceId: string | null; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<AdminWorkspaceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      setD(await adminApi.detail(workspaceId));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [workspaceId]);
  useEffect(() => {
    setD(null);
    setOpen(null);
    void load();
  }, [load]);
  const done = async (message: string) => {
    setOpen(null);
    toast.success(message);
    await load();
    onChanged();
  };

  return (
    <Drawer
      open={!!workspaceId}
      onClose={onClose}
      width={600}
      eyebrow={d ? d.owners.map((o) => o.email).join(", ") || t("没有所有者") : undefined}
      title={d?.workspace.name ?? t("工作空间")}
      description={d ? <span className="font-mono text-caption">{d.workspace.id}</span> : undefined}
    >
      {error && <p className="m-0 text-ui text-err-fg">{t("加载失败：{message}", { message: error })}</p>}
      {!d && !error && <Skeleton className="h-64" />}
      {d && (
        <div className="flex flex-col gap-6">
          <SubscriptionSection d={d} open={open} setOpen={setOpen} done={done} />
          <CreditsSection d={d} open={open} setOpen={setOpen} done={done} />
          <InvoicesSection d={d} open={open} setOpen={setOpen} done={done} />
          <RiskSection d={d} open={open} setOpen={setOpen} done={done} />
        </div>
      )}
    </Drawer>
  );
}

type SectionProps = { d: AdminWorkspaceDetail; open: Open; setOpen: (o: Open) => void; done: (message: string) => Promise<void> };

/** 付款方式（界面不说「渠道」）：银行卡尾号 / 对公转账 / 由平台管理员管理 */
function payment(d: AdminWorkspaceDetail): string {
  const s = d.subscription;
  if (s.paymentMethod && "last4" in s.paymentMethod) return `${s.paymentMethod.brand} ${s.paymentMethod.last4}`;
  if (s.channel === "offline") return t(BILLING_TERMS.bankTransfer);
  if (s.channel === "stripe") return t("银行卡");
  return t("不收费或由平台管理员管理");
}

function SubscriptionSection({ d, open, setOpen, done }: SectionProps) {
  const s = d.subscription;
  const seatsIncluded = s.entitlements.editorSeatsIncluded;
  const overrides = Object.keys(d.overrides).length;
  return (
    <Section
      name="subscription"
      title={t("订阅")}
      aside={
        open !== "change" && (
          <Button size="sm" variant="secondary" onClick={() => setOpen("change")}>
            {t("更改")}
          </Button>
        )
      }
    >
      <Facts
        rows={[
          [t(BILLING_TERMS.plan), <span key="p">{t(PLAN_LABEL[s.plan])}</span>],
          [t("状态"), s.status === "trialing" && s.trialEndsAt ? t("{status} · {date} 试用结束", { status: t(STATUS_LABEL[s.status]), date: day(s.trialEndsAt) }) : t(STATUS_LABEL[s.status])],
          [t("周期"), s.interval === "none" ? t("不按期") : t("{interval} · {from} – {to}", { interval: t(INTERVAL_LABEL[s.interval]), from: day(s.periodStart), to: s.periodEnd ? day(s.periodEnd) : t("没有到期日") })],
          [t(BILLING_TERMS.editorSeats), seatsIncluded === null ? t("{n} 位 · 不限", { n: s.editors }) : t("已用 {used} / {seats}", { used: s.editors, seats: Math.max(s.seats, seatsIncluded) })],
          [t(BILLING_TERMS.paymentMethod), payment(d)],
          ...(s.price ? ([[t("价格"), s.interval === "year" ? t("{amount} / 年", { amount: money(s.price.base, s.price.currency) }) : t("{amount} / 月", { amount: money(s.price.base, s.price.currency) })]] as [string, string][]) : []),
          [t("权益覆盖"), overrides ? t("{n} 项", { n: overrides }) : t("没有")],
        ]}
      />
      {open === "change" && <ChangeForm d={d} onCancel={() => setOpen(null)} done={done} />}
    </Section>
  );
}

function ChangeForm({ d, onCancel, done }: { d: AdminWorkspaceDetail; onCancel: () => void; done: (m: string) => Promise<void> }) {
  const s = d.subscription;
  const [plan, setPlan] = useState<PlanId>(s.plan);
  const [interval, setInterval] = useState<"none" | "month" | "year">(s.interval);
  const [seats, setSeats] = useState(String(s.seats));
  const [end, setEnd] = useState(dateInput(s.periodEnd));
  const [overrides, setOverrides] = useState<Partial<Entitlements>>(d.overrides);
  const [showOverrides, setShowOverrides] = useState(Object.keys(d.overrides).length > 0);
  // 银行卡按期自动付款：套餐、周期、席位以付款服务那边为准
  const card = s.channel === "stripe" && (s.status === "active" || s.status === "past_due" || s.status === "canceled");
  const unlocked = UNLOCKED.includes(plan);
  return (
    <ActionForm
      id="change"
      title={t("更改订阅")}
      confirmLabel={t("保存")}
      onCancel={onCancel}
      onSubmit={async (reason) => {
        const n = Number(seats);
        if (!/^\d+$/.test(seats.trim())) throw new Error(t("席位要填整数"));
        await adminApi.update(d.workspace.id, {
          plan,
          ...(unlocked ? {} : { interval, periodEnd: fromDateInput(end) }),
          seats: n,
          overrides: showOverrides ? overrides : Object.keys(d.overrides).length ? null : undefined,
          reason,
        });
        await done(t("订阅已更新，立即生效"));
      }}
    >
      {card && <p className="m-0 text-caption text-warn-fg">{t("这个工作空间用银行卡按期自动付款：套餐、付款周期和席位请让所有者在「套餐与账单」里改，这里只能改权益覆盖。")}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Row id="change-plan" label={t(BILLING_TERMS.plan)} hint={plan === "internal" ? t("内部：不收费、不限积分，保存后立即生效。") : plan === "agency_client" ? t("代理商的客户工作空间：每月 8,000 积分。") : undefined}>
          <Pick
            id="change-plan"
            label={t(BILLING_TERMS.plan)}
            disabled={card}
            value={plan}
            onChange={(v) => {
              setPlan(v as PlanId);
              if (!UNLOCKED.includes(v as PlanId) && interval === "none") setInterval("month");
            }}
            options={PLAN_IDS.map((p) => ({ value: p, label: t(PLAN_LABEL[p]) }))}
          />
        </Row>
        {!unlocked && (
          <Row id="change-interval" label={t("付款周期")}>
            <Pick
              id="change-interval"
              label={t("付款周期")}
              disabled={card}
              value={interval}
              onChange={(v) => setInterval(v as typeof interval)}
              options={[
                { value: "month", label: t(INTERVAL_LABEL.month) },
                { value: "year", label: t(INTERVAL_LABEL.year) },
                { value: "none", label: t("不按期") },
              ]}
            />
          </Row>
        )}
        <Row id="change-seats" label={t(BILLING_TERMS.editorSeats)} hint={t("含所有者；现在有 {n} 位编辑者", { n: s.editors })}>
          <Input id="change-seats" inputMode="numeric" disabled={card} value={seats} onChange={(e) => setSeats(e.target.value)} />
        </Row>
        {!unlocked && (
          <Row id="change-end" label={t("到期日")} hint={t("只用来提醒续约，到期不会自动改套餐；空 = 没有到期日")}>
            <Input id="change-end" type="date" disabled={card} value={end} onChange={(e) => setEnd(e.target.value)} />
          </Row>
        )}
      </div>
      {showOverrides ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <p className="m-0 flex-1 text-ui font-medium text-ink">{t("权益覆盖")}</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => (setOverrides({}), setShowOverrides(false))}>
              {t("清空覆盖")}
            </Button>
          </div>
          <p className="m-0 text-caption text-ink-3">{t("只对这个工作空间生效（企业合同的个别条款）。不填的项沿用套餐。")}</p>
          <EntitlementsEditor idPrefix="override" base={d.planEntitlements} value={overrides} onChange={setOverrides} />
        </div>
      ) : (
        <Button type="button" size="sm" variant="link" className="self-start" onClick={() => setShowOverrides(true)}>
          {t("设置权益覆盖（企业合同用）")}
        </Button>
      )}
    </ActionForm>
  );
}

function CreditsSection({ d, open, setOpen, done }: SectionProps) {
  const b = d.balance;
  const unlimited = d.subscription.entitlements.monthlyCredits === null;
  const [credits, setCredits] = useState("");
  const [months, setMonths] = useState(String(Math.round(GRANT_VALID_DAYS_DEFAULT / 30.4)));
  useEffect(() => setCredits(""), [open]);
  return (
    <Section
      name="credits"
      title={t(BILLING_TERMS.credits)}
      aside={
        open !== "grant" &&
        open !== "clawback" && (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setOpen("clawback")}>
              {t(BILLING_TERMS.revokeCredits)}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setOpen("grant")}>
              {t(BILLING_TERMS.grantCredits)}
            </Button>
          </div>
        )
      }
    >
      <Facts
        rows={[
          [t("可用"), unlimited ? t("不限") : num(b.available)],
          [t(BILLING_TERMS.included), unlimited ? t("不限") : t("{left} / 每月 {monthly}", { left: num(b.included), monthly: num(b.monthly) })],
          [t(BILLING_TERMS.purchased), num(b.purchased)],
          [t("本周期"), `${day(b.periodStart)} – ${day(b.periodEnd)}`],
          [t("本周期已用"), num(b.usedThisPeriod)],
          [t("本周期发放"), num(d.grantedThisPeriod)],
        ]}
      />
      {open === "grant" && (
        <ActionForm
          id="grant"
          title={t(BILLING_TERMS.grantCredits)}
          confirmLabel={t("确认发放")}
          onCancel={() => setOpen(null)}
          onSubmit={async (reason) => {
            const n = parsePositive(credits);
            const m = parsePositive(months);
            if (!n) throw new Error(t("积分数要填正整数"));
            if (!m) throw new Error(t("有效期要填正整数"));
            await adminApi.grant(d.workspace.id, { credits: n, validDays: Math.round(m * 30.4), reason });
            await done(t("已发放 {n} 积分", { n: num(n) }));
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Row id="grant-credits" label={t("积分数")}>
              <Input id="grant-credits" inputMode="numeric" autoFocus value={credits} onChange={(e) => setCredits(e.target.value)} />
            </Row>
            <Row id="grant-months" label={t("有效期（月）")} hint={t("到期没用完的作废")}>
              <Input id="grant-months" inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
            </Row>
          </div>
        </ActionForm>
      )}
      {open === "clawback" && (
        <ActionForm
          id="clawback"
          title={t(BILLING_TERMS.revokeCredits)}
          confirmLabel={t("确认扣回")}
          tone="danger"
          reasonHint={t("先从加购的积分里扣，不够再扣本周期套餐包含的（可以扣成负数）。")}
          onCancel={() => setOpen(null)}
          onSubmit={async (reason) => {
            const n = parsePositive(credits);
            if (!n) throw new Error(t("积分数要填正整数"));
            await adminApi.clawback(d.workspace.id, { credits: n, reason });
            await done(t("已扣回 {n} 积分", { n: num(n) }));
          }}
        >
          <Row id="clawback-credits" label={t("积分数")}>
            <Input id="clawback-credits" inputMode="numeric" autoFocus value={credits} onChange={(e) => setCredits(e.target.value)} />
          </Row>
        </ActionForm>
      )}
      {d.ledger.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-caption text-ink-3">{t("最近的积分变动（不含每次使用）")}</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption">
            {d.ledger.slice(0, 8).map((l, i) => (
              <li key={i} className="flex gap-2">
                <span className="w-24 shrink-0 text-ink-3">{day(l.at)}</span>
                <span className="w-28 shrink-0 text-ink-2">{t(LEDGER_REASON_LABEL[l.reason] ?? l.reason)}</span>
                <span className={l.credits < 0 ? "w-20 shrink-0 tabular-nums text-err-fg" : "w-20 shrink-0 tabular-nums text-ink"}>
                  {l.credits > 0 ? "+" : ""}
                  {num(l.credits)}
                </span>
                <span className="min-w-0 truncate text-ink-3">{ledgerNoteText(l.note)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

const KIND_LABEL: Record<AdminInvoice["kind"], string> = { subscription: msg("套餐"), credits: msg("积分"), seats: msg("编辑者席位"), manual: msg("登记的账单") };

function InvoicesSection({ d, open, setOpen, done }: SectionProps) {
  return (
    <Section
      name="invoices"
      title={t(BILLING_TERMS.invoices)}
      aside={
        open !== "register" && (
          <Button size="sm" variant="secondary" onClick={() => setOpen("register")}>
            {t("登记账单")}
          </Button>
        )
      }
    >
      {open === "register" && <RegisterForm d={d} onCancel={() => setOpen(null)} done={done} />}
      {d.invoices.length === 0 ? (
        <p className="m-0 text-ui text-ink-3">{t("还没有账单")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {d.invoices.map((inv) => (
            <li key={inv.id} data-invoice={inv.number} className="flex flex-col gap-2 rounded-md border border-border-soft px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
                <span className="font-mono text-caption text-ink-2">{inv.number}</span>
                <span className="text-ink">{t(KIND_LABEL[inv.kind])}</span>
                <span className="tabular-nums text-ink">{money(inv.total, inv.currency)}</span>
                <StatusPill tone={inv.status === "paid" ? "ok" : inv.status === "open" ? "warn" : "neutral"}>{t(INVOICE_STATUS_LABEL[inv.status] ?? inv.status)}</StatusPill>
                <span className="text-caption text-ink-3">
                  {inv.status === "paid" ? t("{date} 到账", { date: day(inv.paidAt) }) : inv.status === "open" && inv.dueAt ? t("{date} 前付款", { date: day(inv.dueAt) }) : day(inv.createdAt)}
                </span>
                {inv.taxInvoice?.number && <span className="text-caption text-ink-3">{t("发票 {number}", { number: inv.taxInvoice.number })}</span>}
                <span className="flex-1" />
                {inv.status === "open" && inv.channel === "offline" && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setOpen({ void: inv.id })}>
                      {t("作废")}
                    </Button>
                    <Button size="sm" onClick={() => setOpen({ paid: inv.id })}>
                      {t(BILLING_TERMS.markAsPaid)}
                    </Button>
                  </>
                )}
                {inv.status === "paid" && (
                  <Button size="sm" variant="ghost" onClick={() => setOpen({ tax: inv.id })}>
                    {inv.taxInvoice?.number ? t("改发票号码") : t("登记发票")}
                  </Button>
                )}
              </div>
              {open && typeof open === "object" && "paid" in open && open.paid === inv.id && <PaidForm inv={inv} onCancel={() => setOpen(null)} done={done} />}
              {open && typeof open === "object" && "void" in open && open.void === inv.id && (
                <ActionForm
                  id="void"
                  title={t("作废账单 {number}？", { number: inv.number })}
                  confirmLabel={t("作废")}
                  tone="danger"
                  reasonHint={t("付款通知书开通的套餐还在等待到账时，会回到开通前的套餐。")}
                  onCancel={() => setOpen(null)}
                  onSubmit={async (reason) => {
                    await adminApi.voidInvoice(inv.id, reason);
                    await done(t("账单已作废"));
                  }}
                />
              )}
              {open && typeof open === "object" && "tax" in open && open.tax === inv.id && <TaxForm inv={inv} onCancel={() => setOpen(null)} done={done} />}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function PaidForm({ inv, onCancel, done }: { inv: AdminInvoice; onCancel: () => void; done: (m: string) => Promise<void> }) {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  return (
    <ActionForm
      id="paid"
      title={t("确认收到 {amount}？", { amount: money(inv.total, inv.currency) })}
      confirmLabel={t(BILLING_TERMS.markAsPaid)}
      reasonLabel={msg("银行流水号")}
      reasonHint={t("付款附言里应有识别码 {reference}", { reference: inv.reference ?? inv.number })}
      onCancel={onCancel}
      onSubmit={async (ref) => {
        const at = fromDateInput(date);
        // 今天到账按现在的时间；补登以前的日期按那天
        const paidAt = at && Date.now() - at > DAY_MS ? at : undefined;
        await adminApi.markPaid(inv.id, { channelRef: ref, ...(paidAt ? { paidAt } : {}) });
        await done(t("已确认到账，所有者会收到通知"));
      }}
    >
      <Row id="paid-date" label={t("到账日期")}>
        <Input id="paid-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Row>
    </ActionForm>
  );
}

function TaxForm({ inv, onCancel, done }: { inv: AdminInvoice; onCancel: () => void; done: (m: string) => Promise<void> }) {
  const [number, setNumber] = useState(inv.taxInvoice?.number ?? "");
  return (
    <ActionForm
      id="tax"
      title={t("登记发票")}
      confirmLabel={t("保存")}
      onCancel={onCancel}
      onSubmit={async (reason) => {
        await adminApi.setTax(inv.id, { number: number.trim(), reason });
        await done(t("发票已登记"));
      }}
    >
      <Row id="tax-number" label={t("发票号码")} hint={t("增值税发票号或請求書番号；清空 = 取消登记")}>
        <Input id="tax-number" value={number} maxLength={120} onChange={(e) => setNumber(e.target.value)} />
      </Row>
    </ActionForm>
  );
}

function RegisterForm({ d, onCancel, done }: { d: AdminWorkspaceDetail; onCancel: () => void; done: (m: string) => Promise<void> }) {
  const [currency, setCurrency] = useState<Currency>(d.subscription.currency);
  const [subtotal, setSubtotal] = useState("");
  const [tax, setTax] = useState("");
  const [external, setExternal] = useState("");
  const [description, setDescription] = useState("");
  const [applies, setApplies] = useState<"none" | "subscription" | "credits">("none");
  const [plan, setPlan] = useState<PlanId>("enterprise");
  const [interval, setInterval] = useState<"month" | "year">("year");
  const [packs, setPacks] = useState<{ id: string; credits: number }[]>([]);
  const [pack, setPack] = useState("");
  useEffect(() => {
    if (applies !== "credits" || packs.length) return;
    adminApi
      .catalog()
      .then((c) => {
        const cur = c.packs.flatMap((g) => g.versions.filter((v) => v.current).map((v) => ({ id: g.key, credits: (v.resolved as { credits: number }).credits })));
        setPacks(cur);
        if (cur[0]) setPack(cur[0].id);
      })
      .catch((e) => toast.error((e as Error).message));
  }, [applies, packs.length]);
  return (
    <ActionForm
      id="register"
      title={t("登记账单")}
      confirmLabel={t("登记")}
      reasonHint={t("日本的請求書、企业合同等在外部开好的账单。登记后在这里「确认到账」，到账时按「付款后生效」开通。")}
      onCancel={onCancel}
      onSubmit={async (reason) => {
        const sub = parseMoney(subtotal, currency);
        const tx = parseMoney(tax, currency) ?? 0;
        if (sub == null || Number.isNaN(sub) || Number.isNaN(tx)) throw new Error(t("金额格式不对"));
        await adminApi.registerInvoice(d.workspace.id, {
          currency,
          subtotal: sub,
          tax: tx,
          ...(external.trim() ? { externalNumber: external.trim() } : {}),
          ...(description.trim() ? { description: description.trim() } : {}),
          applies: applies === "subscription" ? { type: "subscription", plan, interval } : applies === "credits" ? { type: "credits", pack } : { type: "none" },
          reason,
        });
        await done(t("账单已登记"));
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Row id="reg-currency" label={t("币种")}>
          <Pick id="reg-currency" label={t("币种")} value={currency} onChange={(v) => setCurrency(v as Currency)} options={CURRENCIES.map((c) => ({ value: c, label: t(CURRENCY_LABEL[c]) }))} />
        </Row>
        <Row id="reg-subtotal" label={t("金额（不含税）")}>
          <Input id="reg-subtotal" inputMode="decimal" value={subtotal} onChange={(e) => setSubtotal(e.target.value)} />
        </Row>
        <Row id="reg-tax" label={t("税额")}>
          <Input id="reg-tax" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
        </Row>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Row id="reg-external" label={t("外部编号")} hint={t("会计软件里的請求書番号等（可选）")}>
          <Input id="reg-external" value={external} maxLength={120} onChange={(e) => setExternal(e.target.value)} />
        </Row>
        <Row id="reg-desc" label={t("说明")}>
          <Input id="reg-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
        </Row>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Row id="reg-applies" label={t("付款后生效")}>
          <Pick
            id="reg-applies"
            label={t("付款后生效")}
            value={applies}
            onChange={(v) => setApplies(v as typeof applies)}
            options={[
              { value: "none", label: t("只记账，不改套餐") },
              { value: "subscription", label: t("开通套餐") },
              { value: "credits", label: t("发放积分包") },
            ]}
          />
        </Row>
        {applies === "subscription" && (
          <>
            <Row id="reg-plan" label={t(BILLING_TERMS.plan)}>
              <Pick id="reg-plan" label={t(BILLING_TERMS.plan)} value={plan} onChange={(v) => setPlan(v as PlanId)} options={(["starter", "pro", "enterprise", "agency_client"] as PlanId[]).map((p) => ({ value: p, label: t(PLAN_LABEL[p]) }))} />
            </Row>
            <Row id="reg-interval" label={t("付款周期")}>
              <Pick id="reg-interval" label={t("付款周期")} value={interval} onChange={(v) => setInterval(v as "month" | "year")} options={(["month", "year"] as const).map((i) => ({ value: i, label: t(INTERVAL_LABEL[i]) }))} />
            </Row>
          </>
        )}
        {applies === "credits" && (
          <Row id="reg-pack" label={t("积分包")}>
            <Pick id="reg-pack" label={t("积分包")} value={pack} onChange={setPack} options={packs.map((p) => ({ value: p.id, label: t("{n} 积分", { n: num(p.credits) }) }))} />
          </Row>
        )}
      </div>
    </ActionForm>
  );
}

function RiskSection({ d, open, setOpen, done }: SectionProps) {
  const p = d.balance.paused;
  const overdue = d.subscription.status === "past_due";
  return (
    <Section
      name="risk"
      title={t("风控")}
      aside={
        p &&
        open !== "resume" && (
          <Button size="sm" onClick={() => setOpen("resume")}>
            {t("恢复 Kumi 模型")}
          </Button>
        )
      }
    >
      {p ? (
        <p className="m-0 text-ui text-warn-fg">{t("Kumi 模型与执行服务已暂停（{reason}），{date} 起。", { reason: t(PAUSE_REASON_LABEL[p.reason] ?? p.reason), date: day(p.at) })}</p>
      ) : overdue ? (
        <p className="m-0 text-ui text-ink-2">{t("付款逾期：逾期 14 天起 Kumi 模型暂停，到账后自动恢复；30 天后降为免费版。")}</p>
      ) : (
        <p className="m-0 text-ui text-ink-3">{t("正常，没有被暂停。")}</p>
      )}
      {d.cards.blocked > 0 && <p className="m-0 text-ui text-warn-fg">{t("这个工作空间有 {n} 张付款卡因拒付列入黑名单：以后任何工作空间绑定这些卡都会被暂停。", { n: d.cards.blocked })}</p>}
      {open === "resume" && (
        <ActionForm
          id="resume"
          title={t("恢复 Kumi 模型？")}
          confirmLabel={t("恢复")}
          reasonHint={t("确认用量正常（或拒付已处理）后再恢复。")}
          onCancel={() => setOpen(null)}
          onSubmit={async (reason) => {
            await adminApi.resume(d.workspace.id, reason);
            await done(t("Kumi 模型已恢复"));
          }}
        />
      )}
    </Section>
  );
}
