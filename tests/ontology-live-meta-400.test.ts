// 3008 真实 Meta 复现（fix/meta-day-400）：platform_roas 按天 7 天固定 502 live_failed（Meta HTTP 400，calls=2 rows=0）；
// 不按天 / 按活动 / 按天只取花费都 200。根因：按页数切块把「活动级 + 按天 + actions/action_values」的页大小放大到 pageMax 500，
// Meta 对这么重的请求回 400（未知错误 / 让减少数据量）或 30 秒超时，而 live 只认 subcode 1487534，直接失败。
// 修：1. 失败时记下平台的 code / subcode / message（脱敏、截断）进日志与 report.error.detail，不进给用户的正文；
//     2. 带重字段（actions / action_values）时 pageMax 降到 100（数据驱动，可配）；
//     3. Meta 400 的未知错误 / 临时不可用 / 让减少数据量、请求超时都走「页减半 → 拆日期」降级；权限 / 参数错误直接失败。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS, type FakeCall } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-live-meta-400");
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

const ws = "ws_live_meta400";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_m400", name: "Meta400" });
await addFakeIntegrations(ctx, fake, ["meta"]);
await ensureCore(ctx);
let def: OntologyDef = emptyDef();
const r0 = await applyPackFor(ctx, "meta", { settings: { meta_account_id: FAKE_IDS.metaAccount }, timezone: "Asia/Shanghai", currency: "CNY" });
def = mergeDefs(def, r0.fragment);
const cur = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(ctx, "core");
await patchOntology(ctx, "core", { settings: { values: r0.settings, timezone: "Asia/Shanghai", currency: "CNY" } as never });
const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });

// 40 个活动 × 14 天：活动 c 第 d 天花费 c + 0.25d，omni_purchase 价值 3 倍（ROAS 3）
const day = (i: number) => new Date(Date.parse("2026-10-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
const CAMPAIGNS = 40;
fake.meta.insights.splice(0, Infinity);
for (let d = 0; d < 14; d++)
  for (let c = 1; c <= CAMPAIGNS; c++)
    fake.meta.insights.push({
      campaign_id: `2385${String(c).padStart(4, "0")}`,
      campaign_name: `活动 ${c}`,
      account_id: "1001",
      date_start: day(d),
      spend: (c + 0.25 * d).toFixed(2),
      account_currency: "CNY",
      actions: [{ action_type: "omni_purchase", value: "2" }],
      action_values: [{ action_type: "omni_purchase", value: (3 * (c + 0.25 * d)).toFixed(2) }],
    } as never);
const W7 = { from: "2026-10-08", to: "2026-10-14" };
const daySpend = (d: number) => Array.from({ length: CAMPAIGNS }, (_, i) => i + 1 + 0.25 * d).reduce((a, x) => a + x, 0);

const ENV = ["ONTOLOGY_LIVE_CONCURRENCY", "ONTOLOGY_LIVE_HEAVY_PAGE_MAX", "ONTOLOGY_LIVE_SLOW_TIMEOUT_MS", "INTEGRATION_TIMEOUT_MS"];
beforeEach(() => {
  clearLiveCache();
  fake.reset();
  fake.honorFields.meta = true;
  for (const k of ENV) delete process.env[k];
  process.env.INTEGRATION_TIMEOUT_MS = "5000";
});

const insightCalls = () => fake.callsOf("meta").filter((c) => c.path.endsWith("/insights"));
const heavy = (c: FakeCall) => /(^|,)(actions|action_values)(,|$)/.test(String(c.query.fields ?? ""));
const days = (c: FakeCall) => {
  const t = JSON.parse(c.query.time_range);
  return Math.round((Date.parse(t.until) - Date.parse(t.since)) / 86_400_000) + 1;
};
const UNKNOWN = { error: { message: "An unknown error occurred", type: "OAuthException", code: 1, error_subcode: 99, is_transient: false, fbtrace_id: "AbCdEf123" } };
const REDUCE = { error: { message: "Please reduce the amount of data you're asking for, then retry your request", type: "OAuthException", code: 1, fbtrace_id: "AbCdEf124" } };

/** 参考答案：不注入任何故障时算出来的 ROAS（每天 3）与按天行数 */
async function reference() {
  return computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } });
}

test("重字段（actions / action_values）首页按 100 条取（不再放大到 500）；只取花费仍按 500", async () => {
  const out = await reference();
  assert.equal(out.truncated, false);
  assert.equal(out.rows.length, 7);
  assert.ok(out.rows.every((r) => r.value === 3));
  assert.ok(insightCalls().every((c) => heavy(c) && c.query.limit === "100"), JSON.stringify(insightCalls().map((c) => c.query.limit)));
  fake.reset();
  fake.honorFields.meta = true;
  const spend = await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } });
  assert.equal(insightCalls()[0].query.limit, "500");
  assert.equal(spend.total.value, Array.from({ length: 7 }, (_, i) => daySpend(7 + i)).reduce((a, x) => a + x, 0));
});

