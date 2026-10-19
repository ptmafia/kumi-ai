// r14「上个月转化怎么样」复现：模型一轮发 6 个 compute_metric（同 r14 原始参数），假平台按真实量级加延迟：
// Meta insights 带 actions / action_values 的一次 6 秒、不带的 1 秒；活动列表 1 秒；Shopify 每页 300 毫秒。
// 用法：W=<代码目录> node --import tsx /tmp/r14lat/bench.mts
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
process.env.KUMI_PREFETCH = "on";
const W = process.env.W!;
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import(W + "/tests/helpers/db.ts");
const { startApp, startScriptedModel } = await import(W + "/tests/helpers/scripted-model.ts");
const { startFakePlatforms } = await import(W + "/tests/helpers/fake-ad-platforms.ts");
const { addFakeIntegrations, publishDtcCore } = await import(W + "/tests/helpers/ontology-live.ts");
await setupTestDb("r14bench-" + process.pid);
await import(W + "/server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
const { repo } = await import(W + "/server/db/data-source.ts");
const { Memberships, Spans } = await import(W + "/server/db/entities.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
await addFakeIntegrations(owner, fake);
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity);
fake.meta.insights.splice(0, Infinity);
for (let c = 1; c <= 30; c++) fake.meta.campaigns.push({ id: `2385000${String(c).padStart(5, "0")}`, name: `活动 ${c}`, status: "ACTIVE" });
for (let n = 0; n < 75; n++)
  for (let c = 1; c <= 30; c++)
    fake.meta.insights.push({ campaign_id: `2385000${String(c).padStart(5, "0")}`, campaign_name: `活动 ${c}`, date_start: day(n), spend: String(100 + c), account_currency: "USD", actions: [{ action_type: "purchase", value: "2" }], action_values: [{ action_type: "purchase", value: String(250 + c) }] } as never);
fake.shopify.orders.splice(0, Infinity);
for (let n = 0; n < 75; n++) for (let k = 0; k < 6; k++) fake.shopify.orders.push({ id: `gid://shopify/Order/${n * 10 + k}`, name: `#${n * 10 + k}`, createdAt: day(n) + "T03:00:00Z", test: false, cancelledAt: null, displayFinancialStatus: "PAID", totalPriceSet: { shopMoney: { amount: "100.00", currencyCode: "USD" } } } as never);
fake.delayFn.meta = (c: any) => (String(c.path).endsWith("/insights") ? (/action/.test(JSON.stringify(c.query ?? {}) + String(c.path)) ? 6000 : 1000) : 1000);
fake.delayMs.shopify = 300;
await publishDtcCore(owner);
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-bench", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
const calls = ["platform_conversion_value", "platform_roas", "spend", "roas", "net_sales", "orders"].map((m, i) => ({ id: `c${i}`, name: "compute_metric", args: { metric: m, period: "last_month", periodKind: "calendar", compare: "previous_period" } }));
model.setScript("kumi-bench", (i: any) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  if (!i.toolResults.length) return { calls };
  return { text: "好" };
});
const sid = (await app.request("/sessions", "POST", {})).body.id;
const t0 = Date.now();
const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "上个月转化怎么样" });
const done = await app.waitRun(r.body.runId, undefined, 600000);
const ms = Date.now() - t0;
const spans = (await repo(Spans).find({ where: { runId: r.body.runId } })).filter((s: any) => s.name === "kumi.tool").map((s: any) => `${JSON.parse(s.attributes).tool} ${((s.endedAt - s.startedAt) / 1000).toFixed(1)}s`);
const metaCalls = fake.callsOf("meta").filter((c: any) => c.path.endsWith("/insights")).length;
const det = (await app.request(`/sessions/${sid}`)).body;
const res = (det.messages as any[]).filter((m) => m.role === "toolResult").map((m) => (typeof m.content === "string" ? m.content : m.content.map((b: any) => b.text ?? "").join("")).slice(0, 160));
console.log(JSON.stringify(res));
console.log(JSON.stringify({ W, status: done.status, totalSec: +(ms / 1000).toFixed(1), metaInsightCalls: metaCalls, shopifyCalls: fake.callsOf("shopify").length, tools: spans }));
await stopInflightRuns();
await app.close();
await model.close();
await fake.close();
await teardownTestDb();
process.exit(0);
