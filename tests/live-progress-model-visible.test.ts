/**
 * 长时间取数的分步进度（feat/live-progress）只给界面、不改模型看到的内容：
 * 同一组 compute_metric / query_objects 调用（分段取数、限流退避、数据量大拆小再取、按商品直接读库存）给模型的结果文字，
 * 以及这两个工具的描述，和改动前逐字一致。基准文件 tests/fixtures/live-progress/model-visible.json 是在改动前的代码上生成的
 * （UPDATE_PROGRESS_GOLDEN=1 重新生成）；只把每次都会变的部分（取数时间戳、对象编号、相对日期）换成占位符再比。
 * 另外核对：进度走运行事件 tool_progress（只给界面），不进模型的上下文，也不进工具结果的 details（运行结束后不留在历史里）。
 * 演示空间 v9 公共本体（tests/fixtures/ontology/demo-core-v9.json）+ 假 Shopify / Meta。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS, seedDouble11, type FakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("live-progress-model-visible");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const fake = await startFakePlatforms();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Events } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
const { eventsFlushed } = await import("../server/runtime.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
const products = [
  ...Array.from({ length: 12 }, (_, i) => ({ id: String(20000 + i), handle: `item-${i}`, title: `商品 ${i}`, status: "ACTIVE", qty: [i % 4, 3] })),
  { id: "9101", handle: "boots-reginapro-black", title: REGINA, status: "ACTIVE", qty: [1000, 1000, 583] },
];
fake.shopify.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...products.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `${22 + i}cm`, displayName: `${p.title} - ${22 + i}cm`, sku: `${p.handle}-${i}`, price: "9900", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);
seedDouble11(fake);
// 9 月每天每个活动都有花费（各活动不同，排序没有并列）：按天取 30 天会分段
const SEP_DAYS = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
for (const d of SEP_DAYS) fake.meta.campaigns.slice(0, 3).forEach((c, k) => fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: d, date_stop: d, spend: `${(k + 1) * 10}.00`, account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "30.00" }] }));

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

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "progress-model", contextWindow: 64000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放与库存助手", { prompt: "你是投放与库存助手", providerId: provider.id, model: "progress-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

type Step = (prev: { id: string; content: string }[]) => { name: string; args: Record<string, unknown> };
type Script = { name: string; input: string; steps: Step[]; setup?: (f: FakePlatforms) => void };

/** 跑一轮：返回模型看到的每个工具结果文字、最后一次请求的全部消息、工具定义，以及会话里工具结果的 details 与这次运行的事件 */
async function runScript(s: Script) {
  const seen: { id: string; content: string }[] = [];
  let lastMessages: unknown[] = [];
  let toolDefs: any[] = [];
  model.setScript("progress-model", (i: ScriptInput) => {
    seen.splice(0, Infinity, ...i.toolResults);
    lastMessages = i.messages;
    toolDefs = i.toolDefs;
    const n = i.toolResults.length;
    if (n < s.steps.length) {
      const c = s.steps[n](i.toolResults);
      return { calls: [{ id: `c${n}`, name: c.name, args: c.args }] };
    }
    return { text: "好的" };
  });
  invalidateLiveCache(ws);
  fake.reset();
  s.setup?.(fake);
  const sess = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(sess.status, 201, sess.text);
  const r = await app.request(`/sessions/${sess.body.id}/runs`, "POST", { input: s.input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  await eventsFlushed(r.body.runId);
  const messages = (await app.request(`/sessions/${sess.body.id}`)).body.messages as any[];
  const details = Object.fromEntries(messages.filter((m) => m.role === "toolResult").map((m) => [m.data.toolCallId, m.data.details]));
  const events = (await repo(Events).find({ where: { runId: r.body.runId }, order: { id: "ASC" } })).map((e: any) => ({ type: e.type as string, data: JSON.parse(e.data) }));
  return { seen: [...seen], lastMessages, toolDefs, details, events, messages };
}

const SEP = { from: "2026-09-01", to: "2026-09-30" };
const NOV = { from: "2026-11-01", to: "2026-11-11" };

const SCRIPTS: Script[] = [
  {
    // 30 天按天：分段取（并行几段）
    name: "spend-by-day-chunks",
    input: "9 月每天的花费",
    steps: [() => ({ name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: SEP, groupBy: ["date"], grain: "day" } })],
  },
  {
    // Meta 限流一次（code 17）：退避后接着取
    name: "spend-throttled",
    input: "9 月每个活动的花费",
    steps: [() => ({ name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: SEP, groupBy: ["campaign"] } })],
    setup: (f) => {
      f.fail.meta = { status: 400, times: 1, body: { error: { message: "User request limit reached", type: "OAuthException", code: 17 } }, match: (c) => c.path.includes("insights") };
    },
  },
  {
    // Meta 嫌数据量太大（1487534）：拆小了再取
    name: "spend-too-much-data",
    input: "双 11 每天的 ROAS",
    steps: [() => ({ name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV, groupBy: ["date"], grain: "day" } })],
    setup: (f) => {
      // 每次请求慢一点：拆小那一步与后面的取数隔开（进度最多每 300 毫秒推一次，同一平台只推最新的状态）
      f.delayMs.meta = 400;
      f.fail.meta = { status: 400, times: 1, body: { error: { message: "Please reduce the amount of data you're asking for, then retry your request", code: 1, error_subcode: 1487534 } }, match: (c) => c.path.includes("insights") };
    },
  },
  {
    // 明细：query_objects（实时类型，按天分段）
    name: "query-spend-rows",
    input: "列出 9 月上旬的每日花费明细",
    steps: [() => ({ name: "query_objects", args: { type: "ad_spend_daily", period: { from: "2026-09-01", to: "2026-09-10" }, limit: 20 } })],
  },
  {
    // 按商品直接读库存（Shopify get_product_inventory）
    name: "stock-direct",
    input: "boots-reginapro-black 现在库存多少",
    steps: [() => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: SEP, filters: { product_handle: "boots-reginapro-black" } } })],
  },
];

