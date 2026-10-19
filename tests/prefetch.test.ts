/**
 * 边想边取（server/engine/prefetch.ts）：脚本化的假模型（第一轮「想」一会儿再调 compute_metric）+ 假广告平台（每次调用慢一点）+ DTC 公共本体。
 *   - 推测命中：模型要的和推测的是同一个需求 → 实时取数合并进推测那次 / 命中它写进的缓存，正常取数不再调平台；数字和关掉推测时一样；
 *     kumi.run.speed 记了推测几个、命中几个、复用几次、省下多少毫秒；
 *   - 推测不命中：模型要的是别的 → 照常取，数字和关掉推测时一样；没用上的推测记为丢弃；
 *   - 平台限流：推测撞上限流就停下、这个工作空间冷却（下一次运行不推测）；模型真正的调用照常取到完整的数；
 *   - 预取下一步：快速通道的卡片出来后把下一步预取进缓存；点下一步时取数直接命中、不再调平台；
 *   - 预取只读：推测 / 预取的调用链里写动作被拒绝、平台收不到；
 *   - 跨租户 / 跨用户隔离：别的工作空间、同一工作空间的别人都不复用；
 *   - 取消：取消后台任务后不再调平台；
 *   - 关掉（KUMI_PREFETCH=off）、每次运行的上限。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
// 实时取数缓存与同查询合并打开（测试默认关掉；生产默认 120 秒）
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "120000";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, seedWorkspace, seedUser } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput, type ScriptedReply } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { recognizeLoose, type FastMetricEntry } from "../shared/fast-answer.ts";

await setupTestDb("prefetch");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Spans } = await import("../server/db/entities.ts");
const { invalidateLiveCache, liveCallCounts, withLiveOrigin, onLiveReuse } = await import("../server/ontology/live-cache.ts");
const { _prefetch, prefetchMetrics, cancelPrefetch } = await import("../server/engine/prefetch.ts");
const { metricResult } = await import("../server/ontology/tools.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { resources } = await import("../server/store.ts");
type Ctx = import("../server/store.ts").Context;
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
await addFakeIntegrations(owner, fake);
function seedData() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);
  fake.meta.campaigns.splice(0, Infinity, { id: "238500000001", name: "秋冬靴 · 再营销", status: "ACTIVE" }, { id: "238500000002", name: "乐福鞋 · 兴趣", status: "ACTIVE" });
  fake.meta.insights.splice(0, Infinity);
  fake.google.campaigns.splice(0, Infinity, { campaign: { id: "90001", name: "品牌词", status: "ENABLED" } });
  fake.google.rows.splice(0, Infinity);
  for (let n = 0; n < 60; n++) {
    const d = day(n);
    fake.meta.insights.push({ campaign_id: "238500000001", campaign_name: "秋冬靴 · 再营销", date_start: d, spend: String(100 + n), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(300 + n) }] });
    fake.meta.insights.push({ campaign_id: "238500000002", campaign_name: "乐福鞋 · 兴趣", date_start: d, spend: String(50 + (n % 7)), account_currency: "CNY", action_values: [{ action_type: "purchase", value: String(80) }] });
    fake.google.rows.push({ campaign: { id: "90001", name: "品牌词" }, segments: { date: d }, metrics: { costMicros: String((30 + n) * 1_000_000), conversionsValue: 90 }, customer: { currencyCode: "CNY" } });
  }
}
seedData();
const coreId = await publishDtcCore(owner);
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-pf", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const jsonOf = (c: string) => JSON.parse(c.slice(c.indexOf("{")));
/** 模型第一轮「想」这么久才发出调用（推测在这段时间里先取） */
const THINK_MS = 900;

beforeEach(() => {
  _prefetch.reset();
  fake.reset();
  seedData();
  invalidateLiveCache(ws);
  // 每次平台调用慢一点：推测省下的时间看得出来
  fake.delayMs.meta = 250;
});

