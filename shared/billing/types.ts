// 计费的共享类型与常量（计划 docs/superpowers/plans/2026-10-11-billing.md §A.1；设计 docs/superpowers/specs/2026-10-11-billing-design.md）。
// 前后端共用，不引用 server/。单位约定（§0.2 第 6 条）：
//   - 积分在库里与计算里一律是「毫积分」整数（CREDIT_MILLI = 1000）；界面显示时向上取整到 1 积分；
//   - 成本是「微美元」整数（$1 = 1,000,000）；
//   - 货币金额是最小货币单位整数（cent / 円）。
// 禁止浮点累加积分或金额。

export type Currency = "JPY" | "USD";
export type PlanId = "free" | "starter" | "pro" | "enterprise" | "agency_client" | "internal";
export type Interval = "month" | "year" | "none";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled";
export type Channel = "none" | "stripe" | "offline";
export type ModelTier = "economy" | "standard" | "premium" | "flagship";
/**
 * 用量来源。本体 P1 的三处无人值守用量（计划 B12）：rule = 自动规则请 Agent 分析的会话（记在规则创建者名下），
 * compare = 变更前后对比（草稿与已发布各跑一遍受影响的基准题 + A/B 裁判），gap = 整理 Agent 答不上的叫法（评判模型提改进建议）；
 * intent = 意图判断（多场景时选本体的分类器，server/engine/intent-classifier.ts）
 */
export type UsageSource = "conversation" | "app" | "api" | "eval" | "builder" | "draft" | "title" | "sandbox" | "rule" | "compare" | "gap" | "memory" | "mcp" | "intent" | "form_report" | "form_translate" | "image_alt" | "lp_seo" | "design_spec" | "image_gen" | "plan_ai";
export type UsageKind = "model" | "sandbox";
export type GrantKind = "period" | "purchase" | "trial" | "grant";
export type LedgerReason = "usage" | "period_reset" | "purchase" | "grant" | "expire" | "upgrade" | "clawback" | "adjust";
export type InvoiceKind = "subscription" | "credits" | "seats" | "manual";
export type InvoiceStatus = "open" | "paid" | "void" | "uncollectible";
/** 默认套餐设置（KUMI_BILLING_DEFAULT_PLAN）：trial 按设计 8.1 判定，不满足时为 free */
export type DefaultPlanSetting = "trial" | "free" | "internal";

export const CURRENCIES: readonly Currency[] = ["JPY", "USD"];
export const PLAN_IDS: readonly PlanId[] = ["free", "starter", "pro", "enterprise", "agency_client", "internal"];
export const MODEL_TIERS: readonly ModelTier[] = ["economy", "standard", "premium", "flagship"];
export const USAGE_SOURCES: readonly UsageSource[] = ["conversation", "app", "api", "eval", "builder", "draft", "title", "sandbox", "rule", "compare", "gap", "memory", "mcp", "intent", "form_report", "form_translate", "image_alt", "lp_seo", "design_spec", "image_gen", "plan_ai"];
export const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["trialing", "active", "past_due", "canceled"];