const FIXED_DATES = new Set([SEP.from, SEP.to, ...SEP_DAYS]);
/** 每次都会变的：取数时间、缓存年龄、对象编号、相对日期、取数时刻 */
function normalize(text: string): string {
  return text
    .replace(/"(fetchedAt|asOf|at)":\s*\d{10,}/g, '"$1":<ts>')
    .replace(/"dataAgeSeconds":\s*\d+/g, '"dataAgeSeconds":<n>')
    .replace(/\bo[a-z2-7]{20}\b/g, "<oid>")
    .replace(/\d{1,2}\/\d{1,2} \d{2}:\d{2}/g, "<when>")
    .replace(/\bontology_[0-9a-f]{32}\b/g, "<ontology>")
    .replace(/\b20\d\d-\d\d-\d\d\b/g, (d) => (FIXED_DATES.has(d) || (d >= NOV.from && d <= NOV.to) ? d : "<date>"))
    .replace(/这次的数是 \d+ 秒前取的/g, "这次的数是 <n> 秒前取的")
    // 按活动分组时 rows 里各行的先后本来就不固定（改动前的代码重跑两次也会不同）：相邻的结果行排一下序再比，内容仍逐字比
    .replace(/(?:^ {4}\{"group":.*\n)+/gm, (block) => block.split("\n").filter(Boolean).map((l) => l.replace(/,$/, "")).sort().join("\n") + "\n");
}

const GOLDEN = new URL("./fixtures/live-progress/model-visible.json", import.meta.url);
const results = new Map<string, Awaited<ReturnType<typeof runScript>>>();
const run = async (name: string) => {
  if (!results.has(name)) results.set(name, await runScript(SCRIPTS.find((x) => x.name === name)!));
  return results.get(name)!;
};

test("进度只给界面：模型看到的 compute_metric / query_objects 结果文字与工具描述，与改动前逐字一致", async () => {
  const got: Record<string, unknown> = {};
  let tools: Record<string, string> = {};
  for (const s of SCRIPTS) {
    const r = await run(s.name);
    assert.equal(r.seen.length, s.steps.length, s.name);
    got[s.name] = r.seen.map((x) => normalize(x.content));
    tools = Object.fromEntries(r.toolDefs.filter((d) => ["compute_metric", "query_objects"].includes(d.function?.name ?? d.name)).map((d) => [d.function?.name ?? d.name, JSON.stringify(d)]));
  }
  got.tools = tools;
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") {
    mkdirSync(new URL("./fixtures/live-progress/", import.meta.url), { recursive: true });
    writeFileSync(GOLDEN, JSON.stringify(got, null, 2) + "\n");
    return;
  }
  const want = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, unknown>;
  for (const name of Object.keys(want)) assert.deepEqual(got[name], want[name], name);
});

/** 进度事件：每次运行的 tool_progress（callId → 每次推送的条目） */
const progressOf = (events: { type: string; data: any }[]) => events.filter((e) => e.type === "tool_progress").map((e) => e.data);

