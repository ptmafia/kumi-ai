import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConfirm } from "@/components/useConfirm";
import { locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BILLING_TERMS } from "../../../shared/billing/terms";
import { msg } from "../../../shared/i18n/index";
import type { BillingDetails, Currency, PlanId, SubscriptionView } from "../../../shared/billing/types";
import { billingApi, type BillingOverview, type OfflineInvoice, type PackOffer, type PlanOffer } from "./api";
import { CREDITS_REFERENCE, CREDITS_REFERENCE_FREE, planTotal, withTax, changeTiming, downgradeCopy, formatBillingDate, offerFeatures, offerPrice, packName, planName, taxNote, yearlySaving } from "./billingCopy";
import { formatMoney } from "./format";
import { OfflineInvoiceView } from "./OfflineInvoiceView";

export type UpgradeTab = "plans" | "credits";
type Step = { kind: "choose" } | { kind: "details"; order: { kind: "subscription"; plan: PlanId; interval: "month" | "year" } | { kind: "credits"; pack: string } } | { kind: "invoice"; data: OfflineInvoice };

const CURRENCY_LABEL: Record<Currency, string> = { USD: msg("美元"), JPY: msg("日元"), CNY: msg("人民币") };

/** 一列的按钮：当前套餐（不可点）/ 选择 / 联系我们 / 这个周期没有价格 */
export type OfferAction = "current" | "select" | "contact" | "unavailable";
export function offerAction(offer: PlanOffer, interval: "month" | "year", sub: SubscriptionView): OfferAction {
  if (offer.contactSales || (!offer.prices.month && !offer.prices.year)) return "contact";
  if (offer.id === sub.plan && sub.status !== "trialing" && sub.interval === interval) return "current";
  if (!offer.prices[interval]) return "unavailable";
  return "select";
}

/** 企业版「联系我们」的邮件链接（主题按界面语言） */
function mailtoSales(email: string): string {
  const subject = encodeURIComponent(t("咨询 Kumi 企业版"));
  return `mailto:${email}?subject=${subject}`;
}

