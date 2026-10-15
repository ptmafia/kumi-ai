/**
 * 「怎么算的」「我替你做了这些选择」（feat/trust-explain）只给界面、不改模型看到的内容：
 * 同一组工具调用（resolve_entity / compute_metric / show_card）给模型的结果文字，和改动前逐字一致。
 * 基准文件 tests/fixtures/trust/model-visible.json 是在改动前的代码上生成的（UPDATE_TRUST_GOLDEN=1 重新生成）；
 * 只把每次都会变的部分（取数时间戳、对象编号、相对日期）换成占位符再比。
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
import { startFakePlatforms, FAKE_IDS, seedDouble11 } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("trust-model-visible");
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
const { Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
const reginas = [
  { id: "9101", handle: "boots-reginapro-black", status: "ACTIVE", qty: [1000, 1000, 583] },
  { id: "9102", handle: "boots-reginapro-blackrubyred", status: "ACTIVE", qty: [600, 735, 2, 4] },
  { id: "9103", handle: "boots-reginapro-brown", status: "ACTIVE", qty: [3, 50] },
  { id: "9105", handle: "boots-reginapro-richgreygreen", status: "DRAFT", qty: [0, 0] },
];
const others = Array.from({ length: 30 }, (_, i) => ({ id: String(20000 + i), handle: `item-${i}`, title: `商品 ${i}`, status: "ACTIVE", qty: [i % 4, 3] }));
const products = [...others, ...reginas.map((r) => ({ ...r, title: REGINA }))];
fake.shopify.products.splice(0, Infinity, ...products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
fake.shopify.variants.splice(
  0,
  Infinity,
  ...products.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `${22 + i}cm`, displayName: `${p.title} - ${22 + i}cm`, sku: `${p.handle}-${i}`, price: "9900", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: p.status, productType: "ブーツ", tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
);
seedDouble11(fake);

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
await insertObject(ctx, await loadInstanceRuntime(ws), "monthly_featured", { product: `${REGINA}（ブラック、リンク名 boots-reginapro-black）`, reason: "本月主推", start_date: "2026-10-01", end_date: "2099-12-31", source: "对话录入" });

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "trust-model", contextWindow: 64000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放与库存助手", { prompt: "你是投放与库存助手", providerId: provider.id, model: "trust-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));

type Step = (prev: { id: string; content: string }[]) => { name: string; args: Record<string, unknown> };
/** 跑一轮：每步按前面的结果给出要调的工具；返回模型看到的每个工具结果文字（和 details，给功能测试用） */
async function runScript(input: string, steps: Step[]) {
  const seen: { id: string; content: string }[] = [];
  model.setScript("trust-model", (i: ScriptInput) => {
    seen.splice(0, Infinity, ...i.toolResults);
    const n = i.toolResults.length;
    if (n < steps.length) {
      const c = steps[n](i.toolResults);
      return { calls: [{ id: `c${n}`, name: c.name, args: c.args }] };
    }
    return { text: "好的" };
  });
  invalidateLiveCache(ws);
  fake.reset();
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const messages = (await app.request(`/sessions/${s.body.id}`)).body.messages as any[];
  const details = Object.fromEntries(messages.filter((m) => m.role === "toolResult").map((m) => [m.data.toolCallId, m.data.details]));
  return { seen: [...seen], details };
}

const oidOf = (prev: { content: string }[]) => jsonOf(prev[0].content).candidates[0]._oid;
const NOV = { from: "2026-11-01", to: "2026-11-11" };
const SEP = { from: "2026-09-01", to: "2026-09-30" };

