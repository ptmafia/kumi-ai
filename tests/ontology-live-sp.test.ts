// 首问 / 重查询提速（fix/sp-speed-model，docs/product-review/sp-speed/）：3008 真实调用拆出来的两处时间：
// 1. 新客数、新客复购率：Shopify 的 customers 查询不认 created_at（只认 customer_date），平台不筛、从最早的客户翻起，
//    3008 真实店翻 50–110 秒、一条都不在期间里、被截断（rows 0, reason budget）。修后按 customer_date 下推，一页就取完。
// 2. 已经过去的日子（前天及以前）的结果缓存 15 分钟（原来 120 秒）：一次周报、一段追问里隔两三分钟要再用同一份「上周」数据，
//    不再从头取（3008：订单数 55 秒，3 分钟后新客首单数又取 90 秒）。含今天 / 昨天的照旧短缓存。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "200";
process.env.ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS = "200";
process.env.ONTOLOGY_LIVE_CACHE_CLOSED_TTL_MS = "60000";
// 指标取数最多 500 条：真实店的客户远多于引擎上限（2 万条），这里按比例缩小，复现「翻到上限也没翻到期间里」
process.env.ONTOLOGY_LIVE_ENGINE_MAX_ROWS = "500";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-live-sp");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { clearLiveCache } = await import("../server/ontology/live-cache.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { applyPackFor } = await import("../server/ontology/packs/sources.ts");
const { mergeDefs } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_live_sp", userId: "u_live_sp", name: "SP" });
await addFakeIntegrations(ctx, fake, ["meta", "shopify"]);
await ensureCore(ctx);
let def: OntologyDef = emptyDef();
let settings: Record<string, string> = {};
for (const p of ["meta", "shopify"] as const) {
  const r = await applyPackFor(ctx, p, { settings: { meta_account_id: FAKE_IDS.metaAccount }, timezone: "Asia/Shanghai", currency: "CNY" });
  def = mergeDefs(def, r.fragment);
  settings = { ...settings, ...r.settings };
}
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core");
await patchOntology(ctx, "core", { settings: { values: settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
const LAST_WEEK = { from: day(9), to: day(3) };
fake.meta.insights.splice(0, Infinity);
for (let n = 0; n <= 12; n++)
  for (let c = 1; c <= 5; c++)
    fake.meta.insights.push({ campaign_id: `23850000${c}`, campaign_name: `活动 ${c}`, date_start: day(n), spend: String(100 * c), account_currency: "CNY", actions: [{ action_type: "omni_purchase", value: "1" }], action_values: [{ action_type: "omni_purchase", value: String(300 * c) }] } as never);
fake.honorFields.meta = true;
// 客户：1,000 个很早以前注册的（排在前面，和真实店按编号从早到晚一样），上周注册的 30 个
fake.shopify.customers.splice(0, Infinity);
for (let i = 0; i < 1030; i++) {
  const at = i < 1000 ? "2024-01-01T08:00:00+08:00" : `${day(4 + (i % 5))}T10:00:00+08:00`;
  fake.shopify.customers.push({ id: `gid://shopify/Customer/${80000 + i}`, legacyResourceId: String(80000 + i), createdAt: at, updatedAt: at, state: "ENABLED", numberOfOrders: i % 3 ? 1 : 2, amountSpent: { amount: "100.00", currencyCode: "CNY" } } as never);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const callsOf = (p: "meta" | "shopify", path: string) => fake.callsOf(p).filter((c) => c.path.endsWith(path)).length;

test("新客数：按 customer_date 下推，只取期间里注册的那些，一次取完、不截断（修前翻到上限也没翻到期间里）", async () => {
  clearLiveCache();
  fake.reset();
  const before = fake.callsOf("shopify").length;
  const r = await computeMetric(ctx, rt, { metric: "new_customers", period: LAST_WEEK });
  const calls = fake.callsOf("shopify").slice(before).filter((c) => /customers\(/.test(String(c.body?.query ?? "")));
  assert.equal(r.truncated, false, JSON.stringify(r.coverage));
  assert.equal(r.total.value, 30);
  assert.equal(calls.length, 1);
  assert.match(String(calls[0].body.variables.query), new RegExp(`^customer_date:>=${day(10)} customer_date:<=${day(2)}$`));
});

test("前天及以前的日子：结果缓存 15 分钟，过了普通缓存时长（这里 200 毫秒）再问同一段不再取；含今天的照旧重取", async () => {
  clearLiveCache();
  fake.reset();
  fake.honorFields.meta = true;
  const a = await computeMetric(ctx, rt, { metric: "spend", period: LAST_WEEK });
  const n1 = callsOf("meta", "/insights");
  assert.ok(n1 >= 1);
  await sleep(400);
  const b = await computeMetric(ctx, rt, { metric: "spend", period: LAST_WEEK });
  assert.equal(callsOf("meta", "/insights"), n1, "上周的数没再向平台取");
  assert.equal(b.total.value, a.total.value);
  assert.equal(b.fetchedAt, a.fetchedAt, "取数时刻照实是那次取数的时刻");
  // 含今天：照旧 200 毫秒后重取
  await computeMetric(ctx, rt, { metric: "spend", period: { from: day(2), to: today } });
  const n2 = callsOf("meta", "/insights");
  await sleep(400);
  await computeMetric(ctx, rt, { metric: "spend", period: { from: day(2), to: today } });
  assert.ok(callsOf("meta", "/insights") > n2, "含今天的照旧重取");
});