/** 升级对话框的「套餐」页签：三列（入门 / 专业 / 企业），窄屏一列一列往下排 */
export function UpgradePlansPanel({
  overview,
  interval,
  suggested,
  busy,
  onSelect,
}: {
  overview: BillingOverview;
  interval: "month" | "year";
  suggested?: PlanId;
  busy: string | null;
  onSelect: (offer: PlanOffer) => void;
}) {
  const sub = overview.subscription;
  const highlight = suggested ?? "pro";
  return (
    <div data-upgrade-plans className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {overview.plans.map((p) => {
        const price = offerPrice(p, interval, overview.currency);
        const action = offerAction(p, interval, sub);
        const saving = interval === "year" ? yearlySaving(p) : null;
        return (
          <section
            key={p.id}
            data-plan={p.id}
            aria-label={planName(p.id)}
            className={cn("flex min-w-0 flex-col gap-3 rounded-lg border bg-surface p-4", p.id === highlight ? "border-ink" : "border-border-soft")}
          >
            <div className="flex flex-col gap-1">
              <h3 className="m-0 text-ui font-semibold text-ink">{planName(p.id)}</h3>
              <p className="m-0 text-title-sm font-semibold text-ink tabular-nums">{price.main}</p>
              <p className="m-0 min-h-[1lh] text-caption text-ink-3">
                {[price.sub, saving ? t("比按月付省 {n}%", { n: saving }) : null].filter(Boolean).join(" · ")}
              </p>
            </div>
            {action === "current" ? (
              <Button variant="secondary" disabled data-plan-current>
                {t(BILLING_TERMS.currentPlan)}
              </Button>
            ) : action === "contact" ? (
              overview.salesEmail ? (
                <Button variant="secondary" asChild>
                  <a href={mailtoSales(overview.salesEmail)}>{t("联系我们")}</a>
                </Button>
              ) : (
                <p className="m-0 text-caption text-ink-3">{t("联系你的 Kumi 对接人开通")}</p>
              )
            ) : action === "unavailable" ? (
              <Button variant="secondary" disabled>
                {t("这个周期暂不提供")}
              </Button>
            ) : (
              <Button variant={p.id === highlight ? "primary" : "secondary"} disabled={!!busy} data-plan-select={p.id} onClick={() => onSelect(p)}>
                {busy === p.id && <Spinner aria-hidden />}
                {t("选择")}
              </Button>
            )}
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-caption text-ink-2">
              {offerFeatures(p.entitlements).map((f) => (
                <li key={f} className="flex items-start gap-1.5">
                  <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
                  <span className="min-w-0">{f}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** 「购买积分」页签：两个积分包；免费版不能买，写清先升级 */
export function CreditPacksPanel({ overview, busy, onBuy, onShowPlans }: { overview: BillingOverview; busy: string | null; onBuy: (p: PackOffer) => void; onShowPlans: () => void }) {
  const free = overview.subscription.plan === "free";
  return (
    <div className="flex flex-col gap-3">
      {free && (
        <p className="m-0 flex flex-wrap items-center gap-x-2 rounded-md bg-warn-bg px-3 py-2 text-ui text-warn-fg">
          {t("免费版不能购买积分：请先升级套餐")}
          <Button variant="link" size="sm" onClick={onShowPlans}>
            {t("查看套餐")}
          </Button>
        </p>
      )}
      <div data-upgrade-packs className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {overview.packs.map((p) => (
          <section key={p.id} data-pack={p.id} className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4">
            <h3 className="m-0 text-ui font-semibold text-ink">{packName(p.credits)}</h3>
            <p className="m-0 text-title-sm font-semibold text-ink tabular-nums">{formatMoney(p.price, overview.currency, locale())}</p>
            <p className="m-0 text-caption text-ink-3">{t("{n} 个月有效；先用套餐包含的，再用加购的", { n: Math.round(p.validDays / 30.4) })}</p>
            <Button className="mt-1" variant="secondary" disabled={free || !!busy} data-pack-buy={p.id} onClick={() => onBuy(p)}>
              {busy === p.id && <Spinner aria-hidden />}
              {t("购买")}
            </Button>
          </section>
        ))}
      </div>
      <p className="m-0 text-caption text-ink-3">{t("积分用于 Kumi 模型（Kumi 提供的 AI 模型）和执行服务（Agent 在云端跑代码、处理文件的时间，每分钟 1 积分）；用你们公司自己的 OpenAI、Anthropic 等账号（自带 API Key）的对话不扣积分。")}</p>
      <p className="m-0 text-caption text-ink-3">{t(free ? CREDITS_REFERENCE_FREE : CREDITS_REFERENCE)}</p>
    </div>
  );
}

const EMPTY_DETAILS: BillingDetails = { name: "", taxId: "", address: "", phone: "", bank: "", account: "", email: "" };
/** 开票信息表单（升级对话框中国区第二步、「套餐与账单」里的「编辑」共用）：抬头必填；中国区税号也必填 */
export function BillingDetailsForm({
  initial,
  requireTaxId,
  id,
  onSubmit,
}: {
  initial: BillingDetails | null;
  requireTaxId: boolean;
  id: string;
  onSubmit: (d: BillingDetails) => void;
}) {
  const [d, setD] = useState<BillingDetails>({ ...EMPTY_DETAILS, ...(initial ?? {}) });
  const set = (k: keyof BillingDetails, v: string) => setD((x) => ({ ...x, [k]: v }));
  const fields: [keyof BillingDetails, string, boolean, string?][] = [
    ["name", t("抬头（公司名称）"), true],
    ["taxId", t("税号"), requireTaxId],
    ["address", t("地址"), false],
    ["phone", t("电话"), false],
    ["bank", t("开户行"), false],
    ["account", t("银行账号"), false],
    ["email", t("接收发票的邮箱"), false, "email"],
  ];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, String(v ?? "").trim()]).filter(([, v]) => v)) as BillingDetails;
    onSubmit(clean);
  };
  return (
    <form id={id} onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {fields.map(([k, label, required, type]) => (
        <label key={k} className={cn("flex min-w-0 flex-col gap-1.5", k === "name" || k === "address" ? "sm:col-span-2" : "")}>
          <span className="text-caption font-medium text-ink-2">
            {label}
            {required ? <span className="text-err-fg"> *</span> : null}
          </span>
          <Input name={k} type={type ?? "text"} value={String(d[k] ?? "")} required={required} maxLength={k === "address" ? 300 : 200} onChange={(e) => set(k, e.target.value)} />
        </label>
      ))}
    </form>
  );
}

/**
 * 升级对话框（设计 7.2「升级对话框」，全站唯一的升级入口，也是 402 时弹的那一个；计划 B7）：
 * 顶部「按月付 / 按年付」（global 还没付过款时旁边是币种）、三列套餐、第二个页签「购买积分」。
 * 选择后：global 跳 Stripe Checkout（打桩时是 Kumi 的测试付款页），已有银行卡订阅的改套餐（升级立即、降级到期生效，先确认）；
 * 中国区进第二步填开票信息 →「生成付款通知书」→ 第三步显示付款通知书（可复制、打印）。
 */
export function UpgradeDialog({
  open,
  onClose,
  initialTab = "plans",
  reason,
  suggested,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  initialTab?: UpgradeTab;
  /** 被 402 拦下时的原因（写在标题下面） */
  reason?: string;
  /** 建议的套餐（402 的 details.plan）：那一列高亮 */
  suggested?: PlanId;
  /** 套餐或余额变了（改套餐、生成付款通知书）：「套餐与账单」重新取数 */
  onChanged?: () => void;
}) {
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<UpgradeTab>(initialTab);
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmEl, ask] = useConfirm();

  const load = useCallback(async (currency?: Currency) => {
    setError(null);
    try {
      const o = await billingApi.overview(currency);
      setOverview(o);
      return o;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setStep({ kind: "choose" });
    setBusy(null);
    void load().then((o) => o && setInterval(o.subscription.interval === "year" ? "year" : "month"));
  }, [open, initialTab, load]);

  const close = () => {
    if (busy) return;
    if (step.kind === "invoice") onChanged?.();
    onClose();
  };
  const fail = (e: unknown) => toast.error((e as Error).message);
  const go = (url: string) => window.location.assign(url);

  const selectPlan = async (offer: PlanOffer) => {
    if (!overview) return;
    const sub = overview.subscription;
    if (overview.payment === "bank_transfer") return setStep({ kind: "details", order: { kind: "subscription", plan: offer.id, interval } });
    const live = sub.channel === "stripe" && ["active", "past_due", "canceled"].includes(sub.status);
    if (!live) {
      setBusy(offer.id);
      try {
        go((await billingApi.checkout({ plan: offer.id, interval, currency: overview.currency })).url);
      } catch (e) {
        fail(e);
        setBusy(null);
      }
      return;
    }
    const when = changeTiming({ plan: sub.plan, interval: sub.interval }, { plan: offer.id, interval });
    if (when === "same") return;
    const target = t("{plan}（{interval}）", { plan: planName(offer.id), interval: interval === "year" ? t("按年付") : t("按月付") });
    // 金额连额外编辑者席位一起算（B11 通读第 2 轮：只写基础价，看不出要不要为多出的席位付钱）
    const l = locale();
    const cur = overview.currency;
    const extra = Math.max(0, sub.seats - (sub.entitlements.editorSeatsIncluded ?? sub.seats));
    const next = planTotal(offer, interval, extra);
    const money = (n: number) => withTax(formatMoney(n, cur, l), cur);
    const nextText = next
      ? next.seat
        ? t("{total}（{plan} {base} + {n} 个额外编辑者席位）", { total: money(next.total), plan: planName(offer.id), base: formatMoney(next.base, cur, l), n: extra })
        : money(next.total)
      : "—";
    // 今天大概扣多少：与 Stripe 按比例的规则一致（换周期：新价全额减旧价没用完的部分；同周期：差价 × 剩余比例）
    const curTotal = sub.price ? sub.price.base + extra * (sub.price.extraSeat ?? 0) : 0;
    const frac = sub.periodEnd && sub.periodEnd > sub.periodStart ? Math.max(0, Math.min(1, (sub.periodEnd - Date.now()) / (sub.periodEnd - sub.periodStart))) : 0;
    // 按比例算出的金额取整到元 / 円 / 美元（「约 $4,914.01」带到分又加「约」让人不确定，B11 通读第 3 轮）
    const unit = cur === "JPY" ? 1 : 100;
    const today = next ? Math.max(0, Math.round((interval !== sub.interval ? next.total - curTotal * frac : (next.total - curTotal) * frac) / unit) * unit) : null;
    ask({
      title: when === "now" ? t("改为{plan}？", { plan: target }) : t("到期后改为{plan}？", { plan: target }),
      description:
        when === "now"
          ? [
              // 拆成三句：今天扣多少（怎么算）、积分怎样、之后每期多少（B11 通读第 6 轮：一整句套三层括号读不出今天扣多少）
              interval !== sub.interval
                ? t("今天约扣 {today} = {plan} {amount} − 现在套餐本期还没用的 {unused}（用当前的付款方式）。", {
                    today: today === null ? "—" : money(today),
                    plan: target,
                    amount: nextText,
                    unused: money(Math.round((curTotal * frac) / unit) * unit),
                  })
                : t("今天约扣 {today}：新旧套餐的差价按本期剩余天数算（用当前的付款方式）。", { today: today === null ? "—" : money(today) }),
              offer.id === sub.plan ? t("积分不变，照旧每月发放。") : t("积分按新套餐每月发放，本月按剩余天数补发新旧套餐的差额。"),
              t("之后{every} {amount}。", { every: interval === "year" ? t("billing::每年") : t("billing::每月"), amount: nextText }),
            ].join(l === "en" ? " " : "")
          : downgradeCopy(sub.periodEnd, offer, { editors: sub.editors, extraSeats: extra, ...(next?.seat ? { seatPrice: money(next.seat) } : {}), ...(next ? { price: nextText } : {}) }),
      confirmLabel: t("确认更改"),
      tone: "primary",
      errorPrefix: t("更改套餐失败："),
      onConfirm: async () => {
        const r = await billingApi.change({ plan: offer.id, interval });
        toast.success(r.when === "now" ? t("已改为{plan}", { plan: planName(offer.id) }) : t("已安排在 {date} 改为{plan}", { date: formatBillingDate(r.at), plan: planName(offer.id) }));
        onChanged?.();
        onClose();
      },
    });
  };

  const buyPack = async (pack: PackOffer) => {
    if (!overview) return;
    if (overview.payment === "bank_transfer") return setStep({ kind: "details", order: { kind: "credits", pack: pack.id } });
    setBusy(pack.id);
    try {
      go((await billingApi.creditsCheckout(pack.id)).url);
    } catch (e) {
      fail(e);
      setBusy(null);
    }
  };

  const generate = async (details: BillingDetails) => {
    if (step.kind !== "details") return;
    setBusy("invoice");
    try {
      const o = step.order;
      const data = await billingApi.offlineInvoice(o.kind === "subscription" ? { kind: "subscription", plan: o.plan, interval: o.interval, details } : { kind: "credits", pack: o.pack, details });
      setStep({ kind: "invoice", data });
      onChanged?.();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const sub = overview?.subscription;
  const paidPlan = sub && (sub.plan === "starter" || sub.plan === "pro") && sub.status !== "trialing";
  const title = step.kind === "details" ? t("填写开票信息") : step.kind === "invoice" ? t("付款通知书已生成") : tab === "credits" ? t(BILLING_TERMS.buyCredits) : paidPlan ? t(BILLING_TERMS.changePlan) : t(BILLING_TERMS.upgrade);
  const description =
    step.kind === "details"
      ? t("付款通知书和发票按这里的抬头开具；抬头和税号必填。")
      : step.kind === "invoice"
        ? t("功能已经开通。请按通知书完成对公转账，到账后发放本期积分。")
        : reason ||
          (tab === "credits"
            ? sub?.plan === "free"
              ? t("免费版不能购买积分：先升级套餐，之后可以随时买。")
              : t("买的积分 12 个月内有效，先用套餐包含的，再用买的。")
            : sub?.status === "trialing"
              ? overview?.payment === "bank_transfer"
                ? t("生成付款通知书后套餐立即开通、试用结束；试用剩下的积分用到原来的试用结束日，套餐的积分在确认到账后发放。")
                : t("选择后试用立即结束、从今天开始计费，试用剩下的积分作废、按新套餐发放本月积分；买的积分不受影响，12 个月内有效。")
              : t("选择适合团队的套餐，之后随时可以更改。"));

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent size="xl" data-upgrade-dialog>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {!overview ? (
          <DialogBody>
            {error ? (
              <p role="alert" className="m-0 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
                {t("套餐信息加载失败：{message}", { message: error })}
              </p>
            ) : (
              <p className="m-0 flex items-center gap-2 text-ui text-ink-3">
                <Spinner aria-hidden />
                {t("加载中…")}
              </p>
            )}
          </DialogBody>
        ) : step.kind === "details" ? (
          <>
            <DialogBody>
              <BillingDetailsForm id="billing-details-step" initial={overview.subscription.billingDetails} requireTaxId onSubmit={(d) => void generate(d)} />
            </DialogBody>
            <DialogFooter>
              <Button variant="secondary" disabled={!!busy} onClick={() => setStep({ kind: "choose" })}>
                {t("返回")}
              </Button>
              <Button type="submit" form="billing-details-step" disabled={!!busy}>
                {busy && <Spinner aria-hidden />}
                {t("生成付款通知书")}
              </Button>
            </DialogFooter>
          </>
        ) : step.kind === "invoice" ? (
          <>
            <DialogBody>
              <OfflineInvoiceView data={step.data} />
            </DialogBody>
            <DialogFooter>
              <Button onClick={close}>{t("完成")}</Button>
            </DialogFooter>
          </>
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as UpgradeTab)} className="contents">
            <div className="flex flex-col gap-3">
              <TabsList aria-label={t("升级内容")}>
                <TabsTrigger value="plans">{t(BILLING_TERMS.plan)}</TabsTrigger>
                <TabsTrigger value="credits" data-upgrade-tab-credits>
                  {t(BILLING_TERMS.buyCredits)}
                </TabsTrigger>
              </TabsList>
              {tab === "plans" && (
                <div className="flex flex-wrap items-center gap-2">
                  <Segmented
                    aria-label={t("付款周期")}
                    value={interval}
                    onChange={setInterval}
                    options={[
                      { value: "month", label: t("按月付") },
                      { value: "year", label: t("按年付") },
                    ]}
                  />
                  {overview.currencies.length > 1 && (
                    <Segmented
                      aria-label={t("币种")}
                      value={overview.currency}
                      onChange={(c) => void load(c)}
                      options={overview.currencies.map((c) => ({ value: c, label: t(CURRENCY_LABEL[c]) }))}
                    />
                  )}
                </div>
              )}
            </div>
            <DialogBody>
              <TabsContent value="plans">
                <UpgradePlansPanel overview={overview} interval={interval} suggested={suggested} busy={busy} onSelect={(p) => void selectPlan(p)} />
              </TabsContent>
              <TabsContent value="credits">
                <CreditPacksPanel overview={overview} busy={busy} onBuy={(p) => void buyPack(p)} onShowPlans={() => setTab("plans")} />
              </TabsContent>
            </DialogBody>
            <DialogFooter start={<span className="text-caption text-ink-3">{[taxNote(overview.currency), overview.testMode ? t("测试环境：付款页是模拟的，不会真实扣款") : null].filter(Boolean).join(" · ")}</span>}>
              <Button variant="secondary" onClick={close}>
                {t("关闭")}
              </Button>
            </DialogFooter>
          </Tabs>
        )}
      </DialogContent>
      {confirmEl}
    </Dialog>
  );
}
