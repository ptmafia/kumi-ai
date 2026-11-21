// 「套餐与账单」的文案表（计划 B7；设计 7.2、6.2、6.5）：当前套餐卡按订阅的五种状态 × 付款方式各写一句；账号菜单那一行；
// 超出配额的提示；升级对话框里每列的价格与权益行；席位确认框的金额句子。都是纯函数（组件测试直接调）。
// 术语按计划 §D（shared/billing/terms.ts）；界面不出现毫积分、目录价、渠道、internal 这些实现词。
import { locale, t } from "@/lib/i18n";
import { BILLING_TERMS } from "../../../shared/billing/terms";
import { PLAN_LABEL, planDef } from "../../../shared/billing/plans";
import type { BalanceView, CreditForecast, Currency, Entitlements, InvoiceStatus, Interval, PlanId, SubscriptionStatus, SubscriptionView } from "../../../shared/billing/types";
import { FORECAST_MIN_RELIABLE_DAYS, PAST_DUE_DOWNGRADE_DAYS, PAST_DUE_PAUSE_DAYS } from "../../../shared/billing/types";
import { displayCredits } from "../../../shared/billing/credits";
import { ENTITLEMENT_FIELDS } from "../../../shared/billing/entitlements";
import { TIER_LABEL } from "../../../shared/billing/models";
import { msg } from "../../../shared/i18n/index";
import { formatMoney } from "./format";
import type { BillingStatus, InvoiceView, PlanOffer, SeatPreview } from "./api";

const DAY = 86_400_000;

/** 日期统一写 2026-11-11（三语一样，不会误读月日顺序） */
export function formatBillingDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 试用还剩几天（向上取整，到期当天是 0） */
export const trialDaysLeft = (trialEndsAt: number, now = Date.now()) => Math.max(0, Math.ceil((trialEndsAt - now) / DAY));

export const planName = (plan: PlanId) => t(PLAN_LABEL[plan]);
export const intervalName = (i: Interval) => (i === "year" ? t("按年付") : i === "month" ? t("按月付") : "");

/** 当前套餐卡：标题（套餐名）+ 一句状态。openInvoice：逾期时那张未付的付款通知书 */
export type PlanCard = { title: string; line: string; tone: "ok" | "warn" | "err" | "neutral" };

/** 金额后面注明不含税（B11 通读：「下次付款 $499」实际扣款更高） */
export const withTax = (amount: string) => t("{amount}（不含税）", { amount });

export function planCard(sub: SubscriptionView, o: { now?: number; openInvoice?: InvoiceView | null; offers?: PlanOffer[]; currency?: Currency; salesEmail?: string | null } = {}): PlanCard {
  const now = o.now ?? Date.now();
  const name = planName(sub.plan);
  const charge = nextCharge(sub);
  const price = charge ? withTax(formatMoney(charge.total, charge.currency, locale())) : null;
  const end = sub.periodEnd ? formatBillingDate(sub.periodEnd) : null;
  const status = sub.status as SubscriptionStatus;
  if (sub.plan === "internal") return { title: t("不计费"), line: t("这个工作空间由平台管理员设为不计费，没有积分与功能上的限制"), tone: "neutral" };
  if (status === "trialing") {
    const n = sub.trialEndsAt ? trialDaysLeft(sub.trialEndsAt, now) : 0;
    return {
      title: t(BILLING_TERMS.trialDaysLeft, { n }),
      line: sub.trialEndsAt ? t("试用到 {date} 结束，之后自动改为免费版、不会扣费，数据都会保留；升级后继续使用专业版的全部功能", { date: formatBillingDate(sub.trialEndsAt) }) : t("试用结束后自动改为免费版、不会扣费，数据都会保留"),
      tone: n <= 3 ? "warn" : "neutral",
    };
  }
  if (status === "past_due") {
    // 设计复核 I4：写出哪天暂停、哪天改为免费版（与服务端 overdueStage 同一算法），补款还是取消心里有数
    if (sub.pastDueSince != null) {
      const free = formatBillingDate(sub.pastDueSince + PAST_DUE_DOWNGRADE_DAYS * DAY);
      const stage = now - sub.pastDueSince >= PAST_DUE_PAUSE_DAYS * DAY ? t("Kumi 模型已因逾期暂停，{free} 起改为免费版。", { free }) : t("{pause} 起 Kumi 模型会暂停，{free} 起改为免费版。", { pause: formatBillingDate(sub.pastDueSince + PAST_DUE_PAUSE_DAYS * DAY), free });
      return { title: name, line: (sub.channel === "stripe" ? t("续费扣款没有成功：请更新付款方式。") : t("套餐已到期但还没有收到付款：请按付款通知书尽快付款。")) + (locale() === "en" ? " " : "") + stage, tone: "err" };
    }
    if (sub.channel === "stripe") return { title: name, line: t("续费扣款没有成功：请更新付款方式。逾期 14 天后 Kumi 模型会暂停，30 天后改为免费版"), tone: "err" };
    return { title: name, line: t("套餐已到期但还没有收到付款：请按付款通知书尽快付款。逾期 14 天后 Kumi 模型会暂停，30 天后改为免费版"), tone: "err" };
  }
  if (status === "canceled") {
    const at = sub.cancelAt ?? sub.periodEnd;
    return { title: name, line: at ? t("已取消，{date} 后转为免费版；到期前可以恢复订阅", { date: formatBillingDate(at) }) : t("已取消，到期后转为免费版"), tone: "warn" };
  }
  // active
  // 免费版包含什么在下面「这个套餐包含」里按实际权益列出，这里只说钱和升级后多什么
  if (sub.plan === "free") return { title: name, line: t("免费，不需要付款方式。升级后可以增加编辑者、使用全部模型档位、购买积分。"), tone: "neutral" };
  const parts = [intervalName(sub.interval)].filter(Boolean);
  if (sub.channel === "offline") parts.push(t("对公转账"));
  if (end && price) parts.push(sub.channel === "offline" ? t("到期 {date} · {amount}", { date: end, amount: price }) : t("下次付款 {date} · {amount}", { date: end, amount: price }));
  else if (end) parts.push(t("到期 {date}", { date: end }));
  const line = parts.join(" · ");
  if (sub.scheduled) {
    // 已安排降级：不写「下次付款 · 现在的价格」（那天扣的是新套餐的钱，B11 通读）
    const s = sub.scheduled;
    const offer = o.offers?.find((x) => x.id === s.plan);
    const cur = o.currency ?? sub.price?.currency;
    // 连已买的额外编辑者席位一起算，与降级确认框同一个数（B11 通读第 3 轮）
    const extra = Math.max(0, (sub.seatsNext ?? sub.seats) - (sub.entitlements.editorSeatsIncluded ?? sub.seats));
    const tot = offer && s.interval !== "none" ? planTotal(offer, s.interval, extra) : null;
    const p = tot ? { base: tot.total } : undefined;
    const vars = { name, date: formatBillingDate(s.at), plan: planName(s.plan), interval: intervalName(s.interval) };
    return {
      title: name,
      line: !(p && cur)
        ? t("{name}用到 {date}；之后改为{plan}（{interval}）", vars)
        : s.interval === "year"
          ? t("{name}用到 {date}；之后改为{plan}（{interval}），每年扣 {amount}", { ...vars, amount: withTax(formatMoney(p.base, cur, locale())) })
          : t("{name}用到 {date}；之后改为{plan}（{interval}），每月扣 {amount}", { ...vars, amount: withTax(formatMoney(p.base, cur, locale())) }),
      tone: "neutral",
    };
  }
  if (sub.channel === "offline" && end)
    return {
      title: name,
      line: o.salesEmail
        ? t("{line}。到期前 7 天会在这里生成下一期付款通知书；要更改套餐请发邮件到 {email}", { line, email: o.salesEmail })
        : t("{line}。到期前 7 天会在这里生成下一期付款通知书；要更改套餐请联系你的 Kumi 对接人", { line }),
      tone: "ok",
    };
  return { title: name, line: line || t("合同套餐，由 Kumi 为你设置"), tone: "ok" };
}