async function ask(input: string, call: Record<string, unknown> | Record<string, unknown>[] | null, o: { keepCache?: boolean } = {}) {
  const list = call === null ? [] : Array.isArray(call) ? call : [call];
  model.setScript("kumi-pf", (i): ScriptedReply => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!list.length || i.toolResults.length) return { text: "好" };
    // periodKind 是 compute_metric 的必填声明（WP8）：按期间写（last_N_days 是 rolling，其余 calendar）
    const kind = (p: unknown) => (typeof p === "string" && /^last_\d+_days$/.test(p) ? "rolling" : "calendar");
    return { calls: list.map((args, k) => ({ id: k ? `m${k}` : "m0", name: "compute_metric", args: { periodKind: kind(args.period), ...args } })), delayMs: THINK_MS };
  });
  if (!o.keepCache) invalidateLiveCache(ws);
  const before = { ...liveCallCounts };
  const metaBefore = fake.callsOf("meta").length;
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 600));
  const detail = (await app.request(`/sessions/${sid}`)).body;
  const messages = detail.messages as any[];
  const result = messages.find((m) => m.role === "toolResult" && m.data?.toolName === "compute_metric" && m.data?.toolCallId === "m0");
  return {
    runId: r.body.runId as string,
    result: result && !result.data?.isError ? jsonOf(typeof result.content === "string" ? result.content : result.content.map((b: any) => b.text ?? "").join("")) : null,
    details: result?.data?.details,
    calls: { user: liveCallCounts.user - before.user, speculative: liveCallCounts.speculative - before.speculative, prefetch: liveCallCounts.prefetch - before.prefetch, meta: fake.callsOf("meta").length - metaBefore },
  };
}

async function speedAttrs(runId: string): Promise<Record<string, any>> {
  for (let i = 0; i < 80; i++) {
    const hit = (await repo(Spans).find({ where: { runId } })).find((s: any) => s.name === "kumi.run.speed");
    if (hit) return JSON.parse(hit.attributes);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("没有运行速度 span");
}

/** 关掉推测时同一个问题的结果（对照） */
async function baseline(input: string, call: Record<string, unknown> | Record<string, unknown>[]) {
  process.env.KUMI_PREFETCH = "off";
  try {
    return await ask(input, call);
  } finally {
    delete process.env.KUMI_PREFETCH;
  }
}

const SPEND_META_WEEK = { metric: "spend", period: "last_week", filters: { platform: "meta" } };

test("宽松识别：允许多出别的字，认排名 / 走势 / 对比意图；时间不唯一或没有指标时不推测", () => {
  const catalog: FastMetricEntry[] = [
    { name: "spend", terms: ["花费", "广告花费", "spend"], spendVerb: true, options: [{ dimension: "platform", value: "meta", label: "Meta" }, { dimension: "platform", value: "google_ads", label: "Google Ads" }] },
    { name: "platform_roas", terms: ["ROAS（平台口径）", "ROAS"] },
  ];
  const a = recognizeLoose("上周 Meta 花费怎么样？", catalog)!;
  assert.deepEqual([a.metrics, a.period, a.filter?.value, a.rank, a.trend, a.compare, a.assess], [["spend"], "last_week", "meta", false, false, false, true]);
  assert.equal(recognizeLoose("上周 Meta 花费给我报一下", catalog)!.assess, false);
  const b = recognizeLoose("上周 ROAS 最差的 3 个活动", catalog)!;
  assert.deepEqual([b.metrics, b.rank], [["platform_roas"], true]);
  assert.equal(recognizeLoose("最近 7 天每天的花费走势", catalog)!.trend, true);
  assert.equal(recognizeLoose("上个月的花费和上上个月比怎么样", catalog), null, "上上个月：时间不止一个预设能说清");
  assert.equal(recognizeLoose("今天和昨天各花了多少", catalog), null, "两个时间");
  assert.equal(recognizeLoose("今天要注意什么", catalog), null, "没有指标");
  assert.equal(recognizeLoose("上周 Meta 和 Google Ads 的花费", catalog)!.filter, undefined, "两个选项：不推测筛选");
  assert.equal(recognizeLoose("How did our spend look last week compared to before?", catalog)!.compare, true);
});

test("推测命中：模型要的就是推测的那个，取数直接复用（正常取数不再调平台），数字与关掉推测时一致，速度 span 记命中与省下的时间", async () => {
  const input = "上周 Meta 花费给我报一下";
  const base = await baseline(input, SPEND_META_WEEK);
  assert.ok(base.calls.meta > 0 && base.calls.speculative === 0, JSON.stringify(base.calls));
  const r = await ask(input, SPEND_META_WEEK);
  assert.equal(r.result.total.value, base.result.total.value, "数字一样");
  assert.deepEqual(r.result.period, base.result.period);
  assert.equal(r.details?.kind, "metric_trust", "「怎么算的」照常");
  assert.equal(r.result.dataAgeSeconds, undefined, "这次运行自己推测取的：不说成「N 秒前取的、复用之前的」，模型看到的和现取一样");
  assert.deepEqual(Object.keys(r.result).sort(), Object.keys(base.result).sort(), "结果的字段和关掉推测时一样");
  assert.ok(r.calls.speculative > 0, "推测发起了平台调用：" + JSON.stringify(r.calls));
  assert.equal(r.calls.user, 0, "模型真正的调用没有再调平台：" + JSON.stringify(r.calls));
  assert.equal(r.calls.meta, base.calls.meta, "平台调用总数没有变多");
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.specStarted, 1, JSON.stringify(attrs));
  assert.equal(attrs.specHits, 1, JSON.stringify(attrs));
  assert.equal(attrs.specHitRate, 1);
  assert.ok(attrs.liveReused >= 1 && attrs.savedMs > 0, JSON.stringify(attrs));
  const off = await speedAttrs(base.runId);
  assert.equal(off.specSkip, "off");
  assert.equal(off.specStarted, undefined);
});

