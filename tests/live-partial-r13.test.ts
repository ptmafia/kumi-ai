/**
 * 真实复测 r13（session_d08deef1…，2026-10-17）：9/29 的花费只取到 1,566.41（直读 10,361.74），ROAS 1.22（实际 1.97），
 * 却没标「只取到一部分」，后面一次计算按天缓存又返回同样的错数。根因：一块日期翻页翻到一半，平台嫌请求太重（Meta code 1
 * 「reduce the amount of data」），系统把这一块二分重取——原来那块已经取到的行被丢掉，但它们的编号还留在去重集合里，
 * 重取时这些行被当成重复跳过；拆出来的块照常翻完、标成取全，那一天就只剩后面几页的数。
 * 以下是复用的环境说明（取数正确性，真实复测 2026-10-16，演示空间 v9 本体）：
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

await setupTestDb("live-partial-r13");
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


// Meta：8 天 × 150 个活动（每天 150 行、一页 100 行；一块 8 天要翻 12 页）
const PERIOD = { from: "2026-09-25", to: "2026-10-02" };
const days: string[] = [];
for (let d = PERIOD.from; d <= PERIOD.to; d = addDays(d, 1)) days.push(d);
const insights: MetaInsight[] = [];
for (const [di, d] of days.entries())
  for (let c = 0; c < 150; c++) {
    const spend = 10 + ((di * 7 + c * 13) % 90);
    insights.push({ campaign_id: `2385${String(c).padStart(8, "0")}`, campaign_name: `活动 ${c}`, date_start: d, date_stop: d, spend: spend.toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (spend * 2).toFixed(2) }] } as MetaInsight);
  }
// 按日期、按活动排：第一页（100 行）全是第一天的
insights.sort((a, b) => (a.date_start < b.date_start ? -1 : a.date_start > b.date_start ? 1 : a.campaign_id < b.campaign_id ? -1 : 1));
fake.meta.insights.splice(0, Infinity, ...insights);
const truth = new Map<string, number>();
for (const r of insights) truth.set(r.date_start, (truth.get(r.date_start) ?? 0) + Number(r.spend));
const dayOf = (g: unknown) => String(g && typeof g === "object" ? ((g as { id?: string }).id ?? (g as { title?: string }).title) : g);
/** 翻到第二页时（带游标、日期超过 2 天）平台回「数据太多」一次：系统把这一块二分重取 */
const heavyMidway = () => {
  fake.reset();
  invalidateLiveCache(ws);
  fake.fail.meta = {
    status: 500,
    times: 1,
    body: { error: { code: 1, message: "Please reduce the amount of data you're asking for, then retry your request" } },
    match: (c) => /\/insights/.test(c.path) && !!c.query.after && (() => { const tr = JSON.parse(c.query.time_range ?? "{}"); return tr.since && tr.until && tr.since !== tr.until && addDays(tr.since, 2) <= tr.until; })(),
  };
};

test("翻页到一半被二分重取：已经取到的行不能当成重复跳过——每一天都是完整一天的真值（复现 r13 的 9/29）", async () => {
  process.env.ONTOLOGY_LIVE_CONCURRENCY = "1";
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  try {
    heavyMidway();
    // ROAS 要带转化明细（重字段）：页大小 100、不按页数放大，「数据太多」时把这一块的日期二分
    const r = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] });
    assert.ok(fake.callsOf("meta").some((c) => /\/insights/.test(c.path) && c.query.after), "要翻到第二页才复现得了");
    assert.equal(fake.fail.meta?.times, 0, "平台回过一次「数据太多」");
    const wrong = r.rows.filter((row) => row.value !== null && Math.abs((row.denominator ?? 0) - truth.get(dayOf(row.group.date))!) > 1e-6).map((row) => `${dayOf(row.group.date)}: 花费 ${row.denominator} ≠ ${truth.get(dayOf(row.group.date))}`);
    assert.deepEqual(wrong, [], "有数的每一天都要是完整一天的真值");
    assert.equal(r.rows.filter((row) => row.value !== null).length, days.length);
    assert.ok(Math.abs((r.total.denominator ?? 0) - [...truth.values()].reduce((a, b) => a + b, 0)) < 1e-6);
  } finally {
    delete process.env.ONTOLOGY_LIVE_CONCURRENCY;
  }
});

test("按天缓存只存取全的日子：二分重取之后的日子进缓存也是完整的；下一次同样的取数复用它，数字仍是真值", async () => {
  process.env.ONTOLOGY_LIVE_CONCURRENCY = "1";
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  try {
    heavyMidway();
    await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] });
    const before = fake.callsOf("meta").filter((c) => /\/insights/.test(c.path)).length;
    // 换一段期间（在前一次的日期里）：整次结果的缓存不命中，按天缓存命中
    const sub = { from: days[0], to: days[6] };
    const r = await computeMetric(ctx, rt, { metric: "platform_roas", period: sub, groupBy: ["date"] });
    assert.equal(fake.callsOf("meta").filter((c) => /\/insights/.test(c.path)).length, before, "按天缓存命中，不再取");
    for (const row of r.rows) assert.ok(Math.abs((row.denominator ?? 0) - truth.get(dayOf(row.group.date))!) < 1e-6, `${dayOf(row.group.date)}：缓存里花费 ${row.denominator}，实际 ${truth.get(dayOf(row.group.date))}`);
  } finally {
    delete process.env.ONTOLOGY_LIVE_CONCURRENCY;
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});

test("超时停在一块的中途、这块跨两天：两天都标「只取到一部分」，都不进按天缓存", async () => {
  process.env.ONTOLOGY_LIVE_CONCURRENCY = "1";
  process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = "1200";
  try {
    fake.reset();
    invalidateLiveCache(ws);
    fake.delayFn.meta = (c) => (/\/insights/.test(c.path) ? 150 : 0);
    const r = await computeMetric(ctx, rt, { metric: "platform_roas", period: PERIOD, groupBy: ["date"] });
    assert.equal(r.truncated, true);
    const partial = r.coverage?.partialDays ?? [];
    for (const row of r.rows) {
      const d = dayOf(row.group.date);
      if (row.value === null) continue;
      assert.ok(!partial.includes(d));
      assert.ok(Math.abs((row.denominator ?? 0) - truth.get(d)!) < 1e-6, `${d}：花费 ${row.denominator} 不是完整一天，却没标出来（partialDays ${partial.join(",")}）`);
    }
    // 停下的那一块跨了好几天：都不进缓存，再问一次（不慢了）取全，数字是真值
    delete process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS;
    fake.delayFn.meta = () => 0;
    const r2 = await computeMetric(ctx, rt, { metric: "platform_roas", period: { from: days[0], to: days[6] }, groupBy: ["date"] });
    assert.equal(r2.truncated, false);
    for (const row of r2.rows) assert.ok(Math.abs((row.denominator ?? 0) - truth.get(dayOf(row.group.date))!) < 1e-6, `${dayOf(row.group.date)}：${row.denominator} ≠ ${truth.get(dayOf(row.group.date))}`);
  } finally {
    delete process.env.ONTOLOGY_LIVE_CONCURRENCY;
    delete process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS;
    process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
  }
});