/** 固定的几组调用：主推（按记录直接给出）、同名按主推记录选、没加筛选自动按主推、按天的 ROAS、相对日期 + 分组 */
const SCRIPTS: { name: string; input: string; steps: Step[] }[] = [
  {
    name: "featured-resolve-stock-card",
    input: "主推商品现在库存怎么样？",
    steps: [
      () => ({ name: "resolve_entity", args: { text: "主推商品", context: "主推商品现在库存怎么样？" } }),
      (prev) => ({ name: "compute_metric", args: { metric: "stock_units", period: SEP, filters: { product: oidOf(prev) } } }),
      () => ({ name: "show_card", args: { type: "kpi", title: "主推商品可售库存", data: { items: [{ label: "可售库存", value: { $ref: "c1#/total/value" } }] }, sources: [{ stepId: "c1" }] } }),
    ],
  },
  {
    name: "same-name-featured-pick",
    input: `主推商品「${REGINA}」现在库存怎么样？`,
    steps: [
      () => ({ name: "resolve_entity", args: { text: REGINA, type: "product", context: `主推商品「${REGINA}」现在库存怎么样？` } }),
      (prev) => ({ name: "compute_metric", args: { metric: "stock_units", period: SEP, filters: { product: oidOf(prev) } } }),
    ],
  },
  {
    name: "featured-auto",
    input: "主推商品现在缺货的有几款？",
    steps: [() => ({ name: "compute_metric", args: { metric: "out_of_stock_variants", period: SEP } })],
  },
  {
    name: "roas-by-day-chart",
    input: "双 11 期间每天的 ROAS",
    steps: [
      () => ({ name: "compute_metric", args: { metric: "platform_roas", period: NOV, groupBy: ["date"], grain: "day" } }),
      () => ({
        name: "show_card",
        args: { type: "chart", title: "双 11 每天 ROAS", data: { kind: "line", x: { key: "date", label: "日期", type: "time" }, series: [{ key: "roas", label: "ROAS" }], rows: { $ref: "c0#/rows", map: { date: "/group/date", roas: "/value" } } }, sources: [{ stepId: "c0" }] },
      }),
    ],
  },
  {
    name: "relative-period-grouped",
    input: "最近 7 天各广告活动的花费",
    steps: [() => ({ name: "compute_metric", args: { metric: "spend", period: "last_7_days", groupBy: ["campaign"] } })],
  },
];

const FIXED_DATES = new Set([SEP.from, SEP.to]);
/** 每次都会变的：取数时间、缓存年龄、对象编号、相对日期、取数时刻 */
function normalize(text: string): string {
  return text
    .replace(/"(fetchedAt|asOf|at)":\s*\d{10,}/g, '"$1":<ts>')
    .replace(/"dataAgeSeconds":\s*\d+/g, '"dataAgeSeconds":<n>')
    .replace(/\bo[a-z2-7]{20}\b/g, "<oid>")
    .replace(/\d{1,2}\/\d{1,2} \d{2}:\d{2}/g, "<when>")
    .replace(/\bontology_[0-9a-f]{32}\b/g, "<ontology>")
    .replace(/\b20\d\d-\d\d-\d\d\b/g, (d) => (FIXED_DATES.has(d) || (d >= NOV.from && d <= NOV.to) ? d : "<date>"))
    .replace(/这次的数是 \d+ 秒前取的/g, "这次的数是 <n> 秒前取的");
}

const GOLDEN = new URL("./fixtures/trust/model-visible.json", import.meta.url);

test("模型看到的工具结果文字与改动前逐字一致（resolve_entity / compute_metric / show_card）", async () => {
  const got: Record<string, string[]> = {};
  for (const s of SCRIPTS) {
    const { seen } = await runScript(s.input, s.steps);
    assert.equal(seen.length, s.steps.length, s.name);
    got[s.name] = seen.map((x) => normalize(x.content));
  }
  if (process.env.UPDATE_TRUST_GOLDEN === "1") {
    mkdirSync(new URL("./fixtures/trust/", import.meta.url), { recursive: true });
    writeFileSync(GOLDEN, JSON.stringify(got, null, 2) + "\n");
    return;
  }
  const want = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, string[]>;
  for (const name of Object.keys(want)) assert.deepEqual(got[name], want[name], name);
});
