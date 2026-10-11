// 价目表的服务端（2026-10-11 用户追加；计划 §A.2「价目表」）：读 billing_catalog + 代码默认（shared/billing/catalog.ts 的 resolveCatalog）。
// 读侧 B4 实现（进程内缓存 30 秒，写后清）；写侧 B9 实现（新建版本、上架 / 下架，平台管理员、原因必填、写审计）。
// B0 是桩：读侧返回代码默认，写侧未实现。
import { resolveCatalog, planFrom, type CatalogEntry, type CatalogKind, type CatalogStatus, type PackVersionData, type PlanVersionData, type ResolvedCatalog } from "../../shared/billing/catalog.ts";
import type { CreditPackDef, Currency, PlanId } from "../../shared/billing/types.ts";
import type { PlanDef } from "../../shared/billing/plans.ts";
import type { Context } from "../store.ts";
import { notImplemented } from "./stub.ts";

/** 当前生效的价目（B4：读库 + 缓存）。桩：只有代码默认 */
export async function loadCatalog(): Promise<ResolvedCatalog> {
  return resolveCatalog([]);
}

/** 写价目后清缓存（B4 / B9） */
export function invalidateCatalog(): void {}

/** 某个套餐的定义：不给版本 = 当前上架版本 */
export async function planAt(id: PlanId, version?: string): Promise<PlanDef> {
  return planFrom(await loadCatalog(), id, version);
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