// ---------------------------------------------------------------- 三问（B 定价透明：docs/superpowers/specs/2026-10-25-b-design.md）

const numTag = () => (locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US");
const num = (n: number) => n.toLocaleString(numTag());

type ChargeSub = Pick<SubscriptionView, "price" | "seats" | "entitlements" | "planSeatsIncluded"> & { seatsNext?: number | null };
/** 套餐目录里包含的编辑者席位（续费按它算额外席位，不看平台管理员的权益覆盖，与实际扣款一致） */
const includedSeats = (sub: Pick<SubscriptionView, "entitlements" | "planSeatsIncluded">) => (sub.planSeatsIncluded !== undefined ? sub.planSeatsIncluded : sub.entitlements.editorSeatsIncluded);

/** 按 seats 个席位算一期的合计：套餐基础价 + 额外编辑者席位 × 单价（年付的单价在快照里已按 12 个月）。没有价格快照时 null */
export function chargeFor(sub: ChargeSub, seats: number): { total: number; base: number; extra: number; seatAmount: number; currency: Currency } | null {
  if (!sub.price) return null;
  const included = includedSeats(sub);
  const extra = included === null ? 0 : Math.max(0, seats - included);
  const seatAmount = extra * (sub.price.extraSeat ?? 0);
  return { total: sub.price.base + seatAmount, base: sub.price.base, extra, seatAmount, currency: sub.price.currency };
}

/** 下次付款的合计：已安排减少席位（B2）时按下期的席位算，否则按本期 */
export const nextCharge = (sub: ChargeSub) => chargeFor(sub, sub.seatsNext ?? sub.seats);

/** 合计怎么来的：「套餐 $499 + 2 个额外编辑者席位 $70」；没有额外席位时 null */
export function chargeBreakdown(sub: ChargeSub & Pick<SubscriptionView, "scheduled" | "periodEnd"> & { status?: SubscriptionStatus; interval?: Interval }): string | null {
  // 已安排换套餐：那天扣的是新套餐的钱（卡片那一句写了），不拆现在套餐的价
  if (sub.scheduled) return null;
  const l = locale();
  // 已安排减少额外席位（B2）：本期多少、之后多少
  if (sub.seatsNext != null && (sub.status ?? "active") === "active" && sub.periodEnd) {
    const cur = chargeFor(sub, sub.seats);
    const nxt = chargeFor(sub, sub.seatsNext);
    if (cur && nxt && cur.extra > nxt.extra) {
      const vars = { now: formatMoney(cur.total, cur.currency, l), date: formatBillingDate(sub.periodEnd), k: cur.extra - nxt.extra, next: formatMoney(nxt.total, nxt.currency, l) };
      return sub.interval === "year" ? t("本期 {now}；{date} 起去掉 {k} 个额外席位，每年 {next}", vars) : t("本期 {now}；{date} 起去掉 {k} 个额外席位，每月 {next}", vars);
    }
  }
  const c = nextCharge(sub);
  if (!c || c.extra === 0 || c.seatAmount === 0) return null;
  return t("套餐 {base} + {n} 个额外编辑者席位 {seats}", { base: formatMoney(c.base, c.currency, l), n: c.extra, seats: formatMoney(c.seatAmount, c.currency, l) });
}

/**
 * 「随时可以取消」的规则（与 server/billing/payments.ts cancelSubscription 的行为一致：期末生效、不退款、到期前可恢复）。
 * 已取消、逾期（不能自助取消）、试用（到期自动转免费、不扣费）、不计费：不显示（null）
 */
export function termsLine(sub: SubscriptionView): string | null {
  // 逾期（B2）：除了补款，也可以取消
  if (sub.status === "past_due") return canCancel(sub) ? t("不想继续用了也可以取消订阅：立即改为免费版，之后不会再扣款，数据都保留。") : null;
  if (sub.plan === "internal" || sub.plan === "free" || sub.status === "canceled" || sub.status === "trialing") return null;
  if (sub.plan === "enterprise" || sub.plan === "agency_client") return t("合同套餐：续约与取消按合同，联系你的 Kumi 对接人。");
  if (sub.channel === "offline") return t("对公转账不会自动续费：到期前 7 天在这里生成下一期付款通知书；不再续约就不用付款。");
  // 不能自助取消的（平台管理员手动设的付费套餐）不写「随时可以取消」
  if (!canCancel(sub) || !sub.periodEnd) return null;
  const date = formatBillingDate(sub.periodEnd);
  return sub.interval === "year"
    ? t("随时可以取消：取消后仍可用到 {date}，不再续费；已付的年费不按月退。", { date })
    : t("随时可以取消：取消后仍可用到 {date}，不再续费；本期已付的费用不退。", { date });
}

/** 取消规则（升级对话框底部常驻，跟着按月 / 按年切换；下单之前就看得到；与 termsLine 同一规则） */
export const cancelPolicy = (interval: "month" | "year") =>
  interval === "year" ? t("随时可以取消，用到这一年结束、不再续费；已付年费不按月退 · 积分用完不会自动扣费") : t("随时可以取消，用到本期结束、不再续费；已付的不退 · 积分用完不会自动扣费");

/** 标题旁的价格（每月 / 每年合计，不含税另写）：正常付费订阅才有 */
export function heroPrice(sub: SubscriptionView): string | null {
  // 本期的价格（已安排减少席位时，之后的价格写在拆分那一行）
  const c = chargeFor(sub, sub.seats);
  if (!c || sub.status !== "active" || sub.scheduled || (sub.interval !== "month" && sub.interval !== "year")) return null;
  const amount = formatMoney(c.total, c.currency, locale());
  return sub.interval === "year" ? t("{amount} / 年", { amount }) : t("{amount} / 月", { amount });
}

/** 编辑者席位一块的说明：总数 = 套餐含 + 额外（每个多少钱），空着的也照收。没有额外席位时 null */
export function seatsLine(sub: SubscriptionView): string | null {
  const inc = sub.planSeatsIncluded !== undefined ? sub.planSeatsIncluded : sub.entitlements.editorSeatsIncluded;
  if (inc === null || !sub.price?.extraSeat) return null;
  const extra = Math.max(0, sub.seats - inc);
  if (!extra) return null;
  const monthly = sub.interval === "year" ? Math.round(sub.price.extraSeat / 12) : sub.price.extraSeat;
  const vars = { total: sub.seats, inc, n: extra, price: formatMoney(monthly, sub.price.currency, locale()) };
  // 已安排减少（B2）时不写「现在有 N 个空着」：那时编辑者已以下期席位为上限，和「最多还能再加几位」打架
  const empty = sub.seatsNext != null ? 0 : Math.max(0, sub.seats - sub.editors);
  return empty > 0 ? t("{total} 个席位 = 套餐含 {inc} 个 + 额外 {n} 个（每个 {price}/月），现在有 {empty} 个空着。", { ...vars, empty }) : t("{total} 个席位 = 套餐含 {inc} 个 + 额外 {n} 个（每个 {price}/月）。", vars);
}

/** 「包含」那一行的几项（按实际权益，含平台管理员覆盖） */
export function planIncludes(e: Entitlements): string[] {
  const tiers = e.modelTiers;
  const all = tiers.length >= 4;
  return [
    e.monthlyCredits === null ? t("积分不限") : t("每月 {n} 积分", { n: num(e.monthlyCredits) }),
    e.editorSeatsIncluded === null ? t("编辑者不限") : t("{n} 位编辑者（含所有者）", { n: e.editorSeatsIncluded }),
    e.membersMax === null ? t("成员和查看者不限") : t("成员和查看者最多 {n} 人", { n: e.membersMax }),
    e.apps === null ? t("应用不限") : t("{n} 个应用", { n: e.apps }),
    all ? t("全部模型档位") : tiers.length === 1 && tiers[0] === "economy" ? t("只含经济档模型") : t("模型档位：{list}", { list: tiers.map((x) => t(TIER_LABEL[x])).join(t("、")) }),
  ];
}

/** 完整权益表的一行值（「查看全部」） */
export function entitlementValue(key: keyof Entitlements, e: Entitlements): string {
  const f = ENTITLEMENT_FIELDS.find((x) => x.key === key)!;
  const v = e[key];
  if (f.kind === "bool") return v ? t("是") : t("否");
  if (f.kind === "tiers") return (v as string[]).map((x) => t(TIER_LABEL[x as keyof typeof TIER_LABEL])).join(t("、"));
  if (v === null) return t("不限额度");
  if (f.kind === "bytes") return `${num(Math.round((v as number) / (1024 * 1024)))} MB`;
  return num(v as number);
}

/** 「大约」的积分：一万以上取到千，一千以上取到百，一百以上取到十 */
export function roughCredits(milli: number): string {
  const c = displayCredits(milli);
  const step = c >= 10_000 ? 1000 : c >= 1000 ? 100 : c >= 100 ? 10 : 1;
  return num(Math.round(c / step) * step);
}

/** 本周期预计的一句（「套餐与账单」与「用量」页同一句）：给结论——够用写周期结束时还剩多少，会超写几天后用完、还差多少。已用完、读不到时 null */
export function forecastView(f: CreditForecast | null, now = Date.now()): { tone: "neutral" | "warn"; text: string } | null {
  if (!f || f.available <= 0) return null;
  if (f.used <= 0 && f.projected <= 0) return { tone: "neutral", text: t("最近还没有用量，暂时估不出本周期会用多少。") };
  const pool = f.used + f.available;
  const end = formatBillingDate(f.periodEnd);
  let out: { tone: "neutral" | "warn"; text: string };
  if (f.runOutAt !== null) {
    const days = Math.ceil((f.runOutAt - now) / DAY);
    const vars = { n: f.windowDays, date: formatBillingDate(f.runOutAt), d: Math.max(1, Math.ceil((f.periodEnd - f.runOutAt) / DAY)), end, short: roughCredits(Math.max(0, f.projected - pool)) };
    out = {
      tone: "warn",
      text: days <= 1
        ? t("按近 {n} 天的用法，积分约 1 天内（{date}）用完，比周期结束早 {d} 天；要用到 {end} 还差约 {short} 积分。", vars)
        : t("按近 {n} 天的用法，积分约 {days} 天后（{date}）用完，比周期结束早 {d} 天；要用到 {end} 还差约 {short} 积分。", { ...vars, days }),
    };
  } else out = { tone: "neutral", text: t("按近 {n} 天的用法，本周期预计用约 {x} 积分，到 {end} 周期结束还剩约 {left}。", { n: f.windowDays, x: roughCredits(f.projected), end, left: roughCredits(Math.max(0, pool - f.projected)) }) };
  if (f.windowDays < FORECAST_MIN_RELIABLE_DAYS) out.text += t("（数据还少，仅供参考）");
  return out;
}

/** 已经用完时：按近 N 天的用法，要用到周期结束还需要多少（买多少心里有数）。用不到、读不到时 null */
export function outNeed(f: CreditForecast | null): string | null {
  if (!f) return null;
  const need = f.projected - f.used;
  if (need <= 0) return null;
  return t("按近 {n} 天的用法，要用到 {end} 还需要约 {x} 积分。", { n: f.windowDays, end: formatBillingDate(f.periodEnd), x: roughCredits(need) });
}

/** 按来源拆开：最多 4 行，其余合成「其他 N 项」（key = rest）；预计为 0 的不列。share = 占本周期预计的百分比（整数） */
export function forecastRows(f: CreditForecast): { key: string; label: string; projected: number; share: number }[] {
  let rows: { key: string; label: string; projected: number }[] = f.bySource.filter((s) => s.projected > 0).map((s) => ({ ...s, label: s.key === "sandbox" ? t("执行服务") : s.label }));
  if (rows.length > 4) {
    const rest = rows.slice(4);
    rows = [...rows.slice(0, 4), { key: "rest", label: t("其他 {n} 项", { n: rest.length }), projected: rest.reduce((s, r) => s + r.projected, 0) }];
  }
  const total = rows.reduce((s, r) => s + r.projected, 0);
  return rows.map((r) => ({ ...r, share: total > 0 ? Math.round((r.projected * 100) / total) : 0 }));
}

/** 用量来源的名字（铃铛里的来源 key → 文案；与 server/billing/usage.ts SOURCE_LABEL 同一组键） */
const SOURCE_NAME: Record<string, string> = {
  conversation: msg("usage::会话"),
  app: msg("usage::应用"),
  api: msg("usage::API Key"),
  eval: msg("usage::评估"),
  builder: msg("usage::搭建"),
  draft: msg("usage::Agent 起草"),
  title: msg("usage::会话标题"),
  sandbox: msg("执行服务（分钟）"),
  rule: msg("usage::自动规则"),
  compare: msg("usage::变更前后对比"),
  gap: msg("usage::整理没对上的叫法"),
  memory: msg("usage::记忆整理"),
  mcp: msg("usage::外部 AI 客户端"),
  intent: msg("usage::意图判断"),
  form_report: msg("usage::表单 AI 报告"),
  form_translate: msg("usage::表单 AI 翻译"),
  image_alt: msg("usage::图片替代文字"),
  lp_seo: msg("usage::落地页 SEO 与体检"),
  design_spec: msg("usage::解析设计规范"),
  image_gen: msg("usage::AI 生图"),
  plan_ai: msg("usage::企划 AI"),
};
export const usageSourceName = (key: string) => (SOURCE_NAME[key] ? t(SOURCE_NAME[key]) : key);

/** 「积分用完后」：会暂停 / 照常可用 / 不会自动扣费 / 怎么继续（逐项与 canStart、自动化、自动规则的实际行为一致，见设计第 1 节） */
export function whenOutRows(sub: SubscriptionView, bal: Pick<BalanceView, "overdraftLimit" | "periodEnd">): { pause: string; keep: string; nofee: string; next: string } {
  const date = formatBillingDate(bal.periodEnd);
  return {
    pause: t("用 Kumi 模型回答的新问题（来自会话、应用、API 和外部 AI 客户端）、执行服务，以及用 Kumi 模型的按时间自动化和自动规则里的「请 Agent 分析」"),
    keep: t("自带 API Key 的对话、查看看板与资产、实时查数、应用自己的数据、自动规则的检查与通知"),
    nofee:
      sub.plan === "free"
        ? t("没有超额费用。积分不够时，正在写的回答可以先借用最多 {n} 积分写完，不另收费，到新周期一笔勾销", { n: num(bal.overdraftLimit) })
        : t("没有超额费用。积分不够时，正在写的回答可以先借用最多 {n} 积分写完，不另收费；借用的部分会先从本周期再买的积分里扣，到新周期一笔勾销", { n: num(bal.overdraftLimit) }),
    next:
      sub.status === "trialing"
        ? t("买积分或升级，马上可用")
        : sub.plan === "free"
          ? t("升级（立即生效），或等 {date} 新周期自动恢复", { date })
          : t("买积分（马上可用）、升级（立即生效），或等 {date} 新周期自动恢复", { date }),
  };
}

/** 主按钮：免费版 / 试用 →「升级」；入门 / 专业 →「更改套餐」；已取消 →「恢复订阅」；逾期（银行卡）→「更新付款方式」；企业 / 客户工作空间 / 不计费 → 没有 */
export type PrimaryAction = "upgrade" | "change" | "renew" | "update_payment" | "view_instructions" | null;
export function primaryAction(sub: SubscriptionView, o: { openInvoice?: InvoiceView | null } = {}): PrimaryAction {
  if (sub.plan === "internal" || sub.plan === "enterprise" || sub.plan === "agency_client") return null;
  if (sub.status === "canceled") return sub.channel === "stripe" || sub.channel === "offline" ? "renew" : "upgrade";
  if (sub.status === "past_due") return sub.channel === "stripe" ? "update_payment" : o.openInvoice ? "view_instructions" : null;
  if (sub.plan === "free" || sub.status === "trialing") return "upgrade";
  if (sub.channel === "offline") return null; // 线下付款的订阅要改请联系我们
  return "change";
}
export const PRIMARY_LABEL: Record<Exclude<PrimaryAction, null>, () => string> = {
  upgrade: () => t(BILLING_TERMS.upgrade),
  change: () => t(BILLING_TERMS.changePlan),
  renew: () => t(BILLING_TERMS.renewPlan),
  update_payment: () => t("更新付款方式"),
  view_instructions: () => t("查看付款通知书"),
};

/** 能不能「取消订阅」：付费、银行卡或对公转账；正常状态要有到期日（期末取消），付款逾期也能取消（B2：立即改为免费版） */
export const canCancel = (sub: SubscriptionView) =>
  (sub.channel === "stripe" || sub.channel === "offline") &&
  sub.plan !== "free" &&
  // 合同套餐（企业版、客户工作空间）逾期时欠款按合同处理，不给自助取消（代码复核 I4，服务端同一判断）
  ((sub.status === "past_due" && sub.plan !== "enterprise" && sub.plan !== "agency_client") || (sub.status === "active" && !!sub.periodEnd));

/** 确认框里的「会发生什么」：一行一问（标签 + 一句） */
export type Fact = { label: string; text: string };

/** 逾期已满 14 天（Kumi 模型暂停中）：与服务端 overdueStage 同一判断 */
const overduePaused = (sub: SubscriptionView, now: number) => sub.status === "past_due" && sub.pastDueSince != null && now - sub.pastDueSince >= PAST_DUE_PAUSE_DAYS * DAY;

/**
 * 取消订阅的确认框（B2：按「什么时候生效 / 钱 / 哪些会变 / 能不能撤回」四问写）。正常订阅期末生效、可以恢复；
 * 付款逾期立即改为免费版、不能撤回（可以重新升级）。免费版的权益按代码里的默认目录（取消后用的就是它）
 */
export function cancelFacts(sub: SubscriptionView, o: { now?: number; free?: Entitlements; balance?: Pick<BalanceView, "included" | "periodEnd"> | null; /** 逾期时那张没扣成功的银行卡账单（写金额） */ unpaid?: { total: number; currency: Currency } | null } = {}): { title: string; rows: Fact[]; confirm: string; keep: string; success: string } {
  const free = o.free ?? planDef("free").entitlements;
  const plan = planName(sub.plan);
  let changes = t("改为免费版：{editors} 位编辑者、每月 {credits} 积分、只能用经济档模型。现有的编辑者、应用和数据都保留、照常使用，但超出免费版的不能再新增（例如应用超过 {apps} 个时不能再建）。", {
    editors: free.editorSeatsIncluded ?? 1,
    credits: num(free.monthlyCredits ?? 0),
    apps: free.apps ?? 0,
  });
  changes += (locale() === "en" ? " " : "") + t("已经买的积分 12 个月内仍可使用。");
  const when = t("什么时候生效");
  const money = t("费用");
  // 设计复核 I3：关闭按钮不写「不取消」（和「取消订阅」并排容易看反）
  const keep = t("保留{plan}", { plan });
  const what = t("哪些会变");
  const undo = t("能不能撤回");
  if (sub.status === "past_due") {
    // 设计复核 I1：立即转免费版时，本期剩下的套餐积分照旧用到积分周期结束（不收回），之后按免费版发
    // 设计复核第 2 轮：积分单列一行（放在「哪些会变」末尾太容易漏）
    const left = o.balance && o.balance.included > 0 ? o.balance : null;
    const credits = left
      ? [{ label: t("积分"), text: t("这个周期剩下的 {left} 积分可以用到 {date}，之后每月 {credits} 积分；已经买的积分 12 个月内仍可使用。", { left: num(left.included), date: formatBillingDate(left.periodEnd), credits: num(free.monthlyCredits ?? 0) }) }]
      : [];
    if (left) changes = changes.replace(t("已经买的积分 12 个月内仍可使用。"), "").trim();
    // 设计复核 I5：已暂停时，「Kumi 模型会恢复」是最要紧的一句，单独一行放最前
    const paused = overduePaused(sub, o.now ?? Date.now()) ? [{ label: t("Kumi 模型"), text: t("现在因逾期暂停；确认后立即恢复，按免费版的额度使用。") }] : [];
    return {
      title: t("取消订阅，现在改为免费版？"),
      keep,
      rows: [
        ...paused,
        { label: when, text: t("现在。确认后立即改为免费版。") },
        {
          label: money,
          // 设计复核第 2 轮：取消后那张账单仍显示「待付款」（作不作废待拍板，设计第 8 节），先照实写
          text:
            sub.channel === "offline"
              ? t("之后不用再付款，未付的付款通知书作废；之前已付的不退。")
              : o.unpaid
                ? t("之后不会再从你的银行卡扣款，没扣成功的那笔 {amount} 也不会再自动扣（它会留在账单里，显示「待付款」）；之前已付的不退。", { amount: formatMoney(o.unpaid.total, o.unpaid.currency, locale()) })
                : t("之后不会再从你的银行卡扣款，没扣成功的那笔也不会再自动扣（它会留在账单里，显示「待付款」）；之前已付的不退。"),
        },
        ...credits,
        { label: what, text: changes },
        { label: undo, text: t("这一步立即生效，不能撤回；之后想继续用{plan}，随时可以重新升级，数据都在。", { plan }) },
      ],
      confirm: t("取消订阅并改为免费版"),
      success: t("已取消订阅，现在是免费版"),
    };
  }
  const date = sub.periodEnd ? formatBillingDate(sub.periodEnd) : "—";
  return {
    title: t("取消订阅？"),
    rows: [
      { label: when, text: t("{date} 前照常使用{plan}，之后改为免费版。", { date, plan }) },
      { label: money, text: sub.interval === "year" ? t("不再续费；已付的年费不按月退。") : t("不再续费；本期已付的不退。") },
      { label: what, text: changes },
      { label: undo, text: t("{date} 前可以在这里恢复订阅。", { date }) },
    ],
    confirm: t(BILLING_TERMS.cancelPlan),
    keep,
    success: t("已取消订阅"),
  };
}

// ---------------------------------------------------------------- 减少额外编辑者席位（B2）

/**
 * 编辑者席位一块的减少入口：none 没有可减的（没有额外席位、逾期、已取消、不是自助付款）；can 可以减（min = max(套餐包含, 编辑者人数)，max = 本期 − 1）；
 * full 额外席位都有人在用（先改角色）；pending 已安排下期减少；scheduled 已安排改套餐（之后再调）；contact 对公转账（联系我们）
 */
export type SeatReduceState =
  | { kind: "none" }
  | { kind: "can"; min: number; max: number; included: number }
  | { kind: "full" }
  | { kind: "pending"; next: number; at: number; canUndo: boolean }
  | { kind: "scheduled"; at: number; plan: PlanId }
  | { kind: "contact" };
export function seatReduce(sub: SubscriptionView): SeatReduceState {
  const inc = includedSeats(sub);
  if (inc === null || !sub.price?.extraSeat || sub.seats <= inc) return { kind: "none" };
  if (sub.channel === "offline") return { kind: "contact" };
  if (sub.channel !== "stripe" || sub.status !== "active" || !sub.periodEnd) return { kind: "none" };
  // 已安排期末改套餐时付款平台的下一段已按减少后的数量排好，不能撤回（代码复核 I1，服务端同一判断）
  if (sub.seatsNext != null) return { kind: "pending", next: sub.seatsNext, at: sub.periodEnd, canUndo: !sub.scheduled };
  if (sub.scheduled) return { kind: "scheduled", at: sub.scheduled.at, plan: sub.scheduled.plan };
  if (sub.editors >= sub.seats) return { kind: "full" };
  return { kind: "can", min: Math.max(inc, sub.editors), max: sub.seats - 1, included: inc };
}

/** 减少确认框：减到 n 个时的四问（什么时候生效 / 钱 / 会停什么 / 能不能撤回）与「最少多少」一句 */
export function seatReduceFacts(sub: SubscriptionView, n: number): { rows: Fact[]; min: string } {
  const l = locale();
  const date = sub.periodEnd ? formatBillingDate(sub.periodEnd) : "—";
  const inc = includedSeats(sub) ?? 0;
  const cur = chargeFor(sub, sub.seats);
  const nxt = chargeFor(sub, n);
  const next = nxt ? withTax(formatMoney(nxt.total, nxt.currency, l)) : "—";
  const diff = cur && nxt ? formatMoney(cur.total - nxt.total, cur.currency, l) : "—";
  const min = Math.max(inc, sub.editors);
  return {
    rows: [
      // 设计复核 C1：安排之后编辑者就以下期席位为上限（服务端 checkEditorSeat），只写哪天减到几个
      { label: t("什么时候生效"), text: t("{date}（下个计费周期）起减到 {n} 个。", { date, n }) },
      { label: t("费用"), text: sub.interval === "year" ? t("从 {date} 起每年共付 {next}，比现在少 {diff}；本期已付的不退。", { date, next, diff }) : t("从 {date} 起每月共付 {next}，比现在少 {diff}；本期已付的不退。", { date, next, diff }) },
      {
        label: t("哪些会变"),
        text:
          n > sub.editors
            ? t("现有 {editors} 位编辑者都不受影响。从现在起编辑者最多 {n} 位（还能再加 {room} 位）；要更多，先撤回减少。", { editors: sub.editors, n, room: n - sub.editors })
            : t("现有 {editors} 位编辑者都不受影响。从现在起编辑者最多 {n} 位，不能再加；要加，先撤回减少。", { editors: sub.editors, n }),
      },
      { label: t("能不能撤回"), text: t("{date} 前可以在「套餐与账单」撤回，席位保持 {now} 个、照原价续费。", { date, now: sub.seats }) },
    ],
    min:
      sub.editors > inc
        ? t("最少 {min} 个：套餐含 {inc} 个，现在有 {editors} 位编辑者（含所有者）占着席位。要减得更多，先在「成员」把不需要搭建的人改为成员或查看者。", { min, inc, editors: sub.editors })
        : t("最少 {min} 个：套餐含 {inc} 个编辑者席位，这部分不能减。", { min, inc }),
  };
}

/** 可以减时席位块那一句（设计复核 I7）：空着几个能减的额外席位、每月 / 每年多少钱、哪天生效、本期不退 */
export function seatCanLine(sub: SubscriptionView): string | null {
  const s = seatReduce(sub);
  if (s.kind !== "can" || !sub.price?.extraSeat || !sub.periodEnd) return null;
  const k = sub.seats - s.min;
  const vars = { k, amount: formatMoney(k * sub.price.extraSeat, sub.price.currency, locale()), date: formatBillingDate(sub.periodEnd) };
  return sub.interval === "year" ? t("可以减掉 {k} 个空着的额外席位，每年省 {amount}：{date} 起生效，本期不退。", vars) : t("可以减掉 {k} 个空着的额外席位，每月省 {amount}：{date} 起生效，本期不退。", vars);
}

/** 已安排减少时席位块的那一句（已取消、逾期时不写：不再按这个续费） */
export function seatPendingLine(sub: SubscriptionView): string | null {
  const s = seatReduce(sub);
  if (s.kind !== "pending") return null;
  const cur = chargeFor(sub, sub.seats);
  const nxt = chargeFor(sub, s.next);
  const vars = { date: formatBillingDate(s.at), n: s.next, room: s.next - sub.editors, diff: cur && nxt ? formatMoney(cur.total - nxt.total, cur.currency, locale()) : "—" };
  const head = sub.interval === "year" ? t("已安排 {date} 起减到 {n} 个席位，之后每年少付 {diff}；本期已付的不退。", vars) : t("已安排 {date} 起减到 {n} 个席位，之后每月少付 {diff}；本期已付的不退。", vars);
  // 设计复核 C1：安排之后编辑者以下期席位为上限——写清还能加几位
  const tail = vars.room > 0 ? t("现有编辑者照常使用，在那之前最多还能再加 {room} 位。", vars) : t("现有编辑者照常使用；在那之前要再加编辑者，先撤回减少。");
  return head + (locale() === "en" ? " " : "") + tail;
}

/** 超出配额（降级后）：「应用 7 / 5：不能再新建，现有的照常使用」 */
const QUOTA_NAME: Partial<Record<keyof Entitlements, string>> = {
  apps: msg("应用"),
  ontologyScenarios: msg("场景本体"),
  editorSeatsIncluded: msg("编辑者"),
  membersMax: msg("成员和查看者"),
};
export const overQuotaLine = (q: { key: keyof Entitlements; used: number; limit: number }) =>
  t("{name} {used} / {limit}：不能再新建，现有的照常使用", { name: t(QUOTA_NAME[q.key] ?? msg("用量")), used: q.used, limit: q.limit });

/** 账号菜单工作空间名下那一行（所有角色）；不计费的工作空间不显示（null） */
export function accountPlanLine(s: BillingStatus | null, now = Date.now()): string | null {
  if (!s || s.plan === "internal") return null;
  if (s.status === "trialing" && s.trialEndsAt) return t(BILLING_TERMS.trialDaysLeft, { n: trialDaysLeft(s.trialEndsAt, now) });
  const name = planName(s.plan);
  if (s.status === "past_due") return t("{plan} · 付款逾期", { plan: name });
  if (s.status === "canceled") return t("{plan} · 已取消", { plan: name });
  return name;
}

// ---------------------------------------------------------------- 升级对话框

/** 每列的价格：月付「¥2,999 / 月」；年付「¥2,499 / 月」+「按年付 ¥29,990」；企业版「¥12,000 起 / 月」或「询价」 */
export function offerPrice(p: PlanOffer, interval: "month" | "year", currency: Currency): { main: string; sub: string | null } {
  const l = locale();
  if (p.contactSales || (!p.prices.month && !p.prices.year)) {
    if (p.priceFrom != null) return { main: t("{amount} 起 / 月", { amount: formatMoney(p.priceFrom, currency, l) }), sub: t("按年签约") };
    return { main: t("询价"), sub: null };
  }
  const pr = p.prices[interval] ?? p.prices.month ?? p.prices.year!;
  if (interval === "year" && p.prices.year) {
    // 折合每月：四舍五入到整元 / 整円 / 整美元（¥7,990 → ¥666；只用于展示，结账按全年总价）
    const unit = currency === "JPY" ? 1 : 100;
    return { main: t("{amount} / 月", { amount: formatMoney(Math.round(p.prices.year.base / 12 / unit) * unit, currency, l) }), sub: t("按年付 {amount}", { amount: formatMoney(p.prices.year.base, currency, l) }) };
  }
  return { main: t("{amount} / 月", { amount: formatMoney(pr.base, currency, l) }), sub: null };
}

/** 年付比月付省多少（百分比，整数）：没有年付价时 null */
export function yearlySaving(p: PlanOffer): number | null {
  const m = p.prices.month?.base;
  const y = p.prices.year?.base;
  if (!m || !y) return null;
  const pct = Math.round(100 - (y * 100) / (m * 12));
  return pct > 0 ? pct : null;
}

const count = (n: number | null, unit: string, unlimited: string) => (n === null ? t(unlimited) : t(unit, { n: n.toLocaleString(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US") }));
/** 每列四五行关键权益 */
export function offerFeatures(e: Entitlements): string[] {
  const out = [
    count(e.editorSeatsIncluded, msg("{n} 位编辑者（含所有者）"), msg("编辑者不限")),
    count(e.monthlyCredits, msg("每月 {n} 积分"), msg("积分不限")),
    count(e.apps, msg("{n} 个应用（Agent 做的小工具网页）"), msg("应用不限")),
    count(e.ontologyScenarios, msg("{n} 个业务指标库（每个业务场景一套统一的指标算法）"), msg("业务指标库不限")),
  ];
  if (e.membersMax === null) out.push(t("成员和查看者不限，不占席位"));
  if (e.evals) out.push(t("评估（给 Agent 的回答打分、对比改动前后）"));
  if (e.apiKeys) out.push(t("开放接口（你们自己的系统可以直接调用 Agent）"));
  return out;
}

/** 积分大概够用多少（B11 通读：只看积分数估不出一次花多少，还以为按次收费）：与模型选择框「一次分析约 X 积分」同一组参考值（tierEstimate） */
export const CREDITS_REFERENCE = msg("参考：一次分析约 6 积分（经济档：便宜，适合日常问答）到 110 积分（旗舰档：最强，最耗积分），档位在 Agent 设置的「模型」里选；要查很多数据、跑很多步的复杂任务，一次可能几百积分；执行服务每分钟 1 积分。积分按实际用量扣，不是按次收费。");
/** 免费版只有经济档：参考只写经济档（B11 通读第 3 轮：免费版看到旗舰档会以为能用） */
export const CREDITS_REFERENCE_FREE = msg("参考：免费版用经济档模型，一次分析约 6 积分，每月 500 积分大约够 80 次；积分按实际用量扣，不是按次收费。");

/** 价格含不含税（M.3 通读要求写清楚） */
export const taxNote = (currency: Currency) =>
  currency === "JPY" ? t("价格不含消费税，付款时另加 10%") : t("价格不含税");

/** 某个套餐在这个周期的总价（基础价 + 额外编辑者席位）：额外席位数 = 订阅的席位数超出现在套餐包含的那部分，换套餐后照常收（与 Stripe 打桩 / 真实订阅保持额外席位一致） */
export function planTotal(offer: PlanOffer, interval: "month" | "year", extraSeats: number): { total: number; base: number; seat: number | null } | null {
  const p = offer.prices[interval];
  if (!p) return null;
  return { total: p.base + Math.max(0, extraSeats) * (p.extraSeat ?? 0), base: p.base, seat: extraSeats > 0 ? p.extraSeat : null };
}

/** 降级确认框：到哪天生效、之后超出的不能再新建 */
export function downgradeCopy(at: number | null, to: PlanOffer, o: { editors?: number; price?: string; extraSeats?: number; seatPrice?: string } = {}): string {
  const date = at ? formatBillingDate(at) : "—";
  const e = to.entitlements;
  const out = [t("到 {date} 生效，在那之前照常使用现在的套餐。", { date })];
  // 降级后会变的几样都写出来（B11 通读：只提应用数，编辑者、积分没说）
  const after: string[] = [];
  if (o.price) after.push(t("每月扣 {amount}", { amount: o.price }));
  if (e.monthlyCredits !== null) after.push(t("每月 {n} 积分", { n: e.monthlyCredits.toLocaleString(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : "en-US") }));
  if (e.editorSeatsIncluded !== null) after.push(t("含 {n} 位编辑者", { n: e.editorSeatsIncluded }));
  if (after.length) out.push(t("之后：{list}。", { list: after.join(t("、")) }));
  if (o.editors !== undefined && e.editorSeatsIncluded !== null && o.editors > e.editorSeatsIncluded) {
    // 席位怎么算写成一句（B11 通读第 4 轮：看不出为什么只收 1 个额外席位、其余几位怎样）
    const extra = o.extraSeats ?? 0;
    const over = Math.max(0, o.editors - e.editorSeatsIncluded - extra);
    if (extra > 0 && o.seatPrice)
      out.push(
        t("{plan}含 {inc} 位编辑者，加上你之前买的 {extra} 个额外席位（每个 {price}/月，之后可以在「套餐与账单」减少）共 {seats} 席。超出的 {over} 位编辑者不会被移除、也不另收费，但人数降到 {seats} 位以内之前不能再新增编辑者。", {
          plan: planName(to.id),
          inc: e.editorSeatsIncluded,
          extra,
          price: o.seatPrice,
          seats: e.editorSeatsIncluded + extra,
          over,
        }),
      );
    else out.push(t("现在的 {n} 位编辑者都保留，不会因为超出席位多收钱，但不能再把成员改成编辑者。", { n: o.editors }));
  }
  const limits: string[] = [];
  if (e.apps !== null) limits.push(t("应用超过 {n} 个", { n: e.apps }));
  if (e.ontologyScenarios !== null) limits.push(t("业务指标库超过 {n} 个", { n: e.ontologyScenarios }));
  if (limits.length) out.push(t("{list}时不能再新建，现有的照常使用。", { list: limits.join(t("、")) }));
  return out.join(locale() === "en" ? " " : "");
}

/** 改套餐什么时候生效（与服务端 changeTiming 一致）：升级立即、降级期末；同一套餐月付 → 年付立即、年付 → 月付期末 */
const RANK: Record<PlanId, number> = { free: 0, starter: 1, agency_client: 1, pro: 2, enterprise: 3, internal: 4 };
export function changeTiming(from: { plan: PlanId; interval: Interval }, to: { plan: PlanId; interval: Interval }): "now" | "period_end" | "same" {
  if (RANK[to.plan] > RANK[from.plan]) return "now";
  if (RANK[to.plan] < RANK[from.plan]) return "period_end";
  if (from.plan !== to.plan) return "now";
  if (from.interval === to.interval) return "same";
  return to.interval === "year" ? "now" : "period_end";
}

/** 积分包：「1 万积分」「10 万积分」（日文「1万クレジット」、英文「10,000 credits」） */
export function packName(credits: number): string {
  if (locale() !== "en" && credits % 10_000 === 0) return t("{n} 万积分", { n: credits / 10_000 });
  return t("{n} 积分", { n: credits.toLocaleString(locale() === "ja" ? "ja-JP" : locale() === "zh" ? "zh-CN" : "en-US") });
}

// ---------------------------------------------------------------- 席位确认框

/** 「本期按剩余天数收 ¥X；之后每月共付 ¥Y（套餐加全部席位）」：amountNext 是下一期整张账单（Stripe 预览） */
/**
 * 把成员升为编辑者 / 所有者之前：是不是已经没有空的编辑者席位、而且能自助加席位（银行卡自动付款、订阅正常）——是就直接弹席位确认框
 * （一步里说清改角色与加席位），不再先弹「改角色」确认框、再被 402 拦下弹第二个框（计费走查 B11，§M.2 第 6 段 2 步）。
 * 与服务端 limits.ts 的 seat_required / previewable 同一判断；不能自助加席位时返回 null，照旧走改角色确认框（服务端 402 → 升级处理）。
 */
export function seatNeed(sub: Pick<SubscriptionView, "entitlements" | "seats" | "editors" | "channel" | "status">): { seats: number; current: number } | null {
  const included = sub.entitlements.editorSeatsIncluded;
  if (included === null || !sub.entitlements.extraEditors) return null;
  if (sub.channel !== "stripe" || sub.status !== "active") return null;
  const limit = Math.max(included, sub.seats);
  return sub.editors >= limit ? { seats: limit + 1, current: limit } : null;
}

export function seatCopy(p: SeatPreview, current: number): { title: string; description: string } {
  const l = locale();
  const added = Math.max(1, p.seats - current);
  const now = withTax(formatMoney(p.amountNow, p.currency, l));
  const next = withTax(formatMoney(p.amountNext, p.currency, l));
  return {
    title: t("增加 {n} 个编辑者席位？", { n: added }),
    description:
      p.interval === "year"
        ? t("编辑者席位从 {from} 个增加到 {to} 个，立即生效：本期按剩余天数收 {now}；之后每年共付 {next}（套餐加全部席位，用当前的付款方式扣款）。", { from: current, to: p.seats, now, next })
        : t("编辑者席位从 {from} 个增加到 {to} 个，立即生效：本期按剩余天数收 {now}；之后每月共付 {next}（套餐加全部席位，用当前的付款方式扣款）。", { from: current, to: p.seats, now, next }),
  };
}

// ---------------------------------------------------------------- 账单列表

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = { open: msg("待付款"), paid: msg("已付款"), void: msg("已作废"), uncollectible: msg("无法收款") };
export const invoiceStatusText = (s: InvoiceStatus) => t(INVOICE_STATUS_LABEL[s]);
export const taxInvoiceText = (inv: InvoiceView) => {
  const ti = inv.taxInvoice;
  if (ti && (ti.status === "issued" || ti.number)) return ti.number ? t("已开票 · {number}", { number: ti.number }) : t("已开票");
  return "—";
};
/** 账单是什么：「专业版 · 按月付」「1 万积分」「编辑者席位」 */
export function invoiceTitle(inv: InvoiceView): string {
  const a = inv.applies;
  if (a.type === "subscription") return `${planName(a.plan)} · ${intervalName(a.interval)}`;
  if (a.type === "credits") return packName(a.credits);
  if (inv.kind === "seats") return t(BILLING_TERMS.editorSeats);
  const plan = inv.lines.find((l) => l.kind === "plan");
  if (plan && plan.kind === "plan") return `${planName(plan.plan)} · ${intervalName(plan.interval)}`;
  const pack = inv.lines.find((l) => l.kind === "pack");
  if (pack && pack.kind === "pack") return packName(pack.credits);
  if (inv.lines.some((l) => l.kind === "seat")) return t(BILLING_TERMS.editorSeats);
  // 只有按比例的差价行（加席位、月中升级）：写清是什么，不写成「账单」（B11 通读）
  if (inv.lines.length && inv.lines.every((l) => l.kind === "proration" || l.kind === "tax")) return t("按剩余天数补的差价（加席位或改套餐）");
  const manual = inv.lines.find((l) => l.kind === "manual");
  return manual && manual.kind === "manual" && manual.description ? manual.description : t(BILLING_TERMS.invoices);
}

// ---------------------------------------------------------------- 付款后回到页面

/** ?checkout=success|cancel（Stripe Checkout / 假结账页跳回来的地址） */
export function checkoutResultFrom(hash: string): "success" | "cancel" | null {
  const q = hash.split("?")[1] ?? "";
  const v = new URLSearchParams(q).get("checkout");
  return v === "success" || v === "cancel" ? v : null;
}

/** 付款成功后（webhook 落库了）顶部那一句：最近一张已付账单是套餐 →「已升级到专业版」；积分包 →「已购买 1 万积分」 */
export function checkoutDoneText(inv: InvoiceView | undefined): string {
  if (inv?.applies.type === "subscription") return t("已升级到{plan}", { plan: planName(inv.applies.plan) });
  if (inv?.applies.type === "credits") return t("已购买 {pack}", { pack: packName(inv.applies.credits) });
  const pack = inv?.lines.find((l) => l.kind === "pack");
  if (pack && pack.kind === "pack") return t("已购买 {pack}", { pack: packName(pack.credits) });
  const plan = inv?.lines.find((l) => l.kind === "plan");
  if (plan && plan.kind === "plan") return t("已升级到{plan}", { plan: planName(plan.plan) });
  return t("付款成功");
}

// ---------------------------------------------------------------- 铃铛：成员请所有者处理（upgrade_requested）

const WANTED: Partial<Record<string, string>> = {
  apps: msg("新建应用"),
  ontologyScenarios: msg("upgrade-want::新建场景本体"),
  evals: msg("发起评估"),
  apiKeys: msg("创建 API Key"),
  model_tier: msg("用更高档位的 Kumi 模型"),
  membersMax: msg("邀请更多成员"),
  editorSeatsIncluded: msg("增加编辑者"),
  ontologyMaxObjects: msg("新增本体对象"),
  ontologyMaxLinks: msg("新增本体关系"),
  appTableRows: msg("往数据表里加更多行"),
  appDataBytes: msg("存更多应用数据"),
};
/** 非所有者被套餐或积分拦下时所有者收到的那一句（服务端 server/billing/upgrade-requests.ts，同一原因 24 小时一次） */
export function upgradeRequestText(reason: string | undefined, feature: string | undefined, actor: string): string {
  const who = actor || t("有成员");
  if (reason === "credits_exhausted") return t("{actor} 想继续使用 Kumi 模型，但本月积分已用完：购买积分或升级套餐后可以继续", { actor: who });
  if (reason === "payment_overdue") return t("{actor} 用不了 Kumi 模型：账单逾期，付款后恢复", { actor: who });
  if (reason === "models_paused") return t("{actor} 用不了 Kumi 模型：已被暂停，请联系我们恢复", { actor: who });
  if (reason === "seat_required") return t("{actor} 需要增加编辑者席位", { actor: who });
  const want = feature ? WANTED[feature] : undefined;
  return want ? t("{actor} 想{action}，需要升级套餐", { actor: who, action: t(want) }) : t("{actor} 想用的功能超出了当前套餐，需要升级套餐", { actor: who });
}
