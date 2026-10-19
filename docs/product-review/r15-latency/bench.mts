// r15 首问 / 「上个月转化」复现：假平台按 3008 真实量级加延迟（r15 spans）：
//   Meta insights 带 actions / action_values：同一查询第一次 75 秒（真实 > 60 秒，到时限被丢），之后 34 秒（真实重取 32–35 秒）；
//   不带重字段 2 秒；活动列表 10 秒（真实名称 / 补零那一步 10–12 秒）。150 个活动 × 75 天。
// SCEN=first：「上周 ROAS 最差的 3 个广告活动」走推测（模型想 3 秒再调 compute_metric，同 r15 参数）；
// SCEN=conv：「上个月转化怎么样」一轮 5 个 compute_metric（同 r15 原始参数），第二轮再算转化数 / 转化价值和上月比，第三轮出字。
// 用法：cd <代码目录> && W=$PWD SCEN=first TSX_DISABLE_CACHE=1 node --import tsx /tmp/fix-r15-latency/bench.mts
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
const W = process.env.W!;
const SCEN = process.env.SCEN ?? "first";
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import(W + "/tests/helpers/db.ts");
const { startApp, startScriptedModel } = await import(W + "/tests/helpers/scripted-model.ts");
const { startFakePlatforms } = await import(W + "/tests/helpers/fake-ad-platforms.ts");
await setupTestDb("r15bench-" + process.pid);
await import(W + "/server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
const { repo } = await import(W + "/server/db/data-source.ts");
const { Memberships, Spans } = await import(W + "/server/db/entities.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
{
  const { addResource } = await import(W + "/server/store.ts");
  const defs = fake.integrations();
  await addResource(owner, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
  await addResource(owner, "integration", defs.meta.name, { ...defs.meta.data, slug: "meta-ads-walkthrough8" }, defs.meta.secret);
}
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
const N = 150;
const cid = (c: number) => `2385000${String(c).padStart(5, "0")}`;
fake.meta.campaigns.splice(0, Infinity);
fake.meta.insights.splice(0, Infinity);
for (let c = 1; c <= N; c++) fake.meta.campaigns.push({ id: cid(c), name: `活动 ${c}`, status: c % 3 ? "ACTIVE" : "PAUSED" });
for (let n = 0; n < 75; n++)
  for (let c = 1; c <= N; c++)
    fake.meta.insights.push({ campaign_id: cid(c), campaign_name: `活动 ${c}`, date_start: day(n), spend: String(100 + c), account_currency: "USD", actions: [{ action_type: "omni_purchase", value: String(1 + (c % 4)) }], action_values: [{ action_type: "omni_purchase", value: String(((c * 37) % 400) + (n % 5)) }] } as never);
const seen = new Set<string>();
const COLD = Number(process.env.COLD_MS ?? 75_000);
const WARM = Number(process.env.WARM_MS ?? 34_000);
fake.delayFn.meta = (c: any) => {
  const path = String(c.path);
  if (!path.endsWith("/insights")) return 10_000;
  const q = { ...(c.query ?? {}) };
  delete q.after;
  delete q.limit;
  if (!/actions|action_values/.test(String(q.fields ?? ""))) return 2000;
  const k = path + JSON.stringify(q);
  if (seen.has(k)) return WARM;
  seen.add(k);
  return COLD;
};
{
  // 演示空间的公共本体（tests/fixtures/ontology/demo-core-v9.json，与 3008 演示空间同构：platform_conversions / platform_cpa 等）
  const { readFileSync } = await import("node:fs");
  const { saveDraft, getOntology, patchOntology } = await import(W + "/server/ontology/defs.ts");
  const { publish } = await import(W + "/server/ontology/publish.ts");
  const { FAKE_IDS } = await import(W + "/tests/helpers/fake-ad-platforms.ts");
  const def = JSON.parse(readFileSync(W + "/tests/fixtures/ontology/demo-core-v9.json", "utf8"));
  delete def._note;
  const cur = await getOntology(owner, "core");
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await patchOntology(owner, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "omni_purchase" }, timezone: "Asia/Shanghai", currency: "USD" } as never });
  const pub = await publish(owner, "core");
  if ((pub as any)?.ok === false) throw new Error(JSON.stringify(pub).slice(0, 400));
}
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-bench", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (p.status !== 201) throw new Error(p.text);
const kumi = (i: any) => /你是 Kumi/.test(i.system);
const cm = (id: string, args: Record<string, unknown>) => ({ id, name: "compute_metric", args: { periodKind: "calendar", ...args } });
let input: string;
if (SCEN === "first") {
  input = "上周 ROAS 最差的 3 个广告活动";
  model.setScript("kumi-bench", (i: any) => {
    if (!kumi(i)) return { text: "标题" };
    if (!i.toolResults.length) return { calls: [cm("c0", { metric: "platform_roas", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 3 })], delayMs: 3000 };
    return { text: "好", delayMs: 1500 };
  });
} else {
  input = "上个月转化怎么样";
  const r1 = [
    cm("c0", { metric: "platform_conversions", period: "last_month" }),
    cm("c1", { metric: "platform_conversion_value", period: "last_month" }),
    cm("c2", { metric: "platform_cpa", period: "last_month" }),
    cm("c3", { metric: "platform_roas", period: "last_month", compare: "previous_period" }),
    cm("c4", { metric: "spend", period: "last_month", compare: "previous_period" }),
  ];
  const r2 = [cm("d0", { metric: "platform_conversions", period: "last_month", compare: "previous_period" }), cm("d1", { metric: "platform_conversion_value", period: "last_month", compare: "previous_period" })];
  model.setScript("kumi-bench", (i: any) => {
    if (!kumi(i)) return { text: "标题" };
    if (!i.toolResults.length) return { calls: r1, delayMs: 2800 };
    if (!i.toolResults.some((t: any) => JSON.stringify(t).includes('"d0"')) && i.toolResults.length <= 5) return { calls: r2, delayMs: 1200 };
    return { text: "好", delayMs: 1700 };
  });
}
const sid = (await app.request("/sessions", "POST", {})).body.id;
const t0 = Date.now();
const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
const done = await app.waitRun(r.body.runId, undefined, 900_000);
const ms = Date.now() - t0;
const spans = (await repo(Spans).find({ where: { runId: r.body.runId } })) as any[];
const tools = spans.filter((s) => s.name === "kumi.tool").sort((a, b) => a.startedAt - b.startedAt).map((s) => `${JSON.parse(s.attributes).tool} @${((s.startedAt - t0) / 1000).toFixed(1)} +${((s.endedAt - s.startedAt) / 1000).toFixed(1)}s`);
const det = (await app.request(`/sessions/${sid}`)).body;
const res = (det.messages as any[]).filter((m) => m.role === "toolResult" && m.data?.toolName === "compute_metric").map((m) => {
  const txt = typeof m.content === "string" ? m.content : m.content.map((b: any) => b.text ?? "").join("");
  let j: any;
  try {
    j = JSON.parse(txt.slice(txt.indexOf("{")));
  } catch {
    return `${m.data.toolCallId}: ${txt.slice(0, 160)}`;
  }
  return `${m.data.toolCallId}:${j.metric?.name} truncated=${j.truncated} total=${j.total?.value ?? "-"} prev=${j.previous?.total?.value ?? "-"} rows=${j.rows?.length}`;
});
const insights = fake.callsOf("meta").filter((c: any) => c.path.endsWith("/insights")).length;
const campaigns = fake.callsOf("meta").filter((c: any) => c.path.endsWith("/campaigns")).length;
const metaLog = fake.callsOf("meta").map((c: any) => `${c.path.split("/").pop()} ${JSON.stringify({ ...c.query, fields: c.query?.fields ? String(c.query.fields).length : undefined, filtering: c.query?.filtering ? String(c.query.filtering).length : undefined })}`);
console.log(JSON.stringify({ W, SCEN, status: done.status, totalSec: +(ms / 1000).toFixed(1), insightCalls: insights, campaignCalls: campaigns, tools, res, metaLog }, null, 1));
await stopInflightRuns();
await app.close();
await model.close();
await fake.close();
await teardownTestDb();
process.exit(0);
