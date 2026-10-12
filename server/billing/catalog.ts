// 价目表的服务端（2026-10-11 用户追加；计划 §A.2「价目表」）：读 billing_catalog + 代码默认（shared/billing/catalog.ts 的 resolveCatalog）。
// 读侧（B4）：整张表读出来（行数是「套餐数 × 版本数」量级）交给 resolveCatalog，进程内缓存 30 秒；写价目后 invalidateCatalog() 立即清。
// 多实例时别的实例最多 30 秒后读到新价目。写侧（B9）在文件后半：新建版本、上架 / 下架，平台管理员、原因必填、写审计。
import { resolveCatalog, planFrom, validateCatalogData, validCatalogVersion, type CatalogEntry, type CatalogKind, type CatalogStatus, type PackVersionData, type PlanVersionData, type ResolvedCatalog } from "../../shared/billing/catalog.ts";
import { ENTITLEMENT_CACHE_MS, PLAN_IDS, type CreditPackDef, type Currency, type PlanId, type PriceSnapshot } from "../../shared/billing/types.ts";
import { CREDIT_PACKS, PLAN_VERSION, type PlanDef } from "../../shared/billing/plans.ts";
import { getDataSource, isUniqueViolation, repo } from "../db/data-source.ts";
import { BillingCatalog, type BillingCatalogRow } from "../db/entities.ts";
import { requirePlatformAdminFor } from "../platform-admin.ts";
import { audit, fail, id, transaction, type Context } from "../store.ts";
import { billingNow } from "./clock.ts";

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


// ---------------------------------------------------------------- 写侧（B9：平台管理「订阅 → 价目」）
//
// 代码默认（plans.ts 的 PLANS / CREDIT_PACKS）不在表里；列表里用合成的 id「default:<kind>:<key>」表示。对默认版本上架 / 下架时
// 先把它「落」成表里的一行（版本号 = PLAN_VERSION；套餐的 data 为空 = 不覆盖，积分包的 data = 默认值），之后与其他版本一样处理。
// 这样「下架默认积分包」「回到默认套餐价」都不需要特殊分支。

/** 合成 id：代码默认版本 */
export const defaultCatalogId = (kind: CatalogKind, key: string): string => `default:${kind}:${key}`;

const hasDefault = (kind: CatalogKind, key: string): boolean =>
  kind === "plan" ? (PLAN_IDS as readonly string[]).includes(key) : CREDIT_PACKS.some((p) => p.id === key);

/** 平台管理「订阅 → 价目」的原始列表：数据库里的全部版本（B9） */
export async function listCatalog(admin: Context): Promise<CatalogEntry[]> {
  await requirePlatformAdminFor(admin);
  const rows = await repo(BillingCatalog).find();
  return rows.map(catalogEntryOf).sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key) || b.createdAt - a.createdAt);
}

/** 列表里的一个版本：表里的行或代码默认（isDefault）；resolved = 这个版本合成后的完整定义（显示价格、复制成新版本用） */
export type CatalogVersionItem = CatalogEntry & { isDefault: boolean; current: boolean; resolved: PlanDef | CreditPackDef };
export type CatalogGroup = { kind: CatalogKind; key: string; current: string | null; versions: CatalogVersionItem[] };

/** GET /api/admin/billing/catalog：按套餐 / 积分包分组，每组的版本（上架的在最前，其余按新建时间倒序）与当前上架版本 */
export async function catalogListing(admin: Context): Promise<{ plans: CatalogGroup[]; packs: CatalogGroup[] }> {
  const entries = await listCatalog(admin);
  const cat = resolveCatalog(entries);
  const group = (kind: CatalogKind, key: string): CatalogGroup => {
    const rows = entries.filter((e) => e.kind === kind && e.key === key);
    const current = kind === "plan" ? cat.currentPlan[key as PlanId] : (cat.currentPacks.find((p) => p.id === key)?.version ?? null);
    const resolvedOf = (version: string) => (kind === "plan" ? cat.plans[`${key}@${version}`] : cat.packs[`${key}@${version}`])!;
    const versions: CatalogVersionItem[] = rows.map((e) => ({ ...e, isDefault: e.version === PLAN_VERSION && hasDefault(kind, key), current: e.status === "active" && e.version === current, resolved: resolvedOf(e.version) }));
    if (hasDefault(kind, key) && !rows.some((r) => r.version === PLAN_VERSION)) {
      const def = kind === "plan" ? cat.plans[`${key}@${PLAN_VERSION}`]! : CREDIT_PACKS.find((p) => p.id === key)!;
      const active = !rows.some((r) => r.status === "active");
      // 积分包：有表里的版本但全都下架 = 整个积分包下架（resolveCatalog 的规则），默认版本也不算上架
      const on = kind === "plan" ? active : !rows.length;
      versions.push({
        id: defaultCatalogId(kind, key),
        kind,
        key,
        version: PLAN_VERSION,
        status: on ? "active" : "retired",
        data: kind === "plan" ? {} : { credits: (def as CreditPackDef).credits, prices: (def as CreditPackDef).prices, validDays: (def as CreditPackDef).validDays },
        note: null,
        createdBy: "system",
        createdAt: 0,
        updatedAt: 0,
        activatedAt: null,
        isDefault: true,
        current: on && current === PLAN_VERSION,
        resolved: def,
      });
    }
    versions.sort((a, b) => Number(b.current) - Number(a.current) || b.createdAt - a.createdAt);
    return { kind, key, current, versions };
  };
  const packKeys = [...new Set([...CREDIT_PACKS.map((p) => p.id), ...entries.filter((e) => e.kind === "pack").map((e) => e.key)])].sort();
  return { plans: PLAN_IDS.map((id) => group("plan", id)), packs: packKeys.map((k) => group("pack", k)) };
}

