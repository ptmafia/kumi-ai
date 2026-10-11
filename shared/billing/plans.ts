// 套餐目录（计划 §A.2；设计第 1 节价格表、5.1、5.2 权益表）。价格只写在这一处：确认后改数字即可。
// 订阅上存价格快照（PriceSnapshot），调价 = 加一个新版本（PLANS 里多一组 `${id}@${新版本}`），老订阅按快照收费到续约。
import { msg } from "../i18n/index.ts";
import type { Currency, Entitlements, Interval, ModelTier, PlanId, PriceSnapshot, Region } from "./types.ts";

export const PLAN_VERSION = "2026-10";

export type PlanDef = {
  id: PlanId;
  version: string;
  /** 出现在升级对话框里（入门、专业、企业） */
  public: boolean;
  /** 自助购买的价格；企业版没有（联系销售） */
  prices: Partial<Record<Currency, { month?: PriceSnapshot; year?: PriceSnapshot }>>;
  entitlements: Entitlements;
  /** 专业版试用发的积分 */
  trialCredits?: number;
  /** 企业版：按钮是「联系我们」，不走自助结账 */
  contactSales?: boolean;
  /** 企业版的「起」价（每月，最小货币单位）；没有的币种显示「询价」 */
  priceFrom?: Partial<Record<Currency, number>>;
};

/** 套餐显示名（§D；「内部」只在平台管理里出现） */
export const PLAN_LABEL: Record<PlanId, string> = {
  free: msg("免费版"),
  starter: msg("入门版"),
  pro: msg("专业版"),
  enterprise: msg("企业版"),
  agency_client: msg("客户工作空间"),
  internal: msg("内部"),
};
export const INTERVAL_LABEL: Record<Exclude<Interval, "none">, string> = { month: msg("按月付"), year: msg("按年付") };

const ALL_TIERS: ModelTier[] = ["economy", "standard", "premium", "flagship"];
const MB = 1024 * 1024;

// ── 价格（最小货币单位：分 / 円 / cent）──
// 每个币种：月付价、年付全年总价、额外编辑者每月价、两个积分包（1 万 / 10 万）。年付的额外编辑者按 12 个月计。
// 美元价、日本 10 万积分包、客户工作空间美元价按设计第 12 节 Q1 的推荐值。
type PriceRow = { month: number; year: number; seat: number; packs: [number, number] };
const PACK_CREDITS = [10_000, 100_000] as const;
const snapshot = (currency: Currency, base: number, seat: number | null, packs: readonly number[]): PriceSnapshot => ({
  currency,
  base,
  extraSeat: seat,
  packs: packs.map((amount, i) => ({ credits: PACK_CREDITS[i], amount })),
});
const priced = (rows: Record<Currency, PriceRow>): PlanDef["prices"] =>
  Object.fromEntries(
    (Object.entries(rows) as [Currency, PriceRow][]).map(([c, r]) => [c, { month: snapshot(c, r.month, r.seat, r.packs), year: snapshot(c, r.year, r.seat * 12, r.packs) }]),
  );
const SEAT_AND_PACKS = {
  CNY: { seat: 19_900, packs: [45_000, 400_000] as [number, number] },
  JPY: { seat: 4_980, packs: [9_800, 88_000] as [number, number] },
  USD: { seat: 3_500, packs: [6_500, 58_000] as [number, number] },
};

const STARTER: Entitlements = {
  editorSeatsIncluded: 2,
  extraEditors: true,
  membersMax: null,
  monthlyCredits: 10_000,
  modelTiers: ALL_TIERS,
  ontologyScenarios: 3,
  ontologyMaxObjects: 500_000,
  ontologyMaxLinks: 1_000_000,
  apps: 5,
  appDataBytes: 20 * MB,
  appTableRows: 50_000,
  evals: true,
  apiKeys: false,
  draftsPerDay: 100,
  rules: 10,
  ruleAgent: true,
  ruleAgentRunsPerDay: 20,
  writeActions: true,
};
const PRO: Entitlements = {
  ...STARTER,
  editorSeatsIncluded: 5,
  monthlyCredits: 40_000,
  ontologyScenarios: null,
  ontologyMaxObjects: 2_000_000,
  ontologyMaxLinks: 4_000_000,
  apps: 20,
  appDataBytes: 100 * MB,
  appTableRows: 200_000,
  apiKeys: true,
  draftsPerDay: 300,
  rules: 50,
  ruleAgentRunsPerDay: 50,
};

