// 价目表的服务端（2026-10-11 用户追加；计划 §A.2「价目表」）：读 billing_catalog + 代码默认（shared/billing/catalog.ts 的 resolveCatalog）。
// 读侧（B4）：整张表读出来（行数是「套餐数 × 版本数」量级）交给 resolveCatalog，进程内缓存 30 秒；写价目后 invalidateCatalog() 立即清。
// 多实例时别的实例最多 30 秒后读到新价目。写侧 B9 实现（新建版本、上架 / 下架，平台管理员、原因必填、写审计）。
import { resolveCatalog, planFrom, type CatalogEntry, type CatalogKind, type CatalogStatus, type PackVersionData, type PlanVersionData, type ResolvedCatalog } from "../../shared/billing/catalog.ts";
import { ENTITLEMENT_CACHE_MS, type CreditPackDef, type Currency, type PlanId, type PriceSnapshot } from "../../shared/billing/types.ts";
import type { PlanDef } from "../../shared/billing/plans.ts";
import { repo } from "../db/data-source.ts";
import { BillingCatalog, type BillingCatalogRow } from "../db/entities.ts";
import type { Context } from "../store.ts";
import { notImplemented } from "./stub.ts";

/** billing_catalog 的一行 → CatalogEntry（data 解析成对象；B9 列表也用） */
export function catalogEntryOf(r: BillingCatalogRow): CatalogEntry {
  let data: CatalogEntry["data"];
  try {
    data = JSON.parse(r.data || "{}");
  } catch {
    data = {};
  }
  return {
    id: r.id,
    kind: r.kind as CatalogKind,
    key: r.key,
    version: r.version,
    status: r.status as CatalogStatus,
    data,
    note: r.note ?? null,
    createdBy: r.createdBy,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    activatedAt: r.activatedAt == null ? null : Number(r.activatedAt),
  };
}

let cached: { at: number; value: Promise<ResolvedCatalog> } | null = null;
const invalidated = new Set<() => void>();

/** 当前生效的价目：代码默认 + billing_catalog 的全部版本（含草稿与下架，按版本号读快照用）。缓存 30 秒 */
export async function loadCatalog(): Promise<ResolvedCatalog> {
  const t = Date.now();
  if (cached && t - cached.at < ENTITLEMENT_CACHE_MS) return cached.value;
  const value = repo(BillingCatalog)
    .find()
    .then((rows) => resolveCatalog(rows.map(catalogEntryOf)));
  cached = { at: t, value };
  // 读库失败不缓存失败结果
  value.catch(() => {
    if (cached?.value === value) cached = null;
  });
  return value;
}

/** 写价目后清缓存（B4 / B9）；同时清权益缓存（内部、免费版的权益读当前上架版本） */
export function invalidateCatalog(): void {
  cached = null;
  for (const fn of invalidated) fn();
}

/** 价目清缓存时要跟着清的缓存（subscriptions.ts 的权益缓存在这里登记，避免循环引用） */
export function onCatalogInvalidated(fn: () => void): void {
  invalidated.add(fn);
}

/** 某个套餐的定义：不给版本 = 当前上架版本 */
export async function planAt(id: PlanId, version?: string): Promise<PlanDef> {
  return planFrom(await loadCatalog(), id, version);
}

/**
 * 签约时存进订阅的价格快照（决定 14：老客户按快照收费到续约）：当前上架版本在这个币种 × 周期的价格。
 * 这个套餐没有这个币种 / 周期的自助价（企业版、免费版、内部）时 price = null。B5 结账 / 改套餐时调用，把 version 写进 planVersion、price 写进 price。
 */
export async function priceSnapshotFor(plan: PlanId, interval: "month" | "year", currency: Currency): Promise<{ version: string; price: PriceSnapshot | null }> {
  const p = await planAt(plan);
  return { version: p.version, price: p.prices[currency]?.[interval] ?? null };
}

/** 当前上架、有这个币种价格的积分包（B5 买积分用） */
export async function creditPacks(currency: Currency): Promise<CreditPackDef[]> {
  return (await loadCatalog()).currentPacks.filter((p) => p.prices[currency] != null);
}

/** 平台管理「订阅 → 价目」的列表：数据库里的全部版本（B9） */
export async function listCatalog(_admin: Context): Promise<CatalogEntry[]> {
  return notImplemented("listCatalog", "B9");
}

/** 新建一个版本（草稿）；版本号先过 validCatalogVersion、data 先过 validateCatalogData，有问题 400（B9） */
export async function saveCatalogVersion(_admin: Context, _v: { kind: CatalogKind; key: string; version: string; data: PlanVersionData | PackVersionData; note?: string }): Promise<CatalogEntry> {
  return notImplemented("saveCatalogVersion", "B9");
}

/** 上架 / 下架：上架时同一 kind + key 原来的上架版本改成 retired（条件更新，并发只成功一个），原因必填（B9） */
export async function setCatalogStatus(_admin: Context, _id: string, _status: Exclude<CatalogStatus, "draft">, _reason: string): Promise<void> {
  return notImplemented("setCatalogStatus", "B9");
}