test("推测不命中：模型要的是别的期间 → 照常取，数字与关掉推测时一致；没用上的推测记为丢弃", async () => {
  const input = "上周 Meta 花费怎么样？";
  const other = { metric: "spend", period: "last_month", filters: { platform: "meta" } };
  const base = await baseline(input, other);
  const r = await ask(input, other);
  assert.equal(r.result.total.value, base.result.total.value);
  assert.deepEqual(r.result.period, base.result.period);
  assert.ok(r.calls.user > 0, "模型的调用照常取：" + JSON.stringify(r.calls));
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.specStarted, 2, "「怎么样」：推测和上一期比、每天的走势 " + JSON.stringify(attrs));
  assert.equal(attrs.specHits, 0);
  assert.equal(attrs.specMisses, 1);
  assert.equal(attrs.specDiscarded, 2);
});

test("「怎么样」：推测和上一期比 + 每天的走势，模型照这样算时两个都命中、正常取数不再调平台", async () => {
  const input = "上周 Meta 花费怎么样？";
  const calls = [
    { ...SPEND_META_WEEK, compare: "previous_period" },
    { ...SPEND_META_WEEK, groupBy: ["date"], grain: "day" },
  ];
  const base = await baseline(input, calls);
  const r = await ask(input, calls);
  assert.equal(r.result.total.value, base.result.total.value);
  assert.equal(r.result.previous?.total?.value, base.result.previous?.total?.value, "上一期的数一样");
  assert.equal(r.calls.user, 0, JSON.stringify(r.calls));
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.specStarted, 2, JSON.stringify(attrs));
  assert.equal(attrs.specHits, 2, JSON.stringify(attrs));
});

test("平台限流：推测撞上限流就停下、工作空间冷却（下一次不推测）；模型真正的调用照常取到完整的数", async () => {
  const input = "上周 Meta 花费怎么样？";
  const base = await baseline(input, SPEND_META_WEEK);
  invalidateLiveCache(ws);
  // 第一次 Meta 调用（推测发起的）被限流（Meta 的 code 17）
  fake.fail.meta = { status: 400, times: 1, body: { error: { message: "User request limit reached", code: 17, type: "OAuthException" } } };
  const r = await ask(input, SPEND_META_WEEK);
  assert.equal(r.result.total.value, base.result.total.value, "限流不影响数字");
  assert.notEqual(r.result.truncated, true, "取全了");
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.prefetchStopped, "throttled", JSON.stringify(attrs));
  assert.ok(_prefetch.cooling.get(ws)! > Date.now(), "冷却中");
  const next = await ask("上周 Meta 花费怎么样？", SPEND_META_WEEK);
  assert.equal(next.calls.speculative, 0, "冷却中不推测");
  assert.equal((await speedAttrs(next.runId)).specSkip, "cooling");
});