const defs: Omit<PlanDef, "version">[] = [
  {
    id: "free",
    public: false,
    prices: {},
    entitlements: {
      editorSeatsIncluded: 1,
      extraEditors: false,
      membersMax: 5,
      monthlyCredits: 500,
      modelTiers: ["economy"],
      ontologyScenarios: 1,
      ontologyMaxObjects: 50_000,
      ontologyMaxLinks: 100_000,
      apps: 2,
      appDataBytes: 5 * MB,
      appTableRows: 10_000,
      evals: false,
      apiKeys: false,
      draftsPerDay: 20,
      rules: 3,
      ruleAgent: false,
      ruleAgentRunsPerDay: 0,
      writeActions: false,
    },
  },
  {
    id: "starter",
    public: true,
    prices: priced({
      CNY: { month: 79_900, year: 799_000, ...SEAT_AND_PACKS.CNY },
      JPY: { month: 24_800, year: 237_600, ...SEAT_AND_PACKS.JPY },
      USD: { month: 15_900, year: 154_800, ...SEAT_AND_PACKS.USD },
    }),
    entitlements: STARTER,
  },
  {
    id: "pro",
    public: true,
    prices: priced({
      CNY: { month: 299_900, year: 2_999_000, ...SEAT_AND_PACKS.CNY },
      JPY: { month: 79_800, year: 777_600, ...SEAT_AND_PACKS.JPY },
      USD: { month: 49_900, year: 502_800, ...SEAT_AND_PACKS.USD },
    }),
    entitlements: PRO,
    trialCredits: 2000,
  },
  {
    id: "enterprise",
    public: true,
    prices: {},
    contactSales: true,
    priceFrom: { CNY: 1_200_000, JPY: 300_000 },
    entitlements: { ...PRO, editorSeatsIncluded: 15, monthlyCredits: 200_000, apps: null, rules: null, ruleAgentRunsPerDay: 200 },
  },
  {
    // 代理商的客户工作空间（决定 13）：平台管理员手动设，不对外售卖
    id: "agency_client",
    public: false,
    prices: Object.fromEntries(
      (["CNY", "JPY", "USD"] as Currency[]).map((c) => {
        const base = { CNY: 69_900, JPY: 19_800, USD: 12_900 }[c];
        return [c, { month: snapshot(c, base, SEAT_AND_PACKS[c].seat, SEAT_AND_PACKS[c].packs) }];
      }),
    ),
    entitlements: { ...STARTER, monthlyCredits: 8_000 },
  },
  {
    // 不计费、不设限：已有工作空间、开发与测试环境、平台自己的工作空间（设计 9.8）
    id: "internal",
    public: false,
    prices: {},
    entitlements: {
      editorSeatsIncluded: null,
      extraEditors: true,
      membersMax: null,
      monthlyCredits: null,
      modelTiers: ALL_TIERS,
      ontologyScenarios: null,
      ontologyMaxObjects: null,
      ontologyMaxLinks: null,
      apps: null,
      appDataBytes: null,
      appTableRows: null,
      evals: true,
      apiKeys: true,
      draftsPerDay: null,
      rules: null,
      ruleAgent: true,
      ruleAgentRunsPerDay: null,
      writeActions: true,
    },
  },
];

export const PLANS: Record<string, PlanDef> = Object.fromEntries(defs.map((d) => [`${d.id}@${PLAN_VERSION}`, { ...d, version: PLAN_VERSION }]));

/** 某个套餐某个版本的定义；不给版本取当前版本。不认识的组合抛错（订阅行里存了已删掉的版本是数据错误） */
export function planDef(id: PlanId, version: string = PLAN_VERSION): PlanDef {
  const p = PLANS[`${id}@${version}`];
  if (!p) throw new Error(`套餐目录里没有「${id}@${version}」`);
  return p;
}

/** 升级对话框的三列：入门、专业、企业（企业版没有自助价，显示「起」价或「询价」）。cn 只卖人民币 */
export function publicPlans(region: Region, currency: Currency): PlanDef[] {
  if (region === "cn" && currency !== "CNY") return [];
  return defs.filter((d) => d.public).map((d) => planDef(d.id));
}
