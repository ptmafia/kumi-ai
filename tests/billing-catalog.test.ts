/**
 * 计费目录（计划 docs/superpowers/plans/2026-10-11-billing.md §A.1–A.3、B0）：套餐价格与权益、托管模型目录、积分折算纯函数。
 * 纯函数与数据，不连库。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  CREDIT_MILLI, MICROS_PER_CREDIT, CREDIT_MARKUP, OVERDRAFT_MIN_MILLI, FREE_MAIL_DOMAINS, type Currency, type Entitlements, type PlanId,
} from "../shared/billing/types.ts";
import { PLANS, PLAN_VERSION, planDef, publicPlans, PLAN_LABEL } from "../shared/billing/plans.ts";
import { MANAGED_MODELS, UPSTREAM_BASE_URL, UPSTREAM_KEY_ENV, tierEstimate, TIER_LABEL } from "../shared/billing/models.ts";
import { creditsMilliFromCost, displayCredits, overdraftLimitMilli } from "../shared/billing/credits.ts";
import { BILLING_ERROR_CODES } from "../shared/billing/errors.ts";

const CURRENCIES: Currency[] = ["JPY", "USD"];
const SELF_SERVE: PlanId[] = ["starter", "pro"];

test("常量：1 积分 = 1000 毫积分 = $0.005；系数 1.3；透支下限 200 积分", () => {
  assert.equal(CREDIT_MILLI, 1000);
  assert.equal(MICROS_PER_CREDIT, 5000);
  assert.equal(CREDIT_MARKUP, 1.3);
  assert.equal(OVERDRAFT_MIN_MILLI, 200_000);
  assert.ok(FREE_MAIL_DOMAINS.includes("gmail.com") && FREE_MAIL_DOMAINS.includes("qq.com") && FREE_MAIL_DOMAINS.includes("yahoo.co.jp"));
});

test("套餐目录：键是 id@version；planDef 默认取当前版本；六个套餐都在", () => {
  assert.equal(PLAN_VERSION, "2026-10");
  for (const id of ["free", "starter", "pro", "enterprise", "agency_client", "internal"] as PlanId[]) {
    const p = planDef(id);
    assert.equal(p.id, id);
    assert.equal(p.version, PLAN_VERSION);
    assert.equal(PLANS[`${id}@${PLAN_VERSION}`], p);
    assert.ok(PLAN_LABEL[id], `${id} 有显示名`);
  }
  assert.throws(() => planDef("pro", "1999-01"), /套餐/);
});

test("自助购买的套餐（入门 / 专业）在两种币种都有月付价；年付 < 12 × 月付；价格是整数（最小货币单位）", () => {
  for (const id of SELF_SERVE) {
    const p = planDef(id);
    for (const c of CURRENCIES) {
      const m = p.prices[c]?.month;
      const y = p.prices[c]?.year;
      assert.ok(m && m.base > 0, `${id} ${c} 月付价`);
      assert.ok(y && y.base > 0, `${id} ${c} 年付价`);
      assert.equal(m.currency, c);
      assert.ok(y.base < 12 * m.base, `${id} ${c} 年付比按月付便宜`);
      for (const n of [m.base, y.base, m.extraSeat ?? 0, y.extraSeat ?? 0]) assert.ok(Number.isInteger(n), `${id} ${c} ${n} 是整数`);
      assert.equal(y.extraSeat, (m.extraSeat ?? 0) * 12, "年付的额外编辑者按 12 个月计");
    }
  }
  // 方案 A 的数字（设计第 1 节；美元价按第 12 节 Q1 推荐值）
  assert.equal(planDef("starter").prices.USD?.month?.base, 15_900);
  assert.equal(planDef("pro").prices.JPY?.month?.base, 79_800);
  assert.equal(planDef("pro").prices.JPY?.year?.base, 777_600);
  assert.equal(planDef("starter").prices.USD?.year?.base, 154_800);
});

test("publicPlans：升级对话框的三列是入门、专业、企业；企业版联系销售、没有自助价", () => {
  assert.deepEqual(publicPlans().map((p) => p.id), ["starter", "pro", "enterprise"]);
  const ent = planDef("enterprise");
  assert.equal(ent.contactSales, true);
  assert.deepEqual(ent.prices, {});
  assert.equal(ent.priceFrom?.JPY, 300_000);
  assert.equal(planDef("free").public, false);
  assert.equal(planDef("internal").public, false);
  assert.equal(planDef("agency_client").public, false);
  assert.equal(planDef("agency_client").prices.USD?.month?.base, 12_900);
  assert.equal(planDef("agency_client").prices.JPY?.month?.base, 19_800);
});

test("权益：免费版 1 编辑者 / 5 人 / 500 积分 / 仅经济档；专业版试用 2,000 积分；internal 的配额字段为 null（= 环境变量现值）", () => {
  const free = planDef("free").entitlements;
  assert.equal(free.editorSeatsIncluded, 1);
  assert.equal(free.extraEditors, false);
  assert.equal(free.membersMax, 5);
  assert.equal(free.monthlyCredits, 500);
  assert.deepEqual(free.modelTiers, ["economy"]);
  assert.equal(planDef("pro").trialCredits, 2000);
  assert.equal(planDef("pro").entitlements.monthlyCredits, 40_000);
  assert.equal(planDef("enterprise").entitlements.monthlyCredits, 200_000);
  assert.equal(planDef("agency_client").entitlements.monthlyCredits, 8_000);
  const internal = planDef("internal").entitlements;
  const quotaKeys: (keyof Entitlements)[] = ["editorSeatsIncluded", "membersMax", "monthlyCredits", "ontologyScenarios", "ontologyMaxObjects", "ontologyMaxLinks", "apps", "appDataBytes", "appTableRows", "rules", "ruleAgentRunsPerDay"];
  for (const k of quotaKeys) assert.equal(internal[k], null, `internal.${k}`);
  assert.deepEqual(internal.modelTiers, ["economy", "standard", "premium", "flagship"]);
  assert.equal(internal.evals && internal.apiKeys && internal.writeActions && internal.ruleAgent, true);
  // 每个套餐的权益键完全一致（B4 叠加 overrides 时不会漏键）
  const keys = Object.keys(internal).sort();
  for (const p of Object.values(PLANS)) assert.deepEqual(Object.keys(p.entitlements).sort(), keys, p.id);
});

test("托管模型目录：恰好一个默认（经济档）；四类单价 ≥ 0 且是整数；每个档位都有模型", () => {
  const defaults = MANAGED_MODELS.filter((m) => m.default);
  assert.equal(defaults.length, 1, "默认模型");
  assert.equal(defaults[0].tier, "economy");
  const ids = new Set<string>();
  for (const m of MANAGED_MODELS) {
    assert.ok(!ids.has(m.id), `id 唯一：${m.id}`);
    ids.add(m.id);
    for (const [k, v] of Object.entries(m.prices)) assert.ok(Number.isInteger(v) && v >= 0, `${m.id}.${k} = ${v}`);
    assert.ok(m.prices.output >= m.prices.input, `${m.id} 输出单价不低于输入`);
    assert.ok(m.prices.cacheRead <= m.prices.input, `${m.id} 缓存读不贵于输入`);
    assert.ok(m.contextWindow >= 32_000, m.id);
    assert.ok(["openai-completions", "anthropic-messages", "openai-responses"].includes(m.api), m.id);
  }
  for (const tier of ["economy", "standard", "premium", "flagship"] as const) assert.ok(MANAGED_MODELS.some((m) => m.tier === tier), tier);
  for (const up of Object.keys(UPSTREAM_KEY_ENV)) {
    assert.match(UPSTREAM_KEY_ENV[up as keyof typeof UPSTREAM_KEY_ENV], /^KUMI_MODEL_KEY_[A-Z]+$/);
    assert.match(UPSTREAM_BASE_URL[up as keyof typeof UPSTREAM_BASE_URL], /^https:\/\//);
  }
  assert.deepEqual([tierEstimate("economy"), tierEstimate("standard"), tierEstimate("premium"), tierEstimate("flagship")], [6, 21, 60, 110]);
  assert.equal(TIER_LABEL.premium, "高级");
});

test("creditsMilliFromCost：0 → 0；1 微美元 → 1 毫积分（向上取整）；5000 微美元 → 1300 毫积分；结果总是整数", () => {
  assert.equal(creditsMilliFromCost(0), 0);
  assert.equal(creditsMilliFromCost(1), 1);
  assert.equal(creditsMilliFromCost(5000), 1300);
  assert.equal(creditsMilliFromCost(3), 1); // 3 × 1.3 × 1000 / 5000 = 0.78 → 1
  assert.equal(creditsMilliFromCost(1_000_000), 260_000); // $1 → 260 积分
  for (const c of [7, 333, 12_345, 987_654_321]) assert.ok(Number.isInteger(creditsMilliFromCost(c)));
  assert.equal(creditsMilliFromCost(-5), 0, "负数按 0");
});

test("displayCredits 向上取整到 1 积分；overdraftLimitMilli = max(10%, 200 积分)，不限时为 0", () => {
  assert.equal(displayCredits(0), 0);
  assert.equal(displayCredits(1), 1);
  assert.equal(displayCredits(1000), 1);
  assert.equal(displayCredits(1001), 2);
  assert.equal(displayCredits(-1500), -1, "透支显示为负数，向零取整");
  assert.equal(overdraftLimitMilli(500), 200_000);
  assert.equal(overdraftLimitMilli(40_000), 4_000_000);
  assert.equal(overdraftLimitMilli(null), 0);
  assert.equal(overdraftLimitMilli(0), 0);
});

test("402 错误码", () => {
  assert.deepEqual([...BILLING_ERROR_CODES], ["plan_required", "credits_exhausted", "seat_required", "payment_overdue", "models_paused"]);
});
