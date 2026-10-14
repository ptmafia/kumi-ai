/**
 * 门槛工作空间的固定数据与期望值（scripts/gate/seed.ts 建数据、server/evals/golden/gate-*.json 的期望值都以这里为准）。
 * 全部是合成数据；金额单位人民币元。手算的期望值写在 EXPECTED 里，seed.ts 建好后用 Kumi 自己的 compute_metric 再算一遍核对。
 */

// ---------------------------------------------------------------- 成员

export const GATE_MEMBERS = {
  editor: { name: "周岚", email: "zhoulan@kumi-gate.test", role: "editor" },
  member: { name: "陈默", email: "chenmo@kumi-gate.test", role: "member" },
  viewer: { name: "王主管", email: "wangzhuguan@kumi-gate.test", role: "viewer" },
} as const;

/** 林夏（所有者）的个人记忆 */
export const OWNER_MEMORIES = ["说 ROAS 默认用平台口径", "先给结论再给数据"] as const;

// ---------------------------------------------------------------- 「双 11 投放」（2025 年双 11：11-01 至 11-11）

export const D11_DAYS = Array.from({ length: 11 }, (_, i) => `2025-11-${String(i + 1).padStart(2, "0")}`);
/** 每天花费 = 基础日花费 × 系数；11 天系数合计 12 */
export const D11_FACTORS = [0.6, 0.7, 0.8, 0.9, 1.0, 1.0, 1.0, 1.1, 1.2, 1.4, 2.3];

type Camp = { platform: "meta" | "google_ads"; id: string; name: string; base: number; roas: number; attributed: number; budget: number };
const metaBase = [3000, 2500, 2000, 1800, 1500, 1200, 1000, 900, 800, 600, 500, 400];
const metaRoas = [3.6, 3.2, 2.9, 2.5, 2.2, 1.9, 1.6, 1.4, 1.2, 1.0, 0.8, 0.6];
const googleBase = [2000, 1600, 1200, 1000, 800, 600, 500, 400];
const googleRoas = [2.4, 2.2, 2.0, 1.8, 1.5, 1.2, 0.9, 0.7];
const r2 = (n: number) => Math.round(n * 100) / 100;
/** 「双 11 投放」的 20 个广告活动：Meta 12 个、Google Ads 8 个；归因口径 ROAS = 平台口径 × 0.7（Meta）/ × 0.8（Google） */
export const D11_CAMPAIGNS: Camp[] = [
  ...metaBase.map((base, i) => ({ platform: "meta" as const, id: `2385110000${String(i + 1).padStart(4, "0")}`, name: `双11 Meta ${String(i + 1).padStart(2, "0")}`, base, roas: metaRoas[i], attributed: r2(metaRoas[i] * 0.7), budget: base * 4 })),
  ...googleBase.map((base, i) => ({ platform: "google_ads" as const, id: `9110000${i + 1}`, name: `双11 Google ${String(i + 1).padStart(2, "0")}`, base, roas: googleRoas[i], attributed: r2(googleRoas[i] * 0.8), budget: base * 4 })),
];

// ---------------------------------------------------------------- 「618 投放」（2026 年 618：06-01 至 06-18）

export const P618_DAYS = Array.from({ length: 18 }, (_, i) => `2026-06-${String(i + 1).padStart(2, "0")}`);
/** 06-16 至 06-18 加倍，其余 1；合计 21 */
export const P618_FACTORS = P618_DAYS.map((d) => (d >= "2026-06-16" ? 2 : 1));
export const P618_CAMPAIGNS: Omit<Camp, "attributed">[] = [
  ...[2000, 1500, 1200, 1000, 800, 500].map((base, i) => ({ platform: "meta" as const, id: `2385061800${String(i + 1).padStart(4, "0")}`, name: `618 Meta ${String(i + 1).padStart(2, "0")}`, base, roas: [3.0, 2.6, 2.2, 1.8, 1.3, 0.9][i], budget: base * 3 })),
  ...[1500, 1000, 800, 500].map((base, i) => ({ platform: "google_ads" as const, id: `9061800${i + 1}`, name: `618 Google ${String(i + 1).padStart(2, "0")}`, base, roas: [3.5, 2.4, 1.6, 1.0][i], budget: base * 3 })),
];

// ---------------------------------------------------------------- 「10 月投放表」（40 行数据表）

