// 实时取数基准（fix/stab-c1）：假平台模拟 Meta insights 每页的耗时，量常见问数的墙钟时间、平台调用次数与数字。
// 用法：node --import tsx scripts/stability/live-bench.ts [--model page|fields] [--page-ms 10000] [--light-ms 2000]
//   page：每页固定 page-ms（保守模型：耗时只和页数有关）；
//   fields：带 actions / action_values 的一页 page-ms，不带的一页 light-ms（3008 实测带 actions 一页 10–20 秒）。
// 数据：40 个 Meta 活动 × 35 天（2026-09-08 ~ 2026-10-12），每个活动每天花费 = 活动号 + 0.25×天序，购买价值 3 倍；
// 指标用平台数据包生成的公共本体（和真实工作空间同一套来源绑定），每个场景之间清掉实时结果缓存（有的话）；「第二次问」先跑一次再计时。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.KUMI_SKIP_DOTENV = "1";
// 缓存按线上默认（120 秒）；setupTestDb 在没设时会关掉它
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS ??= "120000";
import { setupTestDb, teardownTestDb, seedWorkspace } from "../../tests/helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "../../tests/helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "../../tests/helpers/ontology-live.ts";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const MODEL = arg("model", "page");
const PAGE_MS = Number(arg("page-ms", "10000"));
const LIGHT_MS = Number(arg("light-ms", "2000"));

await setupTestDb("live-bench");
await import("../../server/assets/hooks");
const fake = await startFakePlatforms();
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../../server/ontology/defs.ts");
const { publish } = await import("../../server/ontology/publish.ts");
const { loadRuntime } = await import("../../server/ontology/runtime.ts");
const { computeMetric } = await import("../../server/ontology/metrics.ts");
const { applyPackFor } = await import("../../server/ontology/packs/sources.ts");
const { mergeDefs } = await import("../../shared/ontology/merge.ts");
const { emptyDef } = await import("../../shared/ontology/types.ts");
// 基线（没有缓存的代码）没有 live-cache.ts：不清
const clearCache = await import("../../server/ontology/live-cache.ts").then((m) => m.clearLiveCache as () => void).catch(() => () => {});

const { ctx } = await seedWorkspace({ workspaceId: "ws_live_bench", userId: "u_live_bench", name: "Live bench" });
await addFakeIntegrations(ctx, fake, ["meta"]);
await ensureCore(ctx);
const SETTINGS = { meta_account_id: FAKE_IDS.metaAccount };
const r = await applyPackFor(ctx, "meta", { settings: SETTINGS, timezone: "Asia/Shanghai", currency: "CNY" });
const def = mergeDefs(emptyDef(), r.fragment);
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core");
await patchOntology(ctx, "core", { settings: { values: r.settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });

const day = (i: number) => new Date(Date.parse("2026-09-08T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
fake.meta.insights.splice(0, Infinity);
for (let d = 0; d < 35; d++)
  for (let c = 1; c <= 40; c++)
    fake.meta.insights.push({
      campaign_id: `2385${String(c).padStart(4, "0")}`,
      campaign_name: `活动 ${c}`,
      date_start: day(d),
      spend: (c + 0.25 * d).toFixed(2),
      account_currency: "CNY",
      impressions: String(1000 * c),
      clicks: String(10 * c),
      actions: [{ action_type: "omni_purchase", value: "2" }],
      action_values: [{ action_type: "omni_purchase", value: (3 * (c + 0.25 * d)).toFixed(2) }],
    } as never);
fake.honorFields.meta = true;

const heavy = (fields: unknown) => typeof fields === "string" && /(^|,)(actions|action_values)(,|$)/.test(fields);
const install = () => {
  fake.delayFn.meta = (c) => (!c.path.endsWith("/insights") ? 0 : MODEL === "fields" && !heavy(c.query.fields) ? LIGHT_MS : PAGE_MS);
};

/** warm：计时前先跑一次（「第二次问」用） */
type Case = { name: string; run: () => Promise<{ value: unknown }>; warm?: boolean };
const metric = (metricName: string, period: { from: string; to: string }, extra: Record<string, unknown> = {}) => async () => {
  const out = await computeMetric(ctx, rt, { metric: metricName, period, ...extra } as never);
  const value = out.rows.length > 1 ? { total: out.total.value, rows: out.rows.length, first: out.rows[0]?.value, last: out.rows.at(-1)?.value } : out.total.value;
  return { value: { value, truncated: out.truncated } };
};
const W7 = { from: "2026-10-06", to: "2026-10-12" };
const cases: Case[] = [
  { name: "7 天逐日花费（spend, grain=day）", run: metric("spend", W7, { grain: "day" }) },
  { name: "7 天花费合计", run: metric("spend", W7) },
  { name: "单日 10/12 花费", run: metric("spend", { from: "2026-10-12", to: "2026-10-12" }) },
  { name: "7 天 ROAS（平台口径）按活动", run: metric("platform_roas", W7, { groupBy: ["campaign"] }) },
  { name: "7 天 ROAS（平台口径）逐日", run: metric("platform_roas", W7, { grain: "day" }) },
  { name: "30 天逐日花费", run: metric("spend", { from: "2026-09-13", to: "2026-10-12" }, { grain: "day" }) },
  { name: "重复：7 天逐日花费（第二次问，只计第二次）", run: metric("spend", W7, { grain: "day" }), warm: true },
  {
    name: "并发 5 个相同查询：7 天逐日花费",
    run: async () => {
      const all = await Promise.all(Array.from({ length: 5 }, () => metric("spend", W7, { grain: "day" })()));
      return { value: all.every((x) => JSON.stringify(x.value) === JSON.stringify(all[0].value)) ? all[0].value : "不一致" };
    },
  },
];

const results: { name: string; ms: number; calls: number; maxInFlight: number; value: unknown }[] = [];
for (const c of cases) {
  clearCache();
  fake.reset();
  fake.honorFields.meta = true;
  install();
  if (c.warm) {
    await c.run();
    fake.reset();
    fake.honorFields.meta = true;
    install();
  }
  const t0 = Date.now();
  const out = await c.run();
  results.push({ name: c.name, ms: Date.now() - t0, calls: fake.callsOf("meta").filter((x) => x.path.endsWith("/insights")).length, maxInFlight: fake.maxInFlight.meta ?? 0, value: out.value });
}
console.log(JSON.stringify({ model: MODEL, pageMs: PAGE_MS, lightMs: LIGHT_MS, results }, null, 1));
await fake.close();
await teardownTestDb();
process.exit(0);