/** 新建一个版本（草稿）；版本号先过 validCatalogVersion、data 先过 validateCatalogData，有问题 400（details.problems）（B9） */
export async function saveCatalogVersion(admin: Context, v: { kind: CatalogKind; key: string; version: string; data: PlanVersionData | PackVersionData; note?: string }): Promise<CatalogEntry> {
  await requirePlatformAdminFor(admin);
  if (v.kind !== "plan" && v.kind !== "pack") fail(400, "只能新建套餐或积分包的版本");
  const version = String(v.version ?? "").trim();
  if (!validCatalogVersion(version)) fail(400, "版本号只能用字母、数字、点和短横线，以字母或数字开头，最多 32 个字符");
  if (version === PLAN_VERSION && hasDefault(v.kind, v.key)) fail(409, "这个版本号是默认版本在用，请换一个");
  const problems = validateCatalogData(v.kind, v.key, v.data);
  if (problems.length) fail(400, "价目有 {n} 处需要修改", { n: problems.length }, { details: { problems } });
  const at = billingNow();
  const row: BillingCatalogRow = {
    id: id("bcat"),
    kind: v.kind,
    key: v.key,
    version,
    status: "draft",
    data: JSON.stringify(cleanData(v.kind, v.data)),
    note: v.note?.trim() ? v.note.trim().slice(0, 200) : null,
    createdBy: admin.userId,
    createdAt: at,
    updatedAt: at,
    activatedAt: null,
  };
  if (await repo(BillingCatalog).exists({ where: { kind: v.kind, key: v.key, version } })) fail(409, "这个版本号已经有了，请换一个");
  try {
    await repo(BillingCatalog).insert(row);
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, "这个版本号已经有了，请换一个");
    throw e;
  }
  invalidateCatalog();
  await audit(admin, "billing.catalog.save", row.id, { kind: v.kind, key: v.key, version, note: row.note });
  return catalogEntryOf(row);
}

/** 只留认识的字段（界面复制整个定义过来时不把多余的东西存进表） */
function cleanData(kind: CatalogKind, data: unknown): PlanVersionData | PackVersionData {
  const d = (data ?? {}) as Record<string, unknown>;
  if (kind === "pack") return { credits: d.credits as number, prices: d.prices as PackVersionData["prices"], validDays: d.validDays as number };
  const out: PlanVersionData = {};
  if (d.prices !== undefined) out.prices = d.prices as PlanVersionData["prices"];
  if (d.entitlements !== undefined) out.entitlements = d.entitlements as PlanVersionData["entitlements"];
  if (d.trialCredits !== undefined) out.trialCredits = d.trialCredits as number;
  if (d.priceFrom !== undefined) out.priceFrom = d.priceFrom as PlanVersionData["priceFrom"];
  return out;
}