/** 1 积分 = 1000 毫积分 */
export const CREDIT_MILLI = 1000;
/** 1 积分 = $0.005 = 5000 微美元（目录价，折算时再乘 CREDIT_MARKUP） */
export const MICROS_PER_CREDIT = 5000;
export const CREDIT_MARKUP = 1.3;
/** 平台托管沙箱：1 积分 / 分钟（容器醒着的分钟，向上取整） */
export const SANDBOX_MILLI_PER_MINUTE = 1000;
/** 最多透支本周期套餐积分的 10%，至少 200 积分 */
export const OVERDRAFT_RATIO = 0.1;
export const OVERDRAFT_MIN_MILLI = 200 * CREDIT_MILLI;
/** 加购积分有效期 12 个月；平台管理员手动发放默认同样 12 个月 */
export const PURCHASE_VALID_DAYS = 365;
export const GRANT_VALID_DAYS_DEFAULT = 365;
export const TRIAL_DAYS = 14;
export const TRIAL_CREDITS = 2000;
/** 免费邮箱的试用：每天最多用 500 积分（设计 8.1） */
export const TRIAL_FREEMAIL_DAILY_CREDITS = 500;
/** 试用到期前 3 天提醒 */
export const TRIAL_REMIND_DAYS = 3;
/** 线下账单（平台管理员登记的請求書）默认 14 天内付款 */
export const OFFLINE_INVOICE_VALID_DAYS = 14;
/** 线下续费：到期前 7 天提醒 */
export const OFFLINE_RENEW_NOTICE_DAYS = 7;
/** 逾期 14 天暂停 Kumi 模型与平台托管沙箱 */
export const PAST_DUE_PAUSE_DAYS = 14;
/** 逾期 30 天降为免费版 */
export const PAST_DUE_DOWNGRADE_DAYS = 30;
/** 本周期积分用到 80% / 100% 时通知 */
export const NOTIFY_THRESHOLDS = [0.8, 1] as const;
/** 速度熔断：最近 1 小时 > 2000 积分且 > 近 7 天小时均值 × 10 */
export const VELOCITY_MIN_CREDITS_PER_HOUR = 2000;
export const VELOCITY_FACTOR = 10;
/** 余额乐观锁冲突时最多重试几次 */
export const DEDUCT_MAX_RETRIES = 5;
/** 权益按工作空间缓存 30 秒，订阅变更时清 */
export const ENTITLEMENT_CACHE_MS = 30_000;
/** 平台托管沙箱每 5 分钟记一次分钟数 */
export const SANDBOX_METER_INTERVAL_MS = 5 * 60_000;
/**
 * 平台托管沙箱的成本（微美元 / 分钟，只用于毛利分析，不影响扣多少积分）：设计第 1 节「约 $0.0012 / 分钟」——
 * Cloudflare Containers standard-1（1/2 vCPU、4 GiB、8 GB 盘，sandbox/cloudflare-executor/wrangler.jsonc）按目录价满载估。
 * 实例规格或 Cloudflare 调价时改这一处（docs/LAUNCH-CHECKLIST.md 计费一节有核对项）。
 */
export const SANDBOX_COST_MICROS_PER_MINUTE = 1200;

/** 免费邮箱域名：这些域名不按「企业域名」占试用名额，试用降档（设计 8.1）。全部小写。上线前复核（docs/LAUNCH-CHECKLIST.md） */
export const FREE_MAIL_DOMAINS: readonly string[] = [
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "zoho.com", "yandex.com",
  "qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "sina.com", "sina.cn", "sohu.com", "aliyun.com", "139.com", "189.cn",
  "yahoo.co.jp", "docomo.ne.jp", "ezweb.ne.jp", "au.com", "softbank.ne.jp", "i.softbank.jp", "nifty.com", "ocn.ne.jp",
];

