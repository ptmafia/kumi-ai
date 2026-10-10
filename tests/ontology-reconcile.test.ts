// 对账（计划 M2-3）：比较的容差判断（花费 ±1%、订单 ±2%）与差异来源提示；本体路径 vs 平台原生合计（假平台「双 11」数据），
// 按来源分开、翻页、取值换算；缺集成 / 缺动作 / 度量不存在写明原因。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { compareTotals, RECONCILE_TOLERANCE } from "../shared/ontology/build/reconcile.ts";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

test("容差判断：在 ±1% 内 / 超出；平台是 0；缺数字；币种与时区提示", () => {
  const ok = compareTotals(1009.9, 1000, RECONCILE_TOLERANCE.spend, { title: "花费", source: "Meta" });
  assert.equal(ok.within, true);
  assert.equal(ok.diffPct, 0.0099);
  assert.deepEqual(ok.notes, [{ message: "{title}：本体 {ours}，{source} {theirs}，差 {pct}，在 ±{tol} 以内", params: { title: "花费", ours: 1009.9, source: "Meta", theirs: 1000, pct: "1%", tol: "1%" } }]);
  const edge = compareTotals(1010, 1000, 0.01);
  assert.equal(edge.within, true, "正好 1% 算在内");
  const out = compareTotals(1015, 1000, RECONCILE_TOLERANCE.spend, { title: "花费", source: "Meta" });
  assert.equal(out.within, false);
  assert.equal(out.diff, 15);
  assert.equal(out.notes[0].message, "{title}：本体 {ours}，{source} {theirs}，差 {pct}，超过 ±{tol}");
  assert.equal(out.notes[1].message, "差异不是时区或币种造成的：检查口径（测试单、退款、取消单）和映射");
  assert.equal(compareTotals(98, 100, RECONCILE_TOLERANCE.orders).within, true, "订单 ±2%");
  assert.equal(compareTotals(97, 100, RECONCILE_TOLERANCE.orders).within, false);
  assert.equal(compareTotals(0, 0, 0.01).within, true);
  const zero = compareTotals(5, 0, 0.01);
  assert.equal(zero.diffPct, null);
  assert.equal(zero.within, false);
  const none = compareTotals(null, 10, 0.01);
  assert.equal(none.within, false);
  assert.equal(none.notes[0].message, "{title}：{side}没有数字，没法对账");
  const hints = compareTotals(100, 120, 0.01, { currencies: { ours: "CNY", theirs: "USD" }, timezones: { ours: "Asia/Shanghai", theirs: "America/Los_Angeles" }, truncated: true });
  assert.deepEqual(hints.notes.slice(1).map((n) => n.message), [
    "两边币种不同（本体 {ours}，{source} {theirs}），金额要先换算再比",
    "本体按 {ours} 切日期，{source}账户按 {theirs}，首尾两天的数字会有出入",
    "本体这边的数据被截断了（超过单次查询上限），合计偏小：缩短日期范围再对一次",
  ]);
});

await setupTestDb("ontology-reconcile");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { reconcile } = await import("../server/ontology/build/reconcile.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_reconcile", userId: "u_reconcile", name: "Reconcile" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const NOV = { from: "2026-11-01", to: "2026-11-11" };

const META = {
  measure: "spend",
  action: "get_insights",
  platform: "meta" as const,
  input: { ad_account_id: "{{setting.meta_account_id}}", fields: "spend", level: "account", time_range: '{"since":"{{range.from}}","until":"{{range.to}}"}', limit: "{{page.size}}" },
  items: "/data",
  total: "/spend",
  tolerance: RECONCILE_TOLERANCE.spend,
};
const GOOGLE = {
  measure: "spend",
  action: "search",
  platform: "google_ads" as const,
  input: { customer_id: "{{setting.google_customer_id}}", query: "SELECT metrics.cost_micros FROM customer WHERE segments.date BETWEEN '{{range.from}}' AND '{{range.to}}'" },
  items: "/results",
  total: { path: "/metrics/costMicros", scale: 1e-6 },
  tolerance: RECONCILE_TOLERANCE.spend,
};

test("花费对账：Meta 14,960（含不在大促里的 m9）、Google 1,155，都在 ±1% 内；平台这边按页读完", async () => {
  fake.reset();
  const r = await reconcile(ctx, rt, [META, GOOGLE], { period: NOV });
  assert.deepEqual(r.period, NOV);
  assert.equal(r.allWithin, true);
  const [m, g] = r.results;
  assert.deepEqual([m.source, m.platform, m.integration, m.comparison?.ours, m.comparison?.theirs, m.comparison?.within], ["Meta", "meta", "meta-ads", 14960, 14960, true]);
  assert.deepEqual([g.source, g.comparison?.ours, g.comparison?.theirs, g.comparison?.diffPct], ["Google Ads", 1155, 1155, 0]);
  assert.deepEqual(r.notes[0], { message: "对账 {from} 到 {to}：{ok} / {n} 项在容差内", params: { from: "2026-11-01", to: "2026-11-11", ok: 2, n: 2 } });
  // 对账用的平台调用：账户级（level=account），超过一页时接着翻
  const acct = fake.callsOf("meta").filter((c) => c.path.endsWith("/insights") && c.query.level === "account");
  assert.ok(acct.length >= 1);
});

test("超出容差：平台报 1.5% 更多 → 花费 ±1% 不过、写明差多少；订单那种 ±2% 能过", async () => {
  fake.reset();
  const off = { ...GOOGLE, total: { path: "/metrics/costMicros", scale: 1.015e-6 } };
  const r = await reconcile(ctx, rt, [off, { ...off, tolerance: RECONCILE_TOLERANCE.orders }], { period: NOV });
  assert.equal(r.allWithin, false);
  assert.equal(r.results[0].comparison?.within, false);
  assert.equal(r.results[0].comparison?.diffPct, -0.014778);
  assert.equal(r.results[1].comparison?.within, true);
});

test("算不了的写明原因：度量不存在、没接平台、集成缺动作", async () => {
  const r = await reconcile(ctx, rt, [{ ...META, measure: "nope" }, { ...META, platform: "hubspot" as const }, { ...META, action: "get_account_totals" }], { period: NOV });
  assert.deepEqual(r.results.map((x) => x.error?.message), ["没有度量「{name}」，这一项没法对账", "还没接入{platform}，接入后才能对账", "集成「{name}」没有对账要用的读动作「{action}」：让集成构建助手补上"]);
  assert.equal(r.allWithin, false);
});