/** 代码默认版本落成表里的一行（草稿）；已经有了就返回那一行 */
async function materializeDefault(admin: Context, kind: CatalogKind, key: string, status: "draft" | "retired" = "draft"): Promise<BillingCatalogRow> {
  if (!hasDefault(kind, key)) fail(404, "价目版本不存在");
  const found = await repo(BillingCatalog).findOneBy({ kind, key, version: PLAN_VERSION });
  if (found) return found;
  if (status === "retired") {
    // 下架还没落库的默认版本：它现在是否在上架（套餐：没有别的上架版本；积分包：表里一行都没有）
    const rows = await repo(BillingCatalog).find({ where: { kind, key }, select: { id: true, status: true } });
    const on = kind === "plan" ? !rows.some((r) => r.status === "active") : !rows.length;
    if (!on) fail(409, "这个版本没有在上架中");
  }
  const pack = CREDIT_PACKS.find((p) => p.id === key);
  const at = billingNow();
  const row: BillingCatalogRow = {
    id: id("bcat"),
    kind,
    key,
    version: PLAN_VERSION,
    status,
    data: JSON.stringify(kind === "plan" ? {} : { credits: pack!.credits, prices: pack!.prices, validDays: pack!.validDays }),
    note: null,
    createdBy: admin.userId,
    createdAt: at,
    updatedAt: at,
    activatedAt: null,
  };
  try {
    await repo(BillingCatalog).insert(row);
    return row;
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    return (await repo(BillingCatalog).findOneBy({ kind, key, version: PLAN_VERSION }))!;
  }
}

/**
 * 上架 / 下架，原因必填（B9）。上架：先按这个版本建 Stripe 价格（打桩直接返回；中国区不建），再在一个事务里锁住同一 kind + key 的全部行，
 * 把原来上架的改成 retired、这一行改成 active（条件更新：同一行并发上架只成功一个；不同版本并发上架，后提交的那个生效，始终只有一个上架）。
 * 下架：active → retired（条件更新）。id 可以是合成的 default:<kind>:<key>。审计记在操作人当前的工作空间。
 */
export async function setCatalogStatus(admin: Context, catalogId: string, status: Exclude<CatalogStatus, "draft">, reason: string): Promise<CatalogEntry> {
  await requirePlatformAdminFor(admin);
  const why = String(reason ?? "").trim();
  if (!why) fail(400, "请填写原因");
  if (status !== "active" && status !== "retired") fail(400, "只能上架或下架");
  let row: BillingCatalogRow | null;
  if (catalogId.startsWith("default:")) {
    const [, kind, key] = catalogId.split(":");
    if (kind !== "plan" && kind !== "pack") fail(404, "价目版本不存在");
    const existed = await repo(BillingCatalog).exists({ where: { kind, key: key ?? "", version: PLAN_VERSION } });
    row = await materializeDefault(admin, kind as CatalogKind, key ?? "", status === "retired" ? "retired" : "draft");
    // 刚落库就是下架状态：这一次的下架已经完成
    if (!existed && status === "retired" && row.status === "retired") {
      invalidateCatalog();
      await audit(admin, "billing.catalog.status", row.id, { kind: row.kind, key: row.key, version: row.version, status, reason: why.slice(0, 200) });
      return catalogEntryOf(row);
    }
  } else row = await repo(BillingCatalog).findOneBy({ id: catalogId });
  if (!row) fail(404, "价目版本不存在");
  const target = row!;
  const at = billingNow();
  if (status === "active") {
    if (target.status === "active") fail(409, "这个版本已经在上架中");
    invalidateCatalog();
    const { ensureStripePrices } = await import("./payment-routes.ts");
    await ensureStripePrices({ kind: target.kind as CatalogKind, key: target.key, version: target.version });
    await transaction(async () => {
      if (getDataSource().options.type !== "better-sqlite3")
        await repo(BillingCatalog).createQueryBuilder("c").setLock("pessimistic_write").where("c.kind = :kind AND c.key = :key", { kind: target.kind, key: target.key }).getMany();
      const fresh = await repo(BillingCatalog).findOneBy({ id: target.id });
      if (!fresh || fresh.status === "active") fail(409, "这个版本已经在上架中");
      await repo(BillingCatalog).update({ kind: target.kind, key: target.key, status: "active" }, { status: "retired", updatedAt: at });
      const r = await repo(BillingCatalog).update({ id: target.id, status: fresh!.status }, { status: "active", activatedAt: at, updatedAt: at });
      if (!r.affected) fail(409, "这个版本已经在上架中");
    });
  } else {
    const r = await repo(BillingCatalog).update({ id: target.id, status: "active" }, { status: "retired", updatedAt: at });
    if (!r.affected) fail(409, "这个版本没有在上架中");
  }
  invalidateCatalog();
  await audit(admin, "billing.catalog.status", target.id, { kind: target.kind, key: target.key, version: target.version, status, reason: why.slice(0, 200) });
  return catalogEntryOf((await repo(BillingCatalog).findOneBy({ id: target.id }))!);
}