test("预取下一步：快速通道的卡片出来后，下一步要的数在后台预取；点「按广告活动拆开」时取数直接命中、不再调平台", async () => {
  const fast = await ask("上周 Meta 花费", null);
  await _prefetch.settled();
  const attrs = await speedAttrs(fast.runId);
  assert.equal(attrs.prefetchQueued, 3, JSON.stringify(attrs));
  assert.ok(fast.calls.prefetch > 0 || liveCallCounts.prefetch > 0, "预取调了平台");
  const reuses: any[] = [];
  const off = onLiveReuse((e) => reuses.push(e));
  try {
    const click = await ask("把上周的 Meta 花费按广告活动拆开看看", { ...SPEND_META_WEEK, groupBy: ["campaign"] }, { keepCache: true });
    assert.equal(click.calls.user, 0, "点下一步：模型的调用不再调平台 " + JSON.stringify(click.calls));
    assert.equal(click.calls.meta, 0, "平台一次都没调");
    assert.ok(click.result.rows.length >= 2, JSON.stringify(click.result.rows));
    assert.ok(reuses.some((e) => e.by.runId === click.runId && e.from.kind === "prefetch" && e.via === "cache"), JSON.stringify(reuses));
    const c = await speedAttrs(click.runId);
    assert.ok(c.liveReused >= 1, JSON.stringify(c));
  } finally {
    off();
  }
});

test("预取只读：推测 / 预取的调用链里写动作被拒绝，平台收不到", async () => {
  const meta = (await resources(owner, "integration")).find((x) => x.name === "Meta Ads")!;
  const withWrite = { ...meta, data: { ...meta.data, actions: [...(meta.data.actions ?? []), { name: "pause_campaign", title: "暂停", description: "", method: "POST", path: "/238500000001", input: {}, effect: "write" }] } };
  for (const kind of ["speculative", "prefetch"] as const) {
    await assert.rejects(
      withLiveOrigin({ kind }, () => callIntegration(owner, withWrite as never, "pause_campaign", { status: "PAUSED" })),
      (e: any) => e.code === "prefetch_write_blocked" && e.status === 403,
    );
  }
  assert.equal(fake.callsOf("meta").filter((c) => c.method === "POST").length, 0, "平台没收到写请求");
});

test("跨租户、跨用户隔离：别的工作空间、同一工作空间的别人都不复用预取的结果", async () => {
  const rt = await loadRuntime(owner, { ids: [coreId] });
  await prefetchMetrics({ ctx: owner, runId: "run_iso_a", rt, args: [SPEND_META_WEEK as never] });
  await _prefetch.settled();
  const reuses: any[] = [];
  const off = onLiveReuse((e) => reuses.push(e));
  try {
    // 自己：命中
    let n = fake.callsOf("meta").length;
    await withLiveOrigin({ kind: "user", runId: "run_iso_a2" }, () => metricResult(owner, rt, SPEND_META_WEEK as never));
    assert.equal(fake.callsOf("meta").length, n, "同一个人：直接命中");
    assert.equal(reuses.length, 1);
    // 别的工作空间（同一套假平台、同样的本体）：自己取
    const b = await seedWorkspace({ workspaceId: "ws_pf_b", userId: "u_pf_b", name: "B" });
    const ctxB: Ctx = { ...b.ctx, role: "owner" };
    await addFakeIntegrations(ctxB, fake);
    await publishDtcCore(ctxB);
    const rtB = await loadRuntime(ctxB, { ids: [(await getOntology(ctxB, "core")).id] });
    n = fake.callsOf("meta").length;
    await withLiveOrigin({ kind: "user", runId: "run_iso_b" }, () => metricResult(ctxB, rtB, SPEND_META_WEEK as never));
    assert.ok(fake.callsOf("meta").length > n, "别的工作空间：自己调平台");
    // 同一工作空间的另一个人：自己取（凭据、负责人、可见范围按人算）
    await seedUser("u_pf_other");
    await repo(Memberships).insert({ workspaceId: ws, userId: "u_pf_other", role: "editor", createdAt: Date.now() } as never);
    const other: Ctx = { workspaceId: ws, userId: "u_pf_other", role: "editor" };
    n = fake.callsOf("meta").length;
    await withLiveOrigin({ kind: "user", runId: "run_iso_c" }, () => metricResult(other, rt, SPEND_META_WEEK as never));
    assert.ok(fake.callsOf("meta").length > n, "别的用户：自己调平台");
    assert.equal(reuses.length, 1, "只有同一个人复用了：" + JSON.stringify(reuses));
  } finally {
    off();
  }
});

