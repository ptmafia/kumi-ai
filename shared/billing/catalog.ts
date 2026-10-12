// 价目表（2026-10-11 用户追加；计划 §0.2 第 15 条、§A.2「价目表」）：代码默认目录（plans.ts 的 PLANS / CREDIT_PACKS）
// + 平台管理员在「订阅 → 价目」建的版本（表 billing_catalog）。纯函数，前后端共用。
//   - 每个套餐 / 积分包同一时间只有一个上架（active）版本；没有上架行时用代码默认。
//   - 新购买用上架版本；老订阅按自己的 planVersion + 价格快照锁价到续约（决定 14）。下架（retired）的版本仍能按版本号读到。
//   - 套餐版本的 data 在代码默认上逐项覆盖：prices 按币种 × 周期覆盖，entitlements 按键覆盖。
import { msg } from "../i18n/index.ts";
import { PLANS, PLAN_VERSION, CREDIT_PACKS, type PlanDef } from "./plans.ts";
import { CURRENCIES, MODEL_TIERS, PLAN_IDS, type CreditPackDef, type Currency, type Entitlements, type PlanId, type PriceSnapshot } from "./types.ts";

export type CatalogKind = "plan" | "pack";
export type CatalogStatus = "draft" | "active" | "retired";
export type PlanVersionData = { prices?: PlanDef["prices"]; entitlements?: Partial<Entitlements>; trialCredits?: number; priceFrom?: PlanDef["priceFrom"] };
export type PackVersionData = { credits: number; prices: Partial<Record<Currency, number>>; validDays: number };
/** billing_catalog 的一行（data 已解析） */
export type CatalogEntry = {
  id: string;
  kind: CatalogKind;
  /** 套餐 id 或积分包 id */
  key: string;
  version: string;
  status: CatalogStatus;
  data: PlanVersionData | PackVersionData;
  note: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  activatedAt: number | null;
};
export type ResolvedCatalog = {
  /** `${id}@${version}` → 套餐定义：代码默认 + 数据库里的所有版本（含草稿与下架，按版本号读快照用） */
  plans: Record<string, PlanDef>;
  /** 每个套餐当前上架的版本 */
  currentPlan: Record<PlanId, string>;
  /** `${id}@${version}` → 积分包 */
  packs: Record<string, CreditPackDef>;
  /** 当前上架的积分包（按积分数从小到大） */
  currentPacks: CreditPackDef[];
};

const ENTITLEMENT_KEYS = Object.keys(PLANS[`internal@${PLAN_VERSION}`].entitlements) as (keyof Entitlements)[];
const BOOL_KEYS = new Set<keyof Entitlements>(["extraEditors", "evals", "apiKeys", "ruleAgent", "writeActions"]);

function mergePrices(base: PlanDef["prices"], over: PlanDef["prices"] | undefined): PlanDef["prices"] {
  if (!over) return base;
  const out: PlanDef["prices"] = { ...base };
  for (const c of Object.keys(over) as Currency[]) out[c] = { ...(base[c] ?? {}), ...over[c] };
  return out;
}

/** 套餐版本 = 代码默认（同一套餐）+ 这一版的覆盖 */
export function planFromEntry(base: PlanDef, version: string, data: PlanVersionData): PlanDef {
  return {
    ...base,
    version,
    prices: mergePrices(base.prices, data.prices),
    entitlements: { ...base.entitlements, ...(data.entitlements ?? {}) },
    ...(data.trialCredits !== undefined ? { trialCredits: data.trialCredits } : {}),
    ...(data.priceFrom !== undefined ? { priceFrom: data.priceFrom } : {}),
  };
}

/** 上架版本：多行上架（不应出现，条件更新保证只有一行）时取最近上架的那一行 */
const latestActive = (rows: CatalogEntry[]) =>
  rows.filter((r) => r.status === "active").sort((a, b) => (b.activatedAt ?? 0) - (a.activatedAt ?? 0))[0];

export function resolveCatalog(entries: CatalogEntry[]): ResolvedCatalog {
  const plans: Record<string, PlanDef> = { ...PLANS };
  const currentPlan = Object.fromEntries(PLAN_IDS.map((id) => [id, PLAN_VERSION])) as Record<PlanId, string>;
  for (const id of PLAN_IDS) {
    const rows = entries.filter((e) => e.kind === "plan" && e.key === id);
    const base = PLANS[`${id}@${PLAN_VERSION}`];
    for (const r of rows) plans[`${id}@${r.version}`] = planFromEntry(base, r.version, r.data as PlanVersionData);
    const active = latestActive(rows);
    if (active) currentPlan[id] = active.version;
  }
  const packs: Record<string, CreditPackDef> = Object.fromEntries(CREDIT_PACKS.map((p) => [`${p.id}@${p.version}`, p]));
  const packIds = new Set([...CREDIT_PACKS.map((p) => p.id), ...entries.filter((e) => e.kind === "pack").map((e) => e.key)]);
  const currentPacks: CreditPackDef[] = [];
  for (const id of packIds) {
    const rows = entries.filter((e) => e.kind === "pack" && e.key === id);
    for (const r of rows) {
      const d = r.data as PackVersionData;
      packs[`${id}@${r.version}`] = { id, version: r.version, credits: d.credits, prices: d.prices, validDays: d.validDays };
    }
    const active = latestActive(rows);
    // 有数据库版本但全部下架了 = 这个积分包下架；只有代码默认的照常卖
    if (active) currentPacks.push(packs[`${id}@${active.version}`]);
    else if (!rows.length) {
      const def = CREDIT_PACKS.find((p) => p.id === id);
      if (def) currentPacks.push(def);
    }
  }
  currentPacks.sort((a, b) => a.credits - b.credits);
  return { plans, currentPlan, packs, currentPacks };
}

