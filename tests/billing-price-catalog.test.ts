/**
 * 价目表（2026-10-11 用户追加；计划 §0.2 第 15 条、§A.2「价目表」）：代码默认 + 平台管理员建的版本合起来；
 * 同一套餐 / 积分包只有一个上架版本；老版本按版本号仍可读（锁价）；内部套餐的权益可改；Stripe lookup_key；保存前校验。纯函数。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { CREDIT_PACKS, PLAN_VERSION, planDef } from "../shared/billing/plans.ts";
import { planFrom, resolveCatalog, stripeLookupKey, validCatalogVersion, validateCatalogData, UNLOCKED_PLANS, type CatalogEntry } from "../shared/billing/catalog.ts";

const t0 = 1_760_000_000_000;
const entry = (o: Partial<CatalogEntry> & Pick<CatalogEntry, "kind" | "key" | "version" | "data">): CatalogEntry => ({
  id: `cat_${o.kind}_${o.key}_${o.version}`, status: "draft", note: null, createdBy: "u_admin", createdAt: t0, updatedAt: t0, activatedAt: null, ...o,
});

test("默认积分包：1 万 / 10 万，12 个月有效，三种币种都有价；套餐快照里不再带积分包", () => {
  assert.deepEqual(CREDIT_PACKS.map((p) => [p.id, p.credits, p.validDays]), [["pack_10k", 10_000, 365], ["pack_100k", 100_000, 365]]);
  assert.deepEqual(CREDIT_PACKS[1].prices, { CNY: 400_000, JPY: 88_000, USD: 58_000 });
  assert.equal("packs" in (planDef("pro").prices.CNY!.month as object), false);
});

test("没有数据库版本时 = 代码默认", () => {
  const c = resolveCatalog([]);
  assert.equal(c.currentPlan.pro, PLAN_VERSION);
  assert.equal(planFrom(c, "pro"), planDef("pro"));
  assert.deepEqual(c.currentPacks.map((p) => p.id), ["pack_10k", "pack_100k"]);
});

test("上架新版本：新购买用新版本（价格与权益逐项覆盖），老版本按版本号仍可读（锁价到续约）", () => {
  const c = resolveCatalog([
    entry({ kind: "plan", key: "pro", version: "2026-12", status: "active", activatedAt: t0, data: { prices: { CNY: { month: { currency: "CNY", base: 329_900, extraSeat: 19_900 } } }, entitlements: { monthlyCredits: 50_000 } } }),
    entry({ kind: "plan", key: "pro", version: "2027-01", status: "draft", data: { entitlements: { monthlyCredits: 1 } } }),
  ]);
  assert.equal(c.currentPlan.pro, "2026-12", "草稿不算上架");
  const now = planFrom(c, "pro");
  assert.equal(now.version, "2026-12");
  assert.equal(now.prices.CNY?.month?.base, 329_900);
  assert.equal(now.prices.CNY?.year?.base, 2_999_000, "没覆盖的周期沿用默认");
  assert.equal(now.prices.JPY?.month?.base, 79_800, "没覆盖的币种沿用默认");
  assert.equal(now.entitlements.monthlyCredits, 50_000);
  assert.equal(now.entitlements.editorSeatsIncluded, 5, "没覆盖的权益沿用默认");
  assert.equal(planFrom(c, "pro", PLAN_VERSION).prices.CNY?.month?.base, 299_900, "老订阅读自己的版本");
  assert.equal(planFrom(c, "pro", "2027-01").entitlements.monthlyCredits, 1, "草稿也能按版本号读（预览）");
  assert.throws(() => planFrom(c, "pro", "1999-01"), /价目表/);
});

test("内部套餐不锁版本：上架的新版本改了配额，按当前版本读就是新值", () => {
  assert.deepEqual([...UNLOCKED_PLANS], ["internal", "free"]);
  const c = resolveCatalog([entry({ kind: "plan", key: "internal", version: "2026-11", status: "active", activatedAt: t0, data: { entitlements: { apps: 50, ontologyMaxObjects: 100_000 } } })]);
  const p = planFrom(c, "internal");
  assert.equal(p.entitlements.apps, 50);
  assert.equal(p.entitlements.ontologyMaxObjects, 100_000);
  assert.equal(p.entitlements.monthlyCredits, null);
});

test("同一键多行上架（不应出现）时取最近上架的；下架的版本不再卖但能按版本号读", () => {
  const c = resolveCatalog([
    entry({ kind: "plan", key: "starter", version: "a", status: "active", activatedAt: t0, data: {} }),
    entry({ kind: "plan", key: "starter", version: "b", status: "active", activatedAt: t0 + 5, data: {} }),
    entry({ kind: "plan", key: "starter", version: "c", status: "retired", activatedAt: t0 + 9, data: {} }),
  ]);
  assert.equal(c.currentPlan.starter, "b");
  assert.equal(planFrom(c, "starter", "c").version, "c");
});

test("积分包：新建、改价上架、整包下架", () => {
  const c = resolveCatalog([
    entry({ kind: "pack", key: "pack_10k", version: "2026-12", status: "active", activatedAt: t0, data: { credits: 10_000, prices: { CNY: 39_900 }, validDays: 180 } }),
    entry({ kind: "pack", key: "pack_100k", version: "2026-12", status: "retired", activatedAt: t0, data: { credits: 100_000, prices: { CNY: 1 }, validDays: 365 } }),
    entry({ kind: "pack", key: "pack_50k", version: "2026-12", status: "active", activatedAt: t0, data: { credits: 50_000, prices: { CNY: 200_000, USD: 29_000 }, validDays: 365 } }),
  ]);
  assert.deepEqual(c.currentPacks.map((p) => [p.id, p.credits]), [["pack_10k", 10_000], ["pack_50k", 50_000]], "10 万包有数据库版本但全部下架 = 下架");
  assert.equal(c.currentPacks[0].prices.CNY, 39_900);
  assert.equal(c.currentPacks[0].validDays, 180);
  assert.equal(c.packs[`pack_100k@${PLAN_VERSION}`].credits, 100_000, "默认版本仍可按版本号读");
});

test("Stripe lookup_key：一个版本 × 币种 × 周期一个；版本号原样保留（2026-10 与 202610 不会撞）", () => {
  assert.equal(stripeLookupKey({ kind: "plan", plan: "pro", version: "2026-10", currency: "USD", interval: "year" }), "kumi_pro_2026-10_usd_year");
  assert.equal(stripeLookupKey({ kind: "pack", pack: "pack_10k", version: "2026-10", currency: "JPY" }), "kumi_pack_10k_2026-10_jpy");
  assert.notEqual(
    stripeLookupKey({ kind: "plan", plan: "pro", version: "2026-10", currency: "USD", interval: "year" }),
    stripeLookupKey({ kind: "plan", plan: "pro", version: "202610", currency: "USD", interval: "year" }),
  );
});

test("版本号：字母数字开头，只含字母、数字、点、短横线，最多 32 个字符", () => {
  for (const v of ["2026-10", "2026-12-b", "v2", "2027.01"]) assert.equal(validCatalogVersion(v), true, v);
  for (const v of ["", "-1", "2026 10", "2026_10", "a".repeat(33), "版本1"]) assert.equal(validCatalogVersion(v), false, v);
});

test("保存前校验：负价格、错币种、未知权益键、积分包缺字段都报出来", () => {
  assert.deepEqual(validateCatalogData("plan", "pro", { prices: { CNY: { month: { currency: "CNY", base: 100, extraSeat: null } } }, entitlements: { apps: 3, evals: true, modelTiers: ["economy"] } }), []);
  const bad = validateCatalogData("plan", "pro", {
    prices: { EUR: { month: { currency: "EUR", base: 1, extraSeat: null } }, CNY: { month: { currency: "CNY", base: -1, extraSeat: null }, week: {} } },
    entitlements: { apps: -1, evals: "yes", nope: 1, modelTiers: ["ultra"] },
  });
  assert.deepEqual(bad.map((p) => p.message), [
    "不支持的币种：{currency}",
    "{currency} {interval} 的价格要写成非负整数（最小货币单位），币种与所在位置一致",
    "付款周期只能是按月或按年：{interval}",
    "权益「{key}」的值不对",
    "权益「{key}」的值不对",
    "没有这项权益：{key}",
    "权益「{key}」的值不对",
  ]);
  assert.equal(validateCatalogData("plan", "gold", {})[0].params?.key, "gold");
  assert.deepEqual(validateCatalogData("pack", "pack_10k", { credits: 10_000, prices: { CNY: 45_000 }, validDays: 365 }), []);
  assert.equal(validateCatalogData("pack", "Pack 10K", { credits: 0, prices: {}, validDays: 0 }).length, 4);
  // 积分包标识以 pack_ 开头：Stripe lookup_key 与套餐的不会撞（kumi_pro_… 与 kumi_pack_…）
  assert.deepEqual(validateCatalogData("pack", "pro", { credits: 1, prices: { CNY: 1 }, validDays: 1 }).map((p) => p.message), ["积分包标识以 pack_ 开头，只能用小写字母、数字和下划线，最多 40 个字符"]);
  assert.deepEqual(validateCatalogData("pack", "pack_50k", { credits: 50_000, prices: { USD: 29_000 }, validDays: 365 }), []);
});
