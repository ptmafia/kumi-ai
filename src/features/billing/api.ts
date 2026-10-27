// 计费的前端接口（计划 §A.8、§A.10）：类型照服务端的返回写（server/billing/payments.ts、invoices.ts、offline.ts、limits.ts）。
// 各任务只追加：B7「套餐与账单」、升级对话框、席位确认框；B8「用量」等在下面接着加。
import { api, post, put } from "@/api";
import type { BalanceView, BillingDetails, CreditForecast, Currency, Entitlements, InvoiceKind, InvoiceStatus, Interval, PlanId, SubscriptionStatus, SubscriptionView } from "../../../shared/billing/types";

// ---------------------------------------------------------------- B7 套餐与账单

/** 账单的明细行（server/billing/invoices.ts InvoiceLine） */
export type InvoiceLine =
  | { kind: "plan" | "seat"; plan: PlanId; interval: Exclude<Interval, "none">; quantity: number; unitAmount: number; amount: number }
  | { kind: "pack"; pack: string; credits: number; quantity: number; unitAmount: number; amount: number }
  | { kind: "proration"; amount: number }
  | { kind: "tax"; rate: number; amount: number }
  | { kind: "manual"; description: string; quantity: number; unitAmount: number; amount: number };

/** 付款后生效的内容（server/billing/invoices.ts InvoiceApplies） */
export type InvoiceApplies =
  | { type: "subscription"; plan: PlanId; interval: Exclude<Interval, "none">; seats: number; periodStart: number; periodEnd: number; renewal: boolean }
  | { type: "credits"; pack: string; credits: number; validDays: number }
  | { type: "none" };

export type InvoiceView = {
  id: string;
  number: string;
  kind: InvoiceKind;
  channel: string;
  status: InvoiceStatus;
  currency: Currency;
  subtotal: number;
  tax: number;
  total: number;
  lines: InvoiceLine[];
  applies: InvoiceApplies;
  reference: string | null;
  dueAt: number | null;
  paidAt: number | null;
  hostedUrl: string | null;
  /** 发票（中国增值税发票 / 日本請求書）的登记：平台管理员填（B9）；有 number 或 status = issued 时显示「已开票」 */
  taxInvoice: { status?: string; number?: string } | null;
  note: string | null;
  createdAt: number;
};

export type PlanOffer = {
  id: PlanId;
  version: string;
  /** 最小货币单位；year 是全年总价 */
  prices: Partial<Record<"month" | "year", { base: number; extraSeat: number | null }>>;
  contactSales: boolean;
  /** 企业版的「起」价（每月）；没有的币种是 null（显示「询价」） */
  priceFrom: number | null;
  entitlements: Entitlements;
};
export type PackOffer = { id: string; credits: number; price: number; validDays: number };

/** GET /api/billing（所有者） */
export type BillingOverview = {
  subscription: SubscriptionView;
  balance: BalanceView | null;
  invoices: InvoiceView[];
  plans: PlanOffer[];
  packs: PackOffer[];
  currency: Currency;
  currencies: Currency[];
  testMode: boolean;
  salesEmail: string | null;
  /** 本周期积分预测（按来源拆开；不限额或读取失败时 null） */
  forecast: CreditForecast | null;
};

/** 收款账户（没配时 null：界面写「请联系我们获取收款账户」） */
export type Payee = { name: string; bank: string; account: string; branch?: string; type?: string };
/** 付款通知书（GET /billing/invoices/:id） */
export type OfflineInvoice = { invoice: InvoiceView; payee: Payee | null; details: BillingDetails | null; workspaceName: string; jpRegistrationNo: string | null };

/** GET /api/billing/status（所有角色）：账号菜单那一行 */
export type BillingStatus = { plan: PlanId; status: SubscriptionStatus; trialEndsAt: number | null; available: number | null; /** 积分用完后哪天自动恢复（正常订阅是周期结束、试用是试用结束；逾期、不限额为 null） */ resetsAt: number | null };

export type SeatPreview = { seats: number; amountNow: number; amountNext: number; currency: Currency; interval: Interval };

export const billingApi = {
  overview: (currency?: Currency) => api<BillingOverview>(`/billing${currency ? `?currency=${currency}` : ""}`),
  status: () => api<BillingStatus>("/billing/status"),
  checkout: (b: { plan: PlanId; interval: "month" | "year"; currency?: Currency }) => post<{ url: string }>("/billing/checkout", b),
  creditsCheckout: (pack: string) => post<{ url: string }>("/billing/credits/checkout", { pack }),
  change: (b: { plan: PlanId; interval: "month" | "year" }) => post<{ when: "now" | "period_end"; at: number }>("/billing/change", b),
  /** when = now：付款逾期时取消，立即改为免费版（B2）；period_end：用到本期结束 */
  cancel: () => post<{ ok: true; when: "now" | "period_end"; at: number }>("/billing/cancel"),
  renew: () => post<{ ok: true }>("/billing/renew"),
  seatPreview: (seats: number) => api<SeatPreview>(`/billing/seats/preview?seats=${seats}`),
  setSeats: (seats: number) => post<{ seats: number }>("/billing/seats", { seats }),
  /** 下个周期起减到 seats 个编辑者席位（B2；本期不退，生效前可撤回） */
  reduceSeats: (seats: number) => post<{ seats: number; seatsNext: number | null; at: number }>("/billing/seats/reduce", { seats }),
  undoSeatReduction: () => post<{ seats: number }>("/billing/seats/reduce/undo"),
  portal: () => post<{ url: string }>("/billing/portal"),
  saveDetails: (d: BillingDetails) => put<{ ok: true }>("/billing/details", d),
  invoice: (id: string) => api<OfflineInvoice>(`/billing/invoices/${encodeURIComponent(id)}`),
};

// ---------------------------------------------------------------- B8 用量

export type UsageRange = "period" | "last_period" | "30d";
export type UsageBy = "source" | "member" | "agent" | "model";
/**
 * 用量表的一行（shared/billing/types.ts UsageRow）：credits 是毫积分；inputTokens 不含缓存命中与缓存写入（同 runs），
 * 合计 tokens 用 totalTokens()；calls 是模型请求次数；byok = 这一行全是自带 API Key 的调用（不扣积分）
 */
export type UsageRowView = { key: string; label: string; credits: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; minutes: number; calls: number; byok: boolean };
/** GET /api/usage（server/billing/usage.ts UsageResponse）：积分都是毫积分 */
export type UsageResponse = {
  range: { from: number; to: number };
  by: UsageBy;
  total: number;
  rows: UsageRowView[];
  runOutAt: number | null;
  scope: "workspace" | "self";
  balance: { used: number; total: number; unlimited: boolean; periodStart: number; periodEnd: number };
  /** 本周期积分预测（工作空间的积分池；成员、查看者不拆来源） */
  forecast: CreditForecast | null;
};

export const usageApi = {
  report: (range: UsageRange, by: UsageBy) => api<UsageResponse>(`/usage?range=${range}&by=${by}`),
  csvPath: (range: UsageRange, tz: string) => `/usage/export.csv?range=${range}&tz=${encodeURIComponent(tz)}`,
};