test("进度不进模型上下文、不进工具结果的 details：最后一次请求的消息里没有进度，details 里没有进度条目", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  for (const s of SCRIPTS) {
    const r = await run(s.name);
    const ctxText = JSON.stringify(r.lastMessages);
    for (const word of ["tool_progress", "\"kind\":\"fetch\"", "\"kind\":\"wait\"", "\"kind\":\"split\"", "\"kind\":\"read\"", "拆小了再取", "限流，等"]) assert.ok(!ctxText.includes(word), `${s.name}：模型上下文里出现了「${word}」`);
    assert.doesNotMatch(ctxText, /已取 \d+\/\d+ 段/, s.name);
    for (const d of Object.values(r.details)) assert.ok(!JSON.stringify(d ?? null).includes("\"progress\""), `${s.name}：details 里有进度 ${JSON.stringify(d)}`);
    // 会话详情（刷新后看到的历史）里也没有进度
    assert.ok(!JSON.stringify(r.messages).includes("tool_progress"), s.name);
  }
});

test("分段取数：推送「已取 N/M 段」，最后一次是取完的那一段；推送在这一步结束之前", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  const r = await run("spend-by-day-chunks");
  const ps = progressOf(r.events);
  assert.ok(ps.length >= 1, JSON.stringify(r.events.map((e) => e.type)));
  assert.ok(ps.every((p) => p.callId === "c0"), JSON.stringify(ps));
  const last = ps.at(-1).items.find((x: any) => x.platform === "Meta");
  assert.equal(last.kind, "fetch", JSON.stringify(ps.at(-1)));
  assert.ok(last.total > 1, JSON.stringify(last));
  assert.equal(last.done, last.total, "最后一次必推：取完的那一段");
  const types = r.events.map((e) => e.type);
  const finished = types.indexOf("tool_finished");
  assert.ok(types.lastIndexOf("tool_progress") < finished, "进度在这一步结束之前");
  // 只有用户看得懂的字段：平台名、段数、等待秒数、第几次拆小、几件商品
  for (const p of ps) {
    assert.deepEqual(Object.keys(p).sort(), ["callId", "items"]);
    for (const it of p.items) for (const k of Object.keys(it)) assert.ok(["platform", "kind", "done", "total", "seconds", "attempt", "count"].includes(k), k);
  }
});

test("限流：推送「Meta 限流，等 N 秒后继续」", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  const r = await run("spend-throttled");
  const items = progressOf(r.events).flatMap((p) => p.items);
  const wait = items.find((x: any) => x.kind === "wait");
  assert.ok(wait, JSON.stringify(items));
  assert.equal(wait.platform, "Meta");
  assert.ok(wait.seconds >= 1, JSON.stringify(wait));
});

test("数据量大拆小再取：推送「拆小了再取（第 N 次）」", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  const r = await run("spend-too-much-data");
  const items = progressOf(r.events).flatMap((p) => p.items);
  const split = items.find((x: any) => x.kind === "split");
  assert.ok(split, JSON.stringify(items));
  assert.equal(split.platform, "Meta");
  assert.equal(split.attempt, 1);
});

test("query_objects 也推进度", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  const r = await run("query-spend-rows");
  const ps = progressOf(r.events);
  assert.ok(ps.length >= 1 && ps.every((p) => p.callId === "c0"), JSON.stringify(r.events.map((e) => e.type)));
});

test("按商品直接读库存：推送「从 Shopify 读 1 件商品的库存」", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  const r = await run("stock-direct");
  const items = progressOf(r.events).flatMap((p) => p.items);
  const read = items.find((x: any) => x.kind === "read");
  assert.ok(read, JSON.stringify(items));
  assert.equal(read.platform, "Shopify");
  assert.equal(read.count, 1);
});

test("取数行为不变：onProgress 每次都抛错也照常取完，行、覆盖率、调用次数与不给回调时一样", async (t) => {
  if (process.env.UPDATE_PROGRESS_GOLDEN === "1") return t.skip("生成基准");
  const { fetchLive } = await import("../server/ontology/live.ts");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const q = { range: SEP, engine: true };
  const strip = (r: Awaited<ReturnType<typeof fetchLive>>) => ({ ...r, fetchedAt: 0 });
  invalidateLiveCache(ws);
  fake.reset();
  const plain = await fetchLive(ctx, rt, "ad_spend_daily", q);
  const calls = fake.callsOf("meta").length;
  invalidateLiveCache(ws);
  fake.reset();
  let n = 0;
  const noisy = await fetchLive(ctx, rt, "ad_spend_daily", {
    ...q,
    onProgress: () => {
      n++;
      throw new Error("界面那边坏了");
    },
  });
  assert.ok(n > 0, "回调被调用过");
  assert.deepEqual(strip(noisy), strip(plain));
  assert.equal(fake.callsOf("meta").length, calls);
  assert.equal(plain.rows.length, 90);
});