test("取消：后台任务取消后立即停下、不再调平台", async () => {
  const rt = await loadRuntime(owner, { ids: [coreId] });
  fake.delayMs.meta = 1500;
  const started = await prefetchMetrics({ ctx: owner, runId: "run_cancel", rt, args: [{ metric: "spend", period: "last_month", filters: { platform: "meta" }, groupBy: ["date"] } as never] });
  assert.equal(started, 1);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(cancelPrefetch(ws), 1);
  const t0 = Date.now();
  await _prefetch.settled();
  assert.ok(Date.now() - t0 < 1000, "取消后很快停下");
  const n = fake.callsOf("meta").length;
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(fake.callsOf("meta").length, n, "取消后不再发新的平台调用");
  const span = (await repo(Spans).find({ where: { runId: "run_cancel" } })).find((s: any) => s.name === "kumi.prefetch");
  assert.equal(JSON.parse(span!.attributes).aborted, true);
});

test("每次运行的上限与按工作空间限流：最多推测 KUMI_PREFETCH_MAX_PER_RUN 个；每分钟超过上限不再发起", async () => {
  process.env.KUMI_PREFETCH_MAX_PER_RUN = "1";
  try {
    const r = await ask("最近 7 天每天的花费走势怎么样", { metric: "spend", period: "last_7_days", groupBy: ["date"] });
    const attrs = await speedAttrs(r.runId);
    assert.equal(attrs.specStarted, 1, JSON.stringify(attrs));
  } finally {
    delete process.env.KUMI_PREFETCH_MAX_PER_RUN;
  }
  // 预取排满了（同时 2 个、每分钟上限用完）也不挡推测：推测是用户正在等的这句话，两类分开算
  process.env.KUMI_PREFETCH_WS_PER_MIN = "2";
  try {
    _prefetch.reset();
    fake.delayMs.meta = 1500;
    const rt = await loadRuntime(owner, { ids: [coreId] });
    const queued = prefetchMetrics({ ctx: owner, runId: "run_busy", rt, args: ["last_3_days", "last_4_days", "last_5_days"].map((period) => ({ metric: "spend", period, groupBy: ["date"], filters: { platform: "meta" } }) as never) });
    await new Promise((r) => setTimeout(r, 100));
    fake.delayMs.meta = 250;
    const r = await ask("上周 Meta 花费给我报一下", SPEND_META_WEEK);
    const attrs = await speedAttrs(r.runId);
    assert.equal(attrs.specStarted, 1, "预取排满时推测照常：" + JSON.stringify(attrs));
    assert.equal(attrs.specHits, 1);
    await queued;
    await _prefetch.settled();
  } finally {
    delete process.env.KUMI_PREFETCH_WS_PER_MIN;
  }
  process.env.KUMI_PREFETCH_WS_PER_MIN = "2";
  try {
    _prefetch.reset();
    const rt = await loadRuntime(owner, { ids: [coreId] });
    const periods = ["last_3_days", "last_4_days", "last_5_days"];
    const n = await prefetchMetrics({ ctx: owner, runId: "run_rate", rt, args: periods.map((period) => ({ metric: "spend", period, filters: { platform: "meta" } }) as never) });
    assert.equal(n, 2, "第三个超过每分钟上限");
    await _prefetch.settled();
  } finally {
    delete process.env.KUMI_PREFETCH_WS_PER_MIN;
  }
});