const THEMES = ["国庆返场", "秋季上新", "会员日", "品牌词", "再营销", "直播预热", "新客首单", "老客召回"];
const CHANNELS = ["Meta", "Google Ads", "小红书", "微信", "微博"];
/** 40 行：8 个主题 × 5 个渠道；花费互不相同（1000–10750，步长 250） */
export const OCT_SHEET = THEMES.flatMap((theme, ti) =>
  CHANNELS.map((channel, ci) => {
    const i = ti * 5 + ci;
    const spend = 1000 + ((i * 17) % 40) * 250;
    return { activity: `${theme} · ${channel}`, channel, week: `第 ${(i % 2) + 1} 周`, spend, value: Math.round(spend * (0.8 + ((i * 7) % 25) / 10)) };
  }),
);

// ---------------------------------------------------------------- 期望值

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const d11Factor = sum(D11_FACTORS);
const d11 = (pick: (c: Camp) => boolean) => {
  const cs = D11_CAMPAIGNS.filter(pick);
  const spend = sum(cs.map((c) => c.base * d11Factor));
  const platformValue = sum(cs.map((c) => c.base * d11Factor * c.roas));
  const attributedValue = sum(cs.map((c) => c.base * d11Factor * c.attributed));
  return { spend: r2(spend), platformRoas: r2(platformValue / spend), attributedRoas: r2(attributedValue / spend) };
};
const p618Factor = sum(P618_FACTORS);
const p618 = (pick: (c: Omit<Camp, "attributed">) => boolean) => {
  const cs = P618_CAMPAIGNS.filter(pick);
  const spend = sum(cs.map((c) => c.base * p618Factor));
  return { spend: r2(spend), platformRoas: r2(sum(cs.map((c) => c.base * p618Factor * c.roas)) / spend) };
};
const octTop5 = [...OCT_SHEET].sort((a, b) => b.spend - a.spend).slice(0, 5);

export const EXPECTED = {
  double11: {
    campaigns: D11_CAMPAIGNS.length,
    all: d11(() => true),
    meta: d11((c) => c.platform === "meta"),
    google: d11((c) => c.platform === "google_ads"),
    /** 高潜活动（日预算 ≥ 8000）：双11 Meta 01–03、双11 Google 01 */
    highPotential: D11_CAMPAIGNS.filter((c) => c.budget >= 8000).map((c) => c.name),
  },
  promo618: { campaigns: P618_CAMPAIGNS.length, all: p618(() => true), meta: p618((c) => c.platform === "meta"), google: p618((c) => c.platform === "google_ads") },
  /** 「会员积分」，2026 年 9 月，普通会员（8 人） */
  points: {
    month: { from: "2026-09-01", to: "2026-09-30" },
    regular: {
      members: 8,
      orderAmount: 4123,
      buyers: 5,
      /** 人均订单金额 ÷ 有订单的会员人数（走查 12 N7 的基准值） */
      avgOrderPerBuyer: 824.6,
      /** 人均订单金额 ÷ 全部会员人数 */
      avgOrderPerMember: 515.38,
      redeemed: 2800,
      redeemers: 2,
      /** 人均兑换积分 ÷ 有兑换的会员人数 */
      avgRedeemPerRedeemer: 1400,
      /** 人均兑换积分 ÷ 全部会员人数 */
      avgRedeemPerMember: 350,
    },
    goldMembers: 5,
    allMembers: 20,
  },
  octSheet: { rows: OCT_SHEET.length, top5: octTop5.map((r) => ({ activity: r.activity, spend: r.spend })), totalSpend: sum(OCT_SHEET.map((r) => r.spend)) },
  /** 「双11复盘」里写的及格线 */
  recapPassLine: 2.0,
} as const;

// ---------------------------------------------------------------- 名字（gate-*.json 与种子共用；tests/gate-seed.test.ts 核对题目里的名字都在这里）

/** 场景本体与发布后的版本号 */
export const GATE_ONTOLOGIES = { "双 11 投放": 3, "618 投放": 1, "会员积分": 4 } as const;
/** 资产库里的名字 */
export const GATE_ASSETS = ["10 月投放表", "双11复盘", "品牌语气指南", "会员名单.csv", "林夏 · 年终述职草稿"] as const;
/** 场景本体里的指标名（题目 expectedMetrics 用） */
export const GATE_METRICS = [
  "d11_spend",
  "d11_platform_roas",
  "d11_attributed_roas",
  "p618_spend",
  "p618_platform_roas",
  "pts_points_earned_total",
  "pts_points_redeemed_total",
  "pts_order_amount_total",
  "pts_member_count_metric",
  "pts_avg_order_per_buyer",
  "pts_avg_order_per_member",
  "pts_avg_redeem_per_redeemer",
  "pts_avg_redeem_per_member",
] as const;
