// 取样与画像（计划 M2-3 sampleSource）：调一次读动作（1 页），样本行打码、画像只有聚合统计；按映射 / 按原始字段；
// 缺集成、缺动作、没连接写明原因。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, dtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-build-sample");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { sampleSource, guessItems } = await import("../server/ontology/build/sample.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_sample", userId: "u_sample", name: "Sample" });
await addFakeIntegrations(ctx, fake, ["meta", "shopify"]);
seedDouble11(fake);
const core = dtcCore();
const source = (type: string) => core.types.find((t) => t.name === type)!.sources![0];

test("Meta 每日花费：按映射画像，一页 100 条；只有聚合统计", async () => {
  fake.reset();
  const s = source("ad_spend_daily");
  const r = await sampleSource(ctx, { integration: "meta-ads", action: s.action, input: s.input, items: s.items, map: s.map, setting: { meta_account_id: FAKE_IDS.metaAccount }, range: { from: "2026-11-01", to: "2026-11-11" } });
  assert.equal(r.integration.slug, "meta-ads");
  assert.equal(r.count, 99, "9 个活动 × 11 天，一页 100 条装得下");
  assert.equal(r.rows.length, 20);
  assert.equal(r.profile.source, "meta-ads:get_insights");
  assert.equal(r.profile.rows, 99);
  assert.equal(r.profile.fields.spend.kind, "currency");
  assert.deepEqual([r.profile.fields.spend_date.dates?.from, r.profile.fields.spend_date.dates?.to], ["2026-11-01", "2026-11-11"]);
  assert.equal(r.profile.fields.platform.distinct, 1);
  const text = JSON.stringify(r.profile);
  assert.ok(!text.includes("双11"), "活动名称不进画像");
  assert.equal(fake.callsOf("meta").length, 1, "只调一次");
});

test("单次响应过大：取样自动缩小日期范围（保留最近的一半）直到装得下；用尽才报人看得懂的错", async () => {
  fake.reset();
  const s = source("ad_spend_daily");
  const base = { integration: "meta-ads", action: s.action, input: s.input, items: s.items, map: s.map, setting: { meta_account_id: FAKE_IDS.metaAccount }, range: { from: "2026-11-01", to: "2026-11-11" } };
  // 超过 256 KB 但在引擎内部上限里：一次取完
  fake.pad.meta = 5000;
  const whole = await sampleSource(ctx, base);
  assert.equal(whole.count, 99);
  assert.equal(whole.narrowed, undefined);
  fake.reset();
  process.env.INTEGRATION_ENGINE_MAX_BYTES = "600000";
  fake.pad.meta = 20_000;
  try {
    const r = await sampleSource(ctx, base);
    assert.equal(r.count, 27, "最近 3 天 × 9 个活动");
    assert.deepEqual(r.narrowed, { range: { from: "2026-11-09", to: "2026-11-11" } });
    assert.deepEqual(fake.callsOf("meta").map((c) => JSON.parse(c.query.time_range).since), ["2026-11-01", "2026-11-06", "2026-11-09"]);
    fake.reset();
    fake.big.meta = true;
    process.env.INTEGRATION_ENGINE_MAX_BYTES = "100000";
    await assert.rejects(sampleSource(ctx, base), (e: any) => {
      assert.equal(e.status, 502);
      assert.equal(e.code, "too_large");
      assert.match(e.source, /单日.*每页条数减到 \{size\} 条.*去掉用不到的字段/);
      assert.deepEqual(e.params, { name: "Meta Ads", limit: "98 KB", day: "2026-11-11", size: 1 });
      return true;
    });
  } finally {
    delete process.env.INTEGRATION_ENGINE_MAX_BYTES;
    fake.reset();
  }
});

test("Shopify 订单：不给映射按原始字段画像，邮箱打码", async () => {
  fake.reset();
  fake.shopify.orders.splice(0, Infinity, { id: "gid://shopify/Order/1", name: "#1", createdAt: "2026-11-01T01:00:00Z", email: "alice@example.com", customer: { id: "c1", phone: "+81 90-1234-5678" } }, { id: "gid://shopify/Order/2", name: "#2", createdAt: "2026-11-02T01:00:00Z", email: "bob@example.com" });
  const s = source("order");
  const r = await sampleSource(ctx, { integration: "shopify", action: s.action, input: s.input, range: { from: "2026-11-01", to: "2026-11-11" } });
  assert.equal(r.items, "/data/orders/nodes");
  assert.equal(r.count, 2);
  assert.equal(r.rows[0]["/email"], "a***@example.com");
  assert.equal(r.rows[0]["/customer/phone"], "***5678");
  assert.equal(r.profile.fields["/email"].pii?.level, "contact");
  assert.ok(!JSON.stringify(r.profile).includes("alice"));
  // 给了映射与属性：按属性的 pii 打码
  const m = await sampleSource(ctx, { integration: "shopify", action: s.action, input: s.input, range: { from: "2026-11-01", to: "2026-11-11" }, items: s.items, map: s.map, properties: core.types.find((t) => t.name === "order")!.properties });
  assert.equal(m.rows[1].email, "b***@example.com");
});

test("缺集成、缺动作、没连接", async () => {
  await assert.rejects(sampleSource(ctx, { integration: "google-ads", action: "search" }), (e: any) => e.status === 404 && e.code === "integration_missing");
  await assert.rejects(sampleSource(ctx, { integration: "meta-ads", action: "nope" }), (e: any) => e.code === "action_missing");
  assert.equal(guessItems({ data: { orders: { nodes: [] } } }), "/data/orders/nodes");
  assert.equal(guessItems({ a: 1 }), null);
});