/** 套餐权益（设计 5.2）。数值型 null = 不限；internal 的配额字段 null = 用环境变量现值（行为与计费前一致） */
export type Entitlements = {
  editorSeatsIncluded: number | null;
  extraEditors: boolean;
  /** 成员 + 查看者 */
  membersMax: number | null;
  /** 每月积分（是积分，不是毫积分）；null = 不限（internal） */
  monthlyCredits: number | null;
  modelTiers: ModelTier[];
  ontologyScenarios: number | null;
  ontologyMaxObjects: number | null;
  ontologyMaxLinks: number | null;
  apps: number | null;
  appDataBytes: number | null;
  appTableRows: number | null;
  evals: boolean;
  apiKeys: boolean;
  /** 以下属于本体 P1（计划 B12）：自动规则数（只拦新建）、能不能请 Agent 分析、每天请 Agent 分析几次、每天检查几次、能不能写回广告平台（集成动作）。
   *  ruleAgentRunsPerDay / ruleChecksPerDay 为 null 时用环境变量现值（ONTOLOGY_RULE_AGENT_RUNS_PER_DAY / ONTOLOGY_RULE_CHECKS_PER_DAY） */
  rules: number | null;
  ruleAgent: boolean;
  ruleAgentRunsPerDay: number | null;
  ruleChecksPerDay: number | null;
  writeActions: boolean;
};
/** 价格快照（最小货币单位）：订阅签约时存一份，调价不影响老客户（决定 14）。积分包不在快照里 */
export type PriceSnapshot = { currency: Currency; base: number; extraSeat: number | null };
/** 积分包（不进订阅快照；买的时候按上架版本的价格）。prices 是最小货币单位；validDays 是有效期（默认 12 个月） */
export type CreditPackDef = { id: string; version: string; credits: number; prices: Partial<Record<Currency, number>>; validDays: number };
export type BillingDetails = { name: string; taxId?: string; address?: string; phone?: string; bank?: string; account?: string; email?: string; jpRegistrationNo?: string };
/** 余额视图：都是积分（已向上取整） */
export type BalanceView = {
  periodStart: number;
  periodEnd: number;
  monthly: number;
  included: number;
  purchased: number;
  /** purchased 里还没用完、没过期的试用积分（「加购」与「试用积分」分开写；B11 通读：试用送的被写成加购，会以为被收了钱） */
  trial?: number;
  available: number;
  overdraftLimit: number;
  usedThisPeriod: number;
  /** 不限额度（「内部」套餐，权益 monthlyCredits === null）：界面不写「还剩」「用完」 */
  unlimited?: boolean;
  paused: null | { at: number; reason: "velocity" | "dispute" | "overdue" };
};
export type SubscriptionView = {
  plan: PlanId;
  planVersion: string;
  status: SubscriptionStatus;
  interval: Interval;
  currency: Currency;
  seats: number;
  /** 下个周期起的编辑者席位数（B2：所有者自助减少了额外席位，下个周期生效、本期不退；null / 没有 = 没有安排）。本期仍按 seats 用 */
  seatsNext?: number | null;
  editors: number;
  periodStart: number;
  periodEnd: number | null;
  trialEndsAt: number | null;
  cancelAt: number | null;
  scheduled: { plan: PlanId; interval: Interval; at: number } | null;
  channel: Channel;
  paymentMethod: { brand: string; last4: string } | { kind: "bank_transfer" } | null;
  billingDetails: BillingDetails | null;
  pastDueSince: number | null;
  overQuota: { key: keyof Entitlements; used: number; limit: number }[];
  price: PriceSnapshot | null;
  entitlements: Entitlements;
  /** 套餐目录（这个版本）里包含的编辑者席位，不含平台管理员的权益覆盖：续费按它算额外席位（channels/stripe.ts、offline.ts），界面的「下次付款」合计同一口径 */
  planSeatsIncluded?: number | null;
};
/**
 * 「用量」表的一行（server/billing/usage.ts）。tokens 口径同 runs / usage_events：inputTokens 不含缓存命中与缓存写入，
 * 合计 tokens 用 totalTokens()（shared/billing/credits.ts）；calls = 模型请求次数；byok = 这一行全是自带 API Key 的调用（不扣积分）
 */
export type UsageRow = { key: string; label: string; credits: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; minutes: number; calls: number; byok: boolean };
export type UsageReport = { range: { from: number; to: number }; by: "source" | "member" | "agent" | "model"; total: number; rows: UsageRow[]; runOutAt: number | null };
/** 积分预计在周期结束前用完、且离用完不超过这么多天时提前提醒（B 定价透明：billingTick 的 credits_forecast） */
export const FORECAST_NOTICE_DAYS = 7;
/** 速度窗口不到这么多天时，预测写「数据还少，仅供参考」 */
export const FORECAST_MIN_RELIABLE_DAYS = 3;
/**
 * 本周期积分预测（server/billing/usage.ts creditForecast；B 定价透明）。都是毫积分：
 * used = 本周期已用（usage_events，[周期开始, 现在)）；projected = used + 近 windowDays 天的速度 × 到周期结束的剩余时间；
 * available = 现在可用（套餐包含 + 加购）；runOutAt = 按同一速度什么时候用完（够用到周期结束、没在用为 null，已用完 = 现在）；
 * bySource 按来源同样算，按 projected 从高到低（只列本周期或窗口里扣过积分的来源）
 */
export type CreditForecast = {
  windowDays: number;
  used: number;
  projected: number;
  available: number;
  runOutAt: number | null;
  periodEnd: number;
  bySource: { key: string; label: string; used: number; projected: number }[];
};