test("按平台限流的名额：推测 / 预取最多占一半，排队时正常取数排在前面", async () => {
  const { acquirePlatform, platformGateState } = await import("../server/ontology/live-cache.ts");
  const key = "ws_gate|integ_gate";
  process.env.ONTOLOGY_LIVE_PLATFORM_CONCURRENCY = "4";
  try {
    const bg = (kind: "speculative" | "prefetch") => withLiveOrigin({ kind }, () => acquirePlatform(key));
    const b1 = (await bg("prefetch"))!;
    const b2 = (await bg("speculative"))!;
    let b3done = false;
    const b3 = bg("prefetch").then((r) => ((b3done = true), r));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(b3done, false, "后台已占 2 个（一半）：第 3 个后台排队");
    const u1 = (await acquirePlatform(key))!;
    const u2 = (await acquirePlatform(key))!;
    assert.equal(platformGateState(key).active, 4, "正常取数照样拿到剩下的名额");
    let u3done = false;
    const u3 = acquirePlatform(key).then((r) => ((u3done = true), r));
    await new Promise((r) => setTimeout(r, 20));
    b1();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(u3done, true, "空出的名额先给后来排队的正常取数");
    assert.equal(b3done, false);
    u1();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(b3done, true, "再空出来才轮到后台");
    for (const f of [b2, u2, (await u3)!, (await b3)!]) f();
    assert.equal(platformGateState(key).active, 0);
  } finally {
    delete process.env.ONTOLOGY_LIVE_PLATFORM_CONCURRENCY;
  }
});

test("同一轮的几次计算一起取（r14：「上个月转化」一轮 6 个指标一个接一个算，近 5 分钟）：第一个开算时把同轮后面的提前取上，数字和一个一个算一样", async () => {
  // 这句话认不出时间：不推测，只看同一轮的提前取数
  const input = "把这几个数一起给我";
  const calls = [
    { metric: "spend", period: "last_week", filters: { platform: "meta" } },
    { metric: "spend", period: "last_month", filters: { platform: "meta" } },
    { metric: "spend", period: "last_7_days", filters: { platform: "meta" }, groupBy: ["date"], grain: "day" },
  ];
  const { Runs } = await import("../server/db/entities.ts");
  const run = async () => {
    const starts: number[] = [];
    fake.delayFn.meta = (c) => (c.path.endsWith("/insights") && starts.push(Date.now()), 400);
    const r = await ask(input, calls);
    const sid = (await repo(Runs).findOneByOrFail({ id: r.runId })).sessionId;
    const detail = (await app.request(`/sessions/${sid}`)).body;
    const results = (detail.messages as any[])
      .filter((m) => m.role === "toolResult" && m.data?.toolName === "compute_metric")
      .map((m) => jsonOf(typeof m.content === "string" ? m.content : m.content.map((b: any) => b.text ?? "").join("")));
    return { ...r, starts, results };
  };
  process.env.KUMI_PREFETCH = "off";
  let base: Awaited<ReturnType<typeof run>>;
  try {
    base = await run();
  } finally {
    delete process.env.KUMI_PREFETCH;
  }
  const spread = (s: number[]) => Math.max(...s) - Math.min(...s);
  assert.equal(base.results.length, 3);
  assert.ok(spread(base.starts) >= 700, `关掉时一个接一个：${spread(base.starts)} 毫秒`);
  const r = await run();
  assert.ok(spread(r.starts) < 300, `三个计算同时开始取：${spread(r.starts)} 毫秒`);
  assert.equal(r.calls.meta, base.calls.meta, "平台调用总数不变（后面的调用合并进提前取的那次）");
  assert.deepEqual(r.results.map((x) => x.total), base.results.map((x) => x.total), "数字一样");
  assert.deepEqual(r.results.map((x) => x.rows.length), base.results.map((x) => x.rows.length));
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.roundPrefetch, 2, JSON.stringify(attrs));
});

test("同一轮提前取数：按查询成本限流的来源（Shopify 订单）同时最多一个——正在算的是订单数时，同轮另一个订单数不提前，Meta 的照样提前", async () => {
  const calls = [
    { metric: "orders", period: "last_week" },
    { metric: "orders", period: "last_month" },
    { metric: "spend", period: "last_week", filters: { platform: "meta" } },
  ];
  const r = await ask("把这几个数一起给我", calls);
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.roundPrefetch, 1, JSON.stringify(attrs));
});

test("同一轮提前取数：第一个指标名写错（这次报错）时，同轮后面的照样提前取", async () => {
  const calls = [
    { metric: "no_such_metric", period: "last_week" },
    { metric: "spend", period: "last_week", filters: { platform: "meta" } },
    { metric: "spend", period: "last_month", filters: { platform: "meta" } },
  ];
  const r = await ask("把这几个数一起给我", calls);
  const attrs = await speedAttrs(r.runId);
  assert.equal(attrs.roundPrefetch, 2, JSON.stringify(attrs));
});