/** 套餐定义：不给版本 = 当前上架版本。internal / free 不锁版本，调用方（entitlements）对它们不传版本 */
export function planFrom(c: ResolvedCatalog, id: PlanId, version?: string): PlanDef {
  const v = version ?? c.currentPlan[id];
  const p = c.plans[`${id}@${v}`];
  if (!p) throw new Error(`价目表里没有「${id}@${v}」`);
  return p;
}

/** 不锁版本的套餐：权益总是读当前上架版本（平台管理员改了立即生效） */
export const UNLOCKED_PLANS: readonly PlanId[] = ["internal", "free"];

/** 版本号：字母或数字开头，只含字母、数字、点、短横线，最多 32 个字符（如 2026-12、2026-12-b）。B9 保存前检查 */
export const validCatalogVersion = (v: string): boolean => /^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/.test(v);

/**
 * Stripe 价格对象的 lookup_key：一个版本 × 币种 × 周期一个（B5 上架时建，打桩时自动建）。版本号原样保留（validCatalogVersion 保证只有安全字符）；
 * 积分包标识以 pack_ 开头，所以 kumi_<套餐>_… 与 kumi_pack_… 不会撞。
 */
export function stripeLookupKey(
  o: { kind: "plan"; plan: PlanId; version: string; currency: Currency; interval: "month" | "year" } | { kind: "pack"; pack: string; version: string; currency: Currency },
): string {
  return o.kind === "plan" ? `kumi_${o.plan}_${o.version}_${o.currency.toLowerCase()}_${o.interval}` : `kumi_${o.pack}_${o.version}_${o.currency.toLowerCase()}`;
}

const isMoney = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0;
const isCount = (n: unknown) => n === null || (typeof n === "number" && Number.isInteger(n) && n >= 0);

export type CatalogProblem = { message: string; params?: Record<string, string> };
/**
 * 平台管理员保存的版本数据有没有问题（message 是 msg() 源文案，界面 t(message, params)；B9 的接口在保存前调用，不为空就 400 并在 details 里带上）。
 * 金额是最小货币单位的非负整数；套餐的权益只能是已知的键；积分包要有积分数、至少一个币种的价格、有效期。
 */
export function validateCatalogData(kind: CatalogKind, key: string, data: unknown): CatalogProblem[] {
  const out: CatalogProblem[] = [];
  const add = (message: string, params?: Record<string, string>) => out.push(params ? { message, params } : { message });
  const d = (data ?? {}) as Record<string, unknown>;
  if (kind === "plan") {
    if (!(PLAN_IDS as readonly string[]).includes(key)) return [{ message: msg("没有这个套餐：{key}"), params: { key } }];
    const prices = (d.prices ?? {}) as Record<string, Record<string, PriceSnapshot | undefined>>;
    for (const [c, byInterval] of Object.entries(prices)) {
      if (!(CURRENCIES as readonly string[]).includes(c)) add(msg("不支持的币种：{currency}"), { currency: c });
      for (const [iv, snap] of Object.entries(byInterval ?? {})) {
        if (iv !== "month" && iv !== "year") add(msg("付款周期只能是按月或按年：{interval}"), { interval: iv });
        else if (!snap || !isMoney(snap.base) || !(snap.extraSeat === null || isMoney(snap.extraSeat)) || snap.currency !== c)
          add(msg("{currency} {interval} 的价格要写成非负整数（最小货币单位），币种与所在位置一致"), { currency: c, interval: iv });
      }
    }
    const ent = (d.entitlements ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(ent)) {
      const key = k as keyof Entitlements;
      if (!ENTITLEMENT_KEYS.includes(key)) add(msg("没有这项权益：{key}"), { key: k });
      else if (BOOL_KEYS.has(key) ? typeof v !== "boolean" : key === "modelTiers" ? !Array.isArray(v) || v.some((t) => !(MODEL_TIERS as readonly unknown[]).includes(t)) : !isCount(v))
        add(msg("权益「{key}」的值不对"), { key: k });
    }
    if (d.trialCredits !== undefined && !isCount(d.trialCredits)) add(msg("试用积分要写成非负整数"));
  } else {
    if (!/^pack_[a-z0-9_]{1,35}$/.test(key)) add(msg("积分包标识以 pack_ 开头，只能用小写字母、数字和下划线，最多 40 个字符"));
    if (!(typeof d.credits === "number" && Number.isInteger(d.credits) && d.credits > 0)) add(msg("积分数要写成正整数"));
    if (!(typeof d.validDays === "number" && Number.isInteger(d.validDays) && d.validDays > 0)) add(msg("有效期（天）要写成正整数"));
    const prices = (d.prices ?? {}) as Record<string, unknown>;
    if (!Object.keys(prices).length) add(msg("至少给一个币种的价格"));
    for (const [c, v] of Object.entries(prices)) {
      if (!(CURRENCIES as readonly string[]).includes(c)) add(msg("不支持的币种：{currency}"), { currency: c });
      else if (!isMoney(v) || v === 0) add(msg("{currency} 的价格要写成正整数（最小货币单位）"), { currency: c });
    }
  }
  return out;
}