for (const [name, body] of [
  ["code 1 未知错误", UNKNOWN],
  ["code 1「Please reduce the amount of data」", REDUCE],
] as const)
  test(`重字段页放大到 500 时 Meta 回 400（${name}）→ 自动降到小页取完，数字与小页一致`, async () => {
    const ref = await reference();
    fake.reset();
    fake.honorFields.meta = true;
    clearLiveCache();
    process.env.ONTOLOGY_LIVE_HEAVY_PAGE_MAX = "500"; // 模拟老配置：重字段也放大到 500
    fake.fail.meta = { status: 400, body, match: (c) => c.path.endsWith("/insights") && heavy(c) && Number(c.query.limit) > 250 };
    const out = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } });
    const limits = insightCalls().map((c) => c.query.limit);
    assert.equal(limits[0], "500");
    assert.ok(limits.slice(1).every((l) => Number(l) <= 250), limits.join(","));
    assert.equal(out.truncated, false);
    assert.deepEqual(out.rows, ref.rows);
    assert.deepEqual(out.total, ref.total);
  });

test("单日以上的块回 400 未知错误 → 拆到单日再取，结果完整", async () => {
  const ref = await reference();
  fake.reset();
  fake.honorFields.meta = true;
  clearLiveCache();
  process.env.ONTOLOGY_LIVE_CONCURRENCY = "1"; // 一路取：7 天是一块，出错后才拆
  fake.fail.meta = { status: 400, body: UNKNOWN, match: (c) => c.path.endsWith("/insights") && days(c) > 1 };
  const out = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } });
  assert.equal(days(insightCalls()[0]), 7, "第一次是整段 7 天");
  assert.ok(insightCalls().some((c) => days(c) === 1));
  assert.equal(out.truncated, false);
  assert.deepEqual(out.rows, ref.rows);
});

test("请求超时（放大的页 30 秒不回）→ 按小页重取，结果完整，不等到整次时限", async () => {
  const ref = await reference();
  fake.reset();
  fake.honorFields.meta = true;
  clearLiveCache();
  process.env.ONTOLOGY_LIVE_HEAVY_PAGE_MAX = "500";
  process.env.INTEGRATION_TIMEOUT_MS = "800";
  process.env.ONTOLOGY_LIVE_SLOW_TIMEOUT_MS = "6000";
  fake.delayFn.meta = (c) => (c.path.endsWith("/insights") && Number(c.query.limit) > 250 ? 8000 : 0);
  const t0 = Date.now();
  const out = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } });
  assert.ok(Date.now() - t0 < 5_000, `${Date.now() - t0} ms`);
  assert.equal(insightCalls()[0].query.limit, "500");
  assert.ok(insightCalls().slice(1).every((c) => Number(c.query.limit) <= 250));
  assert.equal(out.truncated, false);
  assert.deepEqual(out.rows, ref.rows);
});

test("一直回未知错误：降到单日最小页仍失败就停，不无限重试；平台原文进 detail、不进给用户的正文", async () => {
  fake.fail.meta = { status: 400, body: UNKNOWN };
  const e = await computeMetric(ctx, rt, { metric: "platform_roas", period: W7, grain: "day", filters: { platform: "meta" } }).catch((x) => x);
  assert.equal(e.code, "live_failed", String(e));
  assert.ok(insightCalls().length <= 40, String(insightCalls().length));
  const err = e.details.sources[0].error;
  assert.equal(err.detail.status, 400);
  assert.equal(err.detail.code, 1);
  assert.equal(err.detail.subcode, 99);
  assert.match(err.detail.message, /unknown error/);
  assert.doesNotMatch(String(e.message), /unknown error/);
});

for (const [name, body] of [
  ["权限（code 200）", { error: { message: "(#200) Ad account owner has NOT grant ads_management or ads_read permission", type: "OAuthException", code: 200, fbtrace_id: "X1" } }],
  ["无效字段（code 100）", { error: { message: "(#100) action_valuez is not valid for fields param", type: "OAuthException", code: 100, fbtrace_id: "X2" } }],
  ["凭据（code 190）", { error: { message: "Error validating access token", type: "OAuthException", code: 190, fbtrace_id: "X3" } }],
] as const)
  test(`明确的${name}错误不降级：一次就停，记下平台的 code`, async () => {
    fake.fail.meta = { status: 400, body };
    const e = await computeMetric(ctx, rt, { metric: "spend", period: W7, grain: "day", filters: { platform: "meta" } }).catch((x) => x);
    // C 成熟连接：权限 / 凭据问题和 401 / 403 一样按「去连接」给（以前落到「返回了错误，让 Kumi 检查这个动作」）
    // 凭据失效（190）→ 去重新连接（integration_not_connected / auth_failed）；权限不足（200）→ 连接是好的、要补权限（setup_required）；参数错误（100）→ live_failed
    const want = { 190: ["integration_not_connected", "auth_failed"], 200: ["setup_required", "setup_required"], 100: ["live_failed", "platform_error"] }[body.error.code as 190 | 200 | 100];
    assert.ok(want, String(body.error.code));
    assert.equal(e.code, want[0], String(e));
    assert.equal(e.details.sources[0].error.code, want[1]);
    assert.equal(insightCalls().length, 1);
    assert.equal(e.details.sources[0].error.detail.code, body.error.code);
    assert.doesNotMatch(String(e.message), /OAuthException|#\d+/);
  });
