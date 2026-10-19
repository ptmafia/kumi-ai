/**
 * 取数正确性（真实复测 2026-10-16，演示空间 v9 本体）：
 * 1. 「最近 30 天每天的 ROAS」超时截断时，正在翻页的那一天只取到一部分（9/18 花费 8,566，实际 12,179）却当成完整的一天：
 *    只取到一部分的日期要标出来、不给数（coverage.partialDays、行的 incomplete），给模型的结果也写明；有数的每一行都要是完整一天的真值。
 *    模型再问一次时接着用上一次已取完的日期块，覆盖率不降，几次之内取全。
 * 2. 按商品链接名「包含」找同名商品（handle contains reginapro）：Shopify 不支持子串搜索，只能取回来在内存里筛；
 *    原来按「要的条数」估调用次数，翻 4 页（1,000 件）就停，后面的颜色全漏了。要翻完（或明确标出没取全）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS, type MetaInsight } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("live-partial-1016");
const fake = await startFakePlatforms();
const app = await startApp();
after(async () => {
  await app.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { metricResult, ontologyReadApi } = await import("../server/ontology/tools.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { addDays } = await import("../shared/ontology/time.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const defs = fake.integrations();
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, slug: "meta-ads-walkthrough8" }, defs.meta.secret);
{
  const def = JSON.parse(readFileSync(new URL("./fixtures/ontology/demo-core-v9.json", import.meta.url), "utf8"));
  delete def._note;
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
}
const coreId = (await getOntology(ctx, "core")).id;
const rt = await loadRuntime(ctx, { ids: [coreId] });

// ---------------------------------------------------------------- Meta：30 天 × 150 个活动（每天 150 行，一页 100 行）
const PERIOD = { from: "2026-09-16", to: "2026-10-15" };
const days: string[] = [];
for (let d = PERIOD.from; d <= PERIOD.to; d = addDays(d, 1)) days.push(d);
const insights: MetaInsight[] = [];
for (const [di, d] of days.entries())
  for (let c = 0; c < 150; c++) {
    const spend = 10 + ((di * 7 + c * 13) % 90);
    insights.push({ campaign_id: `2385${String(c).padStart(8, "0")}`, campaign_name: `活动 ${c}`, date_start: d, date_stop: d, spend: spend.toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (spend * (1.5 + ((c + di) % 5) / 10)).toFixed(2) }] } as MetaInsight);
  }
fake.meta.insights.splice(0, Infinity, ...insights);
const truth = new Map<string, { spend: number; value: number }>();
for (const r of insights) {
  const t = truth.get(r.date_start) ?? { spend: 0, value: 0 };
  t.spend += Number(r.spend);
  t.value += Number(r.action_values![0].value);
  truth.set(r.date_start, t);
}
const dayOf = (g: unknown) => String(g && typeof g === "object" ? ((g as { id?: string; title?: string }).id ?? (g as { title?: string }).title) : g);
const slow = () => {
  fake.reset();
  invalidateLiveCache(ws);
  fake.delayFn.meta = (c) => (/\/insights/.test(String(c.path ?? "")) ? 250 : 0);
};

test("超时截断：只取到一部分的日期标出来、不给数；有数的每一天都是完整一天的真值；给模型的结果写明这几天", async () => {
  slow();
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = "2500";
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  try {
    const r = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] });
    assert.equal(r.truncated, true, "要截断才复现得了");
    const cov = r.coverage as { partialDays?: string[]; missingDays?: string[] };
    assert.ok(cov.partialDays?.length, "有只取到一部分的日期：" + JSON.stringify(r.coverage));
    for (const row of r.rows) {
      const d = dayOf(row.group.date);
      const inc = (row as { incomplete?: string }).incomplete;
      if (cov.partialDays!.includes(d)) {
        assert.equal(inc, "partial", d);
        assert.equal(row.value, null, `${d} 只取到一部分，不给数`);
        continue;
      }
      if (row.value === null) continue;
      const t = truth.get(d)!;
      assert.ok(Math.abs(row.value - t.value / t.spend) < 1e-6, `${d}：${row.value} ≠ ${t.value / t.spend}（不完整的一天被当成完整的）`);
    }
    // 给模型的结果：answerNotes 写出这几天
    slow();
    const m = await metricResult(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] } as never, { userText: "最近 30 天每天的 ROAS" });
    const partial = ((m as { coverage?: { partialDays?: string[] } }).coverage?.partialDays ?? []) as string[];
    assert.ok(partial.length);
    assert.ok(m.answerNotes.some((x: string) => /only partly fetched/.test(x) && x.includes(partial[0].slice(5).replace("-", "/").replace(/^0/, "").replace("/0", "/"))), JSON.stringify(m.answerNotes));
  } finally {
    delete process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS;
  }
});

test("再问一次接着用上一次已取完的日期块：覆盖率不降，几次之内取全，合计等于真值", async () => {
  slow();
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = "2500";
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  try {
    let prev = -1;
    let done = false;
    for (let i = 0; i < 5 && !done; i++) {
      const r = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] });
      const ratio = r.truncated ? (r.coverage?.ratio ?? 0) : 1;
      assert.ok(ratio >= prev, `第 ${i + 1} 次覆盖率 ${ratio} 比上一次 ${prev} 低`);
      prev = ratio;
      if (!r.truncated) {
        done = true;
        let s = 0;
        let v = 0;
        for (const t of truth.values()) (s += t.spend), (v += t.value);
        assert.ok(Math.abs((r.total.value ?? 0) - v / s) < 1e-6);
      }
    }
    assert.ok(done, "几次之内取全");
  } finally {
    delete process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS;
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

// ---------------------------------------------------------------- Shopify：1,500 件商品，同名 7 件散在后面
test("按链接名「包含」找同名商品：Shopify 不支持子串搜索，取回来在内存里筛也要翻完，不漏颜色；没翻完要标出来", async () => {
  fake.reset();
  invalidateLiveCache(ws);
  const colors = ["black", "blackrubyred", "brown", "beige", "silvergrey", "espresso", "richgreygreen"];
  const products = Array.from({ length: 1500 }, (_, i) => ({ id: `gid://shopify/Product/${30000 + i}`, legacyResourceId: String(30000 + i), title: `商品 ${i}`, handle: `item-${i}`, status: "ACTIVE", productType: "T", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: 5 }));
  colors.forEach((c, k) => {
    const at = 200 + k * 200;
    products[at] = { ...products[at], title: "[Regina Pro] ブーツ", handle: `boots-reginapro-${c}` };
  });
  fake.shopify.products.splice(0, Infinity, ...products);
  const api = ontologyReadApi(ctx, rt);
  const r = (await api.query({ type: "product", where: { handle: { contains: "reginapro" } }, limit: 50 })) as { rows: Record<string, unknown>[]; truncated: boolean };
  assert.deepEqual(r.rows.map((x) => x.handle).sort(), colors.map((c) => `boots-reginapro-${c}`).sort(), "同名 7 件都要找到");
  assert.equal(r.truncated, false);
});
