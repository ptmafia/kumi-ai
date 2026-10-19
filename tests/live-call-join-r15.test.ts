/**
 * 真实复测 r15（2026-10-19，演示空间）：每条测试流的第一问首字 92–187 秒。spans 拆开看，时间都丢在「到时限就中止、下一次从头再取」上：
 * - 「上个月转化」：同一次 Meta insights（带 actions / action_values，按整月汇总）第一次 60 秒到时限、中止，转化数拿到 0 条；
 *   转化价值接着从头再取，又是 60 秒到时限、0 条；单次转化成本第三次才 32 秒取到——187 秒里 120 秒白等。
 * - 首问「上周 ROAS 最差的 3 个」：推测 / 下一步预取先发了同一个取数，模型真正的调用合并进去；那次 60 秒到时限、中止，
 *   正常取数再从头取 35–58 秒，加上活动名称约 10 秒，共 92–143 秒。
 * 修法：只进引擎的取数（指标）的单次平台调用到时限时，调用方照旧先回「只取到一部分」，但调用本身不中止、接着跑完；
 * 同样的调用（同一集成、动作、参数、调用者）还在途时下一次直接等它，跑完了没人等的结果留一会儿给下一次。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS, type MetaInsight } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("live-call-join-r15");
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
const { invalidateLiveCache, clearLiveCache } = await import("../server/ontology/live-cache.ts");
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
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });

// 9 月 × 20 个活动，带 actions / action_values（重字段）
const PERIOD = { from: "2026-09-01", to: "2026-09-30" };
const insights: MetaInsight[] = [];
for (let d = PERIOD.from; d <= PERIOD.to; d = addDays(d, 1))
  for (let c = 0; c < 20; c++)
    insights.push({ campaign_id: `2385${String(c).padStart(8, "0")}`, campaign_name: `活动 ${c}`, date_start: d, date_stop: d, spend: "10.00", account_currency: "USD", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "30.00" }] } as MetaInsight);
const SPEND = 10 * insights.length;
const insightCalls = () => fake.callsOf("meta").filter((c) => c.path.endsWith("/insights")).length;
/** 第一次调用 SLOW 毫秒（比时限长），之后 FAST 毫秒 */
const TIMEOUT = 1200;
const SLOW = 2000;

beforeEach(() => {
  fake.reset();
  fake.meta.insights.splice(0, Infinity, ...insights);
  clearLiveCache();
  invalidateLiveCache(ws);
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = String(TIMEOUT);
});
after(() => {
  delete process.env.ONTOLOGY_LIVE_CACHE_TTL_MS;
  delete process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS;
});

test("到时限先回「只取到一部分」，平台调用接着跑：紧接着的同样取数等这次调用，不从头再取（复现 r15「上个月转化」60 + 60 + 32 秒）", async () => {
  fake.delayFn.meta = (c) => (c.path.endsWith("/insights") ? SLOW : 0);
  const a = await computeMetric(ctx, rt, { metric: "platform_conversions", period: PERIOD });
  assert.equal(a.truncated, true, "第一次照旧到时限先回");
  assert.equal(a.coverage?.reason, "deadline");
  const t = Date.now();
  // 转化价值和转化数共用整行取数（同一个平台调用）
  const b = await computeMetric(ctx, rt, { metric: "platform_conversion_value", period: PERIOD });
  const waited = Date.now() - t;
  assert.equal(b.truncated, false, "第二次等到了还在跑的那次调用：" + JSON.stringify(b.coverage));
  assert.equal(b.total.value, 30 * insights.length);
  assert.equal(insightCalls(), 1, "平台只收到一次调用");
  assert.ok(waited < SLOW - 300, `只等那次调用剩下的时间（${waited}ms）`);
});

test("跑完时没人在等的调用：结果留给下一次同样的调用；写操作之后不再用", async () => {
  fake.delayFn.meta = (c) => (c.path.endsWith("/insights") ? SLOW : 0);
  const a = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD });
  assert.equal(a.truncated, true);
  // 等那次调用跑完（没人在等）
  await new Promise((r) => setTimeout(r, SLOW - TIMEOUT + 400));
  fake.delayFn.meta = () => 0;
  const t = Date.now();
  const b = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD });
  assert.equal(b.truncated, false);
  assert.equal(b.total.denominator, SPEND);
  assert.equal(insightCalls(), 1, "直接用跑完的那次");
  assert.ok(Date.now() - t < 500);
  // 写操作让实时取数缓存失效：留着的调用结果也不再用
  invalidateLiveCache(ws);
  const c = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD });
  assert.equal(c.truncated, false);
  assert.equal(insightCalls(), 2, "写操作之后重新取");
});

test("等的人都取消了：调用中止，下一次重新发", async () => {
  fake.delayFn.meta = (c) => (c.path.endsWith("/insights") ? SLOW : 0);
  const ac = new AbortController();
  const p = computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, signal: ac.signal }).catch((e) => e);
  await new Promise((r) => setTimeout(r, 300));
  ac.abort(new Error("cancelled"));
  await p;
  fake.delayFn.meta = () => 0;
  const b = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD });
  assert.equal(b.truncated, false);
  assert.equal(insightCalls(), 2, "取消的那次没被接着用");
});

test("缓存关掉（ONTOLOGY_LIVE_CACHE_TTL_MS=0）时不合并调用：照旧每次都调平台", async () => {
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  fake.delayFn.meta = (c) => (c.path.endsWith("/insights") ? SLOW : 0);
  const a = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD });
  assert.equal(a.truncated, true);
  fake.delayFn.meta = () => 0;
  const b = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD });
  assert.equal(b.truncated, false);
  assert.equal(insightCalls(), 2);
});
