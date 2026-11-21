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

/** 固定的几组调用：主推（按记录直接给出）、同名按主推记录选、声明 featured 按主推、按天的 ROAS、相对日期 + 分组 */
const SCRIPTS: { name: string; input: string; steps: Step[] }[] = [
  {
    name: "featured-resolve-stock-card",
    input: "主推商品现在库存怎么样？",
    steps: [
      () => ({ name: "resolve_entity", args: { text: "主推商品", featured: true, context: "主推商品现在库存怎么样？" } }),
      (prev) => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: SEP, filters: { product: oidOf(prev) } } }),
      () => ({ name: "show_card", args: { type: "kpi", title: "主推商品可售库存", data: { items: [{ label: "可售库存", value: { $ref: "c1#/total/value" } }] }, sources: [{ stepId: "c1" }] } }),
    ],
  },
  {
    name: "same-name-featured-pick",
    input: `主推商品「${REGINA}」现在库存怎么样？`,
    steps: [
      () => ({ name: "resolve_entity", args: { text: REGINA, type: "product", featured: true, context: `主推商品「${REGINA}」现在库存怎么样？` } }),
      (prev) => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: SEP, filters: { product: oidOf(prev) } } }),
    ],
  },
  {
    name: "featured-auto",
    input: "主推商品现在缺货的有几款？",
    steps: [() => ({ name: "compute_metric", args: { metric: "out_of_stock_variants", periodKind: "calendar", period: SEP, filters: { featured: true } } })],
  },
  {
    name: "roas-by-day-chart",
    input: "双 11 期间每天的 ROAS",
    steps: [
      () => ({ name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV, groupBy: ["date"], grain: "day" } }),
      () => ({
        name: "show_card",
        args: { type: "chart", title: "双 11 每天 ROAS", data: { kind: "line", x: { key: "date", label: "日期", type: "time" }, series: [{ key: "roas", label: "ROAS" }], rows: { $ref: "c0#/rows", map: { date: "/group/date", roas: "/value" } } }, sources: [{ stepId: "c0" }] },
      }),
    ],
  },
  {
    name: "relative-period-grouped",
    input: "最近 7 天各广告活动的花费",
    steps: [() => ({ name: "compute_metric", args: { metric: "spend", periodKind: "rolling", period: "last_7_days", periodQuote: "最近 7 天", groupBy: ["campaign"] } })],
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

// ---------------------------------------------------------------- details 只给界面：怎么算的、替你做的选择
const { assumptionsOf } = await import("../shared/ontology/trust.ts");
const script = (name: string) => SCRIPTS.find((x) => x.name === name)!;

test("主推商品（按记录直接给出）：resolve_entity 的 details 写按哪条记录认的；compute_metric 的 details 写口径算法、不按日期、筛选；卡片出处带「怎么算的」", async () => {
  const s = script("featured-resolve-stock-card");
  const { seen, details } = await runScript(s.input, s.steps);
  const r = details.c0;
  assert.equal(r?.kind, "resolve_trust", JSON.stringify(r));
  assert.equal(r.featured.via, "record");
  assert.equal(r.featured.picked[0].title, REGINA);
  assert.equal(r.featured.picked[0].detail["商品链接名"], "boots-reginapro-black");
  assert.equal(r.featured.record.type, "本月主推");
  assert.equal(r.featured.record.source, "对话录入");
  const m = details.c1;
  assert.equal(m?.kind, "metric_trust", JSON.stringify(m));
  assert.equal(m.period.applies, false, "库存不按日期");
  // v9 的指标都在定义里写了时区
  assert.equal(m.period.tzSource, "metric");
  assert.equal(m.formula.kind, "agg");
  assert.equal(m.formula.agg, "sum");
  assert.equal(m.formula.measure, "可售库存");
  assert.ok(m.formula.condition, JSON.stringify(m.formula));
  assert.deepEqual(
    m.filters.map((f: any) => f.title),
    ["商品"],
  );
  const card = details.c2.card;
  const e = card.sources[0].metric.explain;
  assert.ok(e, JSON.stringify(card.sources));
  assert.equal(e.current, true);
  assert.equal(e.complete, true);
  assert.deepEqual(e.filters, [{ title: "商品", values: [`${REGINA}（boots-reginapro-black）`] }]);
  // 这一轮替用户做的选择：按主推记录认的那件（后面按它算了）
  const calls = [
    { tool: "resolve_entity", args: s.steps[0]([]).args, result: seen[0].content, details: details.c0, ok: true },
    { tool: "compute_metric", args: s.steps[1](seen).args, result: seen[1].content, details: details.c1, ok: true },
  ];
  assert.deepEqual(
    assumptionsOf(calls).map((x) => x.kind),
    ["featured"],
  );
});

test("同名几件按主推记录选了一件：details 列出其余同名的几件（可换）", async () => {
  const s = script("same-name-featured-pick");
  const { details } = await runScript(s.input, s.steps);
  const f = details.c0?.featured;
  assert.equal(f?.via, "pick", JSON.stringify(details.c0));
  assert.equal(f.picked[0].detail["商品链接名"], "boots-reginapro-black");
  assert.deepEqual(
    f.alternatives.map((x: any) => x.detail["商品链接名"]),
    ["boots-reginapro-blackrubyred", "boots-reginapro-brown", "boots-reginapro-richgreygreen"],
  );
  // 「改」的选项用的区分信息：链接名、状态、库存件数（按类型定义认出来，不靠编号）
  assert.deepEqual([f.picked[0].handle, f.picked[0].status, f.picked[0].stock], ["boots-reginapro-black", "在售", 2583]);
  assert.deepEqual(
    f.alternatives.map((x: any) => [x.handle, x.status]),
    [
      ["boots-reginapro-blackrubyred", "在售"],
      ["boots-reginapro-brown", "在售"],
      ["boots-reginapro-richgreygreen", "草稿"],
    ],
  );
});

test("compute_metric 声明 filters.featured: true：details 写按主推记录换成那件（filter）", async () => {
  const s = script("featured-auto");
  const { details } = await runScript(s.input, s.steps);
  const f = details.c0?.featured;
  assert.equal(f?.via, "filter", JSON.stringify(details.c0));
  assert.equal(f.picked[0].title, REGINA);
  assert.equal(f.record.type, "本月主推");
});

test("按天的 ROAS：比率口径（分子 ÷ 分母）、指标定义的时区；卡片出处带每天的结果行", async () => {
  const s = script("roas-by-day-chart");
  const { details } = await runScript(s.input, s.steps);
  const m = details.c0;
  assert.deepEqual(m?.formula, { kind: "ratio", numerator: "转化价值（平台自报）", denominator: "花费", money: { numerator: true, denominator: true } });
  assert.equal(m.period.applies, true);
  assert.equal(m.period.tzSource, "metric");
  const e = details.c1.card.sources[0].metric.explain;
  assert.equal(e.rowCount, 11);
  assert.equal(e.rows[0].label, "2026-11-01");
  assert.deepEqual(e.period, { from: NOV.from, to: NOV.to });
  assert.equal(e.grain, "day");
});

test("最近 7 天按活动分：替你选了时间（解析出的日期、时区）", async () => {
  const s = script("relative-period-grouped");
  const { seen, details } = await runScript(s.input, s.steps);
  const a = assumptionsOf([{ tool: "compute_metric", args: s.steps[0]([]).args, result: seen[0].content, details: details.c0, ok: true }]);
  assert.equal(a.length, 1);
  assert.equal(a[0].kind, "period");
  assert.equal(a[0].kind === "period" && a[0].timezone, "Asia/Shanghai");
});

// ---------------------------------------------------------------- 真实模型走查 10-16（fix/trust-real-1016）
test("按记录认出黑色那件后点「改」：GET /ontology/same-name 只读取到同名的其他几件（链接名、状态、件数），不含这件自己；名字为空时是空列表", async () => {
  const s = script("featured-resolve-stock-card");
  const { details } = await runScript(s.input, s.steps);
  const black = details.c0.featured.picked[0];
  assert.equal(details.c0.featured.alternatives.length, 0, "这一轮结果里没有同名几件：界面点「改」时再取");
  const r = await app.request(`/ontology/same-name/product?${new URLSearchParams({ title: black.title, oid: black.oid })}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(
    r.body.alternatives.map((x: any) => [x.handle, x.status, typeof x.stock]),
    [
      ["boots-reginapro-blackrubyred", "在售", "number"],
      ["boots-reginapro-brown", "在售", "number"],
      ["boots-reginapro-richgreygreen", "草稿", "number"],
    ],
  );
  const empty = await app.request(`/ontology/same-name/product?title=`);
  assert.deepEqual(empty.body, { alternatives: [] });
});

test("同名几件里按记录选了黑色、按它算库存出卡：「怎么算的」的范围里商品带链接名，看得出是哪件", async () => {
  const { seen, details } = await runScript(`主推商品「${REGINA}」现在库存怎么样？`, [
    () => ({ name: "resolve_entity", args: { text: REGINA, type: "product", context: `主推商品「${REGINA}」现在库存怎么样？` } }),
    (prev) => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: SEP, filters: { product: oidOf(prev) } } }),
    () => ({ name: "show_card", args: { type: "kpi", title: "主推商品可售库存", data: { items: [{ label: "可售库存", value: { $ref: "c1#/total/value" } }] }, sources: [{ stepId: "c1" }] } }),
  ]);
  assert.equal(seen.length, 3);
  assert.deepEqual(details.c2.card.sources[0].metric.explain.filters, [{ title: "商品", values: [`${REGINA}（boots-reginapro-black）`] }]);
});

test("真实复测 r2：同名的 3 个 Meta 活动按活动分组——状态、日预算单看分不开时用两者合起来区分，不露平台编号、不写「第 N 个」", async () => {
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const { computeMetric } = await import("../server/ontology/metrics.ts");
  const dup = [
    { id: "23850000000901", status: "ACTIVE", daily_budget: "300000" },
    { id: "23850000000902", status: "PAUSED", daily_budget: "300000" },
    { id: "23850000000903", status: "PAUSED", daily_budget: "500000" },
  ];
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    for (const c of dup) {
      fake.meta.campaigns.push({ id: c.id, name: "品牌词 · 同名", status: c.status, daily_budget: c.daily_budget } as never);
      fake.meta.insights.push({ campaign_id: c.id, campaign_name: "品牌词 · 同名", date_start: "2026-11-03", spend: "100", account_currency: "CNY", action_values: [{ action_type: "omni_purchase", value: "150" }] } as never);
    }
    invalidateLiveCache(ws);
    const rt = await loadRuntime(ctx, { ids: [coreId] });
    const r = await computeMetric(ctx, rt, { metric: "spend", period: NOV, groupBy: ["campaign"] });
    const titles = r.rows.map((x) => (x.group.campaign as { title: string }).title).filter((t) => t.startsWith("品牌词 · 同名"));
    assert.equal(titles.length, 3, JSON.stringify(r.rows.map((x) => x.group)));
    assert.equal(new Set(titles).size, 3);
    for (const t of titles) {
      assert.doesNotMatch(t, /\d{6,}|第 \d+ 个/, t);
      assert.match(t, /·/, t);
    }
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});

test("真实复测 r3 q7：上周、本周两列引用挂反——show_card 当场退回，写明每一列该引用哪次计算；改对后重发通过核对", async () => {
  // 模型按列的意思声明期间（上周 = c1 那次的期间、本周 = c0 那次的期间）、这一行是哪一天（语言无关设计 WP5：不再从列名「上周 / 本周」猜）
  const table = (last: string, cur: string) => (prev: { id: string; content: string }[]) => {
    const period = (id: string) => jsonOf(prev.find((x) => x.id === id)!.content).period;
    return {
      name: "show_card",
      args: {
        type: "table",
        title: "上周与本周每日花费",
        data: { columns: [{ key: "d", label: "星期", type: "text" }, { key: "last", label: "上周", type: "currency", period: period("c1") }, { key: "this", label: "本周", type: "currency", period: period("c0") }], rows: [{ d: "周一", _date: period("c1").from, last: { $ref: `${last}#/rows/0/value` }, this: { $ref: `${cur}#/rows/0/value` } }] },
        sources: [{ stepId: "c0" }, { stepId: "c1" }],
      },
    };
  };
  const { seen } = await runScript("按星期几对比上周和本周每天的花费", [
    () => ({ name: "compute_metric", args: { metric: "spend", period: "this_week", groupBy: ["date"], grain: "day" } }),
    () => ({ name: "compute_metric", args: { metric: "spend", period: "last_week", groupBy: ["date"], grain: "day" } }),
    table("c0", "c1"),
    table("c1", "c0"),
  ]);
  assert.match(seen[2].content, /Declared fields need fixing/);
  assert.match(seen[2].content, /data\.rows\[0\]\.last \(mismatch\): "上周" declares period [\d-]+\.\.[\d-]+ but row 0's \$ref c0#\/rows\/0\/value is (a value for )?[\d.-]+\. c1 is [\d.-]+ — reference that computation/);
  assert.match(seen[2].content, /data\.rows\[0\]\.this \(mismatch\): "本周" declares period [\d-]+\.\.[\d-]+ but row 0's \$ref c1#\/rows\/0\/value is (a value for )?[\d.-]+\. c0 is [\d.-]+ — reference that computation/);
  assert.match(seen[3].content, /已展示卡片「上周与本周每日花费」/);
});

// ---------------------------------------------------------------- 真实复测 r4 q4b：按颜色（每件商品）拆库存
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const ACTIVE_REGINA = ["boots-reginapro-black", "boots-reginapro-blackrubyred", "boots-reginapro-brown"];

test("真实复测 r4 q4b：按商品的链接名 / 商品编号分组（handle、product_id、「商品链接名」）——就是按「商品」分组，每件一行，同名不同色分开，不报错", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  for (const dim of ["handle", "product_id", "商品链接名", "product_handle", "product.handle"]) {
    invalidateLiveCache(ws);
    const r = await computeMetric(ctx, rt, { metric: "stock_units", period: "today", groupBy: [dim], filters: { handle: { in: [...ACTIVE_REGINA, "boots-reginapro-richgreygreen"] } } });
    assert.deepEqual(r.groupBy, ["product"], dim);
    const titles = r.rows.map((x) => String((x.group.product as { title?: string }).title));
    assert.equal(titles.length, 3, `${dim}：${titles.join(" | ")}`);
    for (const h of ACTIVE_REGINA) assert.ok(titles.some((t) => t.includes(h)), `${dim} 少了 ${h}`);
    assert.equal(r.total.value, 2583 + 1341 + 53);
  }
});

test("真实复测 r4 q4b：真不能分的维度报错时，可选维度附上业务说明（「product（商品：每个商品一行，同名的也分开）」）", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  await assert.rejects(
    () => computeMetric(ctx, rt, { metric: "stock_units", period: "today", groupBy: ["color"] }),
    (e: { message: string; params?: Record<string, string> }) => {
      const dims = String(e.params?.dims ?? "");
      assert.match(dims, /product（商品：每个商品一行，同名的也分开）/);
      assert.match(dims, /product_title（商品名称：同一个值合成一行）/);
      return true;
    },
  );
});

test("真实复测 r4 q4b：模型连续换参数试、每次都是新的报错——不算重复、不收尾，后面照常算数出卡", async () => {
  const bad = ["color", "colour", "size", "material", "style", "season"];
  const { seen } = await runScript("主推的那款 Regina Pro 短靴，各个颜色里现在库存怎么样？", [
    ...bad.map((g) => () => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", groupBy: [g] } })),
    () => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", groupBy: ["product"], filters: { handle: { in: ACTIVE_REGINA } } } }),
    () => ({ name: "show_card", args: { type: "kpi", title: "Regina Pro 各配色可售库存", data: { items: [{ label: "可售库存", value: { $ref: "c6#/total/value" } }] }, sources: [{ stepId: "c6" }] } }),
  ]);
  assert.equal(seen.length, 8, seen.map((s) => s.content.slice(0, 60)).join("\n"));
  assert.match(seen[6].content, /"total"/);
  assert.match(seen[7].content, /已展示卡片/);
});

// ---------------------------------------------------------------- 真实复测 r5 q4b：选对维度、同名合成一行、删掉数字列、正文数字的出处
test("真实复测 r5 q4b：describe_ontology 写明每个维度怎么拆（「商品」每件一行、同名的也分开；「商品名称」同名的合成一行）", async () => {
  const { seen } = await runScript("可售库存能按什么拆？", [() => ({ name: "describe_ontology", args: { metric: "stock_units" } })]);
  const v = jsonOf(seen[0].content);
  assert.equal(v.metric.dimensionGuide.product, "商品：每个商品一行，同名的也分开");
  assert.equal(v.metric.dimensionGuide.product_title, "商品名称：同一个值合成一行");
});

test("真实复测 r5 q4b：按「商品名称」分组把同名的几件合成了一行——结果里提醒改按「商品」分组逐件看", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  invalidateLiveCache(ws);
  const r = await computeMetric(ctx, rt, { metric: "stock_units", period: "today", groupBy: ["product_title"] });
  const { translate } = await import("../shared/i18n/index.ts");
  const w = r.warnings.map((x) => translate("zh", x.message, x.params)).join("\n");
  assert.match(w, /按「商品名称」分组把同名的几个商品合成了一行（1 行是这样，例如「\[Regina Pro\][^」]*」里有 3 个商品）：要逐个看（同名的不同款、各个颜色），改按「product」分组/);
  // 按商品分组：不提醒
  invalidateLiveCache(ws);
  const p = await computeMetric(ctx, rt, { metric: "stock_units", period: "today", groupBy: ["product"] });
  assert.doesNotMatch(p.warnings.map((x) => x.message).join("\n"), /合成了一行/);
});

test("真实复测 r5 q4b：卡片有没出处的数，下一张只把那一列删掉——结果里提醒问题没解决，要改成引用正确的计算", async () => {
  const { seen } = await runScript("主推的那款 Regina Pro 短靴，各个颜色里现在库存怎么样？", [
    () => ({ name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", groupBy: ["product_title"] } }),
    () => ({ name: "show_card", args: { type: "table", title: "各配色可售库存", data: { columns: [{ key: "c", label: "配色", type: "text" }, { key: "n", label: "可售库存", type: "number" }], rows: [{ c: "黑色", n: 2583 }, { c: "黑红", n: 1370 }] }, sources: [{ stepId: "c0" }] } }),
    () => ({ name: "show_card", args: { type: "table", title: "各配色库存现状", data: { columns: [{ key: "c", label: "配色", type: "text" }, { key: "t", label: "最紧尺码", type: "text" }], rows: [{ c: "黑色", t: "22cm" }, { c: "黑红", t: "23cm" }] } } }),
  ]);
  assert.match(seen[1].content, /个格子没有找到出处/);
  assert.match(seen[2].content, /上一张卡片「各配色可售库存」里没有出处的「可售库存」这次被删掉了，数字问题没有解决/);
});

test("真实复测 r5 q4b：回答里有自己加总出来、结果里找不到的数——补一轮重写（列出那几个数），重写后照结果写", async () => {
  let seenUser: string[] = [];
  let computed = "";
  model.setScript("trust-model", (i: ScriptInput) => {
    seenUser.push(i.lastUser);
    if (/cannot be found in any result fetched in this run/.test(i.lastUser)) return { text: "黑色 2,583 件，黑红 1,341 件（可售库存 · 自有口径 v1）。" };
    if (!i.toolResults.length) return { calls: [{ id: "c0", name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", groupBy: ["product"], filters: { handle: { in: ["boots-reginapro-black", "boots-reginapro-blackrubyred"] } } } }] };
    computed = i.toolResults[0].content;
    return { text: "黑色 2,583 件，黑红 1,370 件（可售库存 · 自有口径 v1）。" };
  });
  // 全量并发跑时假平台偶尔超时（取数报错时池子里没有数，本来就不判断）：取数没成功就再跑一次
  let s: any;
  for (let attempt = 0; attempt < 2; attempt++) {
    seenUser = [];
    computed = "";
    invalidateLiveCache(ws);
    s = await app.request("/sessions", "POST", { agentId: agent.id });
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "主推的那款 Regina Pro 短靴，各个颜色里现在库存怎么样？" });
    const done = await app.waitRun(r.body.runId);
    assert.equal(done.status, "completed", JSON.stringify(done));
    if (/"total"/.test(computed)) break;
  }
  assert.match(computed, /"total"/, `取数没成功：${computed.slice(0, 200)}`);
  const reminder = seenUser.find((x) => /cannot be found in any result fetched in this run/.test(x));
  assert.ok(reminder, "补了一轮重写提醒");
  assert.match(reminder!, /1,370/);
  assert.doesNotMatch(reminder!, /2,583/);
  const messages = (await app.request(`/sessions/${s.body.id}`)).body.messages as any[];
  const answer = messages.filter((m) => m.role === "assistant").map((m) => (m.data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("")).filter(Boolean).at(-1);
  assert.match(answer, /1,341/);
});

// ---------------------------------------------------------------- 真实复测 r6 q9：「主推那款每个颜色的库存加起来」
// 用户这句话没说「每个颜色 / 加起来」时（说了的见下面 r8）：照旧只给主推那件，说明里提醒同名可能还有别的几件
test("真实复测 r6 q9：resolve_entity 按主推记录（写了链接名）认出一件：说明里写同名可能还有其他颜色，问各颜色 / 加起来时先按名称找全、按商品分组", async () => {
  const { seen } = await runScript("主推那款的库存一共多少件？", [() => ({ name: "resolve_entity", args: { text: "主推商品", featured: true, context: "主推那款的库存一共多少件？" } })]);
  const note = jsonOf(seen[0].content).note as string;
  assert.match(note, /Compute with its _oid directly/);
  assert.match(note, /同名的可能还有其他几件（例如别的颜色）：用户问「每个颜色 \/ 所有颜色 \/ 每一件 \/ 加起来」时，先用 resolve_entity 按名称「\[Regina Pro\][^」]*」把同名的几件找全，再按「product」分组算/);
});

test("真实复测 r6 q9：同名几件里按主推记录选了一件（这时同名的几件都在手上）：说明里列出其余几件和它们的 _oid，问各颜色时按商品分组算合计", async () => {
  const { seen } = await runScript(`主推的「${REGINA}」还有多少件？`, [() => ({ name: "resolve_entity", args: { text: REGINA, type: "product", featured: true, context: `主推的「${REGINA}」还有多少件？` } })]);
  const v = jsonOf(seen[0].content);
  const others = (v.candidates as any[]).slice(1).filter((c) => c.exact);
  assert.ok(others.length >= 2, JSON.stringify(v.candidates.map((c: any) => c.detail)));
  assert.doesNotMatch(v.note, /同名的其他几件不算/);
  assert.match(v.note, new RegExp(`同名的还有 ${others.length} 件（`));
  for (const o of others) assert.ok(v.note.includes(o._oid), `说明里有 ${o._oid}`);
  assert.match(v.note, /按「product」分组算/);
});

test("真实复测 r6 q9：compute_metric 的说明写明按对象维度分组就是逐个颜色看，不要说本体不能按颜色拆", async () => {
  let desc = "";
  model.setScript("trust-model", (i: ScriptInput) => {
    desc = String(i.toolDefs.find((d: any) => d.function?.name === "compute_metric")?.function?.description ?? "");
    return { text: "好的" };
  });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "看看库存" });
  await app.waitRun(r.body.runId);
  assert.match(desc, /同名的不同颜色、不同款在本体里是不同的对象，按对象维度分组就是逐个颜色、逐件看，不要说本体不能按颜色拆/);
});

// ---------------------------------------------------------------- 真实复测 r7
test("真实复测 r7 q4b：计数类指标按商品分组、筛选里列明了是哪几件——范围内没有记录的那几件也给一行 0；全店分组时不补", async () => {
  const { objectId } = await import("../shared/ontology/ids.ts");
  const rt = await loadRuntime(ctx, { ids: [coreId] });
  const oids = ["boots-reginapro-black", "boots-reginapro-blackrubyred", "boots-reginapro-brown", "boots-reginapro-richgreygreen"].map((h) => objectId(ws, "product", h));
  invalidateLiveCache(ws);
  const out = await computeMetric(ctx, rt, { metric: "out_of_stock_variants", period: "today", groupBy: ["product"], filters: { product: { in: oids } } });
  const byHandle = Object.fromEntries(out.rows.map((x) => [String((x.group.product as { title: string }).title).match(/boots-[a-z-]+/)?.[0], x.value]));
  // 黑色、黑红、棕色都没有缺货款：照样各有一行 0；草稿那件的款式不算（指标只算在售的），也是 0
  assert.deepEqual(byHandle, { "boots-reginapro-black": 0, "boots-reginapro-blackrubyred": 0, "boots-reginapro-brown": 0, "boots-reginapro-richgreygreen": 0 });
  invalidateLiveCache(ws);
  const stock = await computeMetric(ctx, rt, { metric: "stock_units", period: "today", groupBy: ["product"], filters: { product: { in: oids } } });
  assert.equal(stock.rows.length, 4, "求和类同样补：草稿那件 0");
  assert.equal(stock.rows.find((x) => /richgreygreen/.test(String((x.group.product as { title: string }).title)))?.value, 0);
  // 全店分组（没有列明对象）：不给每件商品补 0 行
  invalidateLiveCache(ws);
  const all = await computeMetric(ctx, rt, { metric: "out_of_stock_variants", period: "today", groupBy: ["product"] });
  assert.ok(all.rows.every((x) => (x.value ?? 0) > 0), JSON.stringify(all.rows.map((x) => x.value)));
});

test("真实复测 r7 q7：正文数字的重写后又冒出新的找不到出处的数——再给一次重写；同样的数不再提醒", async () => {
  const seenUser: string[] = [];
  let n = 0;
  model.setScript("trust-model", (i: ScriptInput) => {
    seenUser.push(i.lastUser);
    if (/cannot be found in any result fetched in this run/.test(i.lastUser)) return { text: ++n === 1 ? "黑色 2,583 件，黑红 1,350 件（可售库存 · 自有口径 v1）。" : "黑色 2,583 件，黑红 1,341 件（可售库存 · 自有口径 v1）。" };
    if (!i.toolResults.length) return { calls: [{ id: "c0", name: "compute_metric", args: { metric: "stock_units", periodKind: "calendar", period: "today", groupBy: ["product"], filters: { handle: { in: ["boots-reginapro-black", "boots-reginapro-blackrubyred"] } } } }] };
    return { text: "黑色 2,583 件，黑红 1,370 件（可售库存 · 自有口径 v1）。" };
  });
  invalidateLiveCache(ws);
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "主推那款 Regina Pro 各个颜色现在库存多少？" });
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const reminders = seenUser.filter((x) => /cannot be found in any result fetched in this run/.test(x));
  assert.equal(reminders.length, 2, "两次重写");
  assert.match(reminders[0], /1,370/);
  assert.match(reminders[1], /1,350/);
  const messages = (await app.request(`/sessions/${s.body.id}`)).body.messages as any[];
  const answer = messages.filter((m) => m.role === "assistant").map((m) => (m.data.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("")).filter(Boolean).at(-1);
  assert.match(answer, /1,341/);
});

test("真实复测 r7 q7：本周只算到今天——说明里写后面几天「还没到」，不是没取到", async () => {
  const { seen } = await runScript("本周每天花了多少？", [() => ({ name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: "this_week", groupBy: ["date"], grain: "day" } })]);
  const v = jsonOf(seen[0].content);
  const notes = (v.answerNotes as string[]).join("\n");
  const sevenDays = Math.round((Date.parse(v.period.to) - Date.parse(v.period.from)) / 86_400_000) + 1 === 7;
  if (sevenDays) assert.doesNotMatch(notes, /haven't come yet/);
  else assert.match(notes, /This week isn't over yet: counted only up to \d+\/\d+; \d+\/\d+–\d+\/\d+ haven't come yet \(not missing\)/);
});

// ---------------------------------------------------------------- 真实复测 r8
const sameNameOids = async () => {
  const { objectId } = await import("../shared/ontology/ids.ts");
  return ["boots-reginapro-black", "boots-reginapro-blackrubyred", "boots-reginapro-brown", "boots-reginapro-richgreygreen"].map((h) => objectId(ws, "product", h));
};

test("真实复测 r8 q9：用户要各颜色合计（声明 scope: all_variants，任何语言）、resolve_entity 按主推记录认出一件——范围直接给同名的全部几件，说明写按商品分组、filters 写这几件", async () => {
  const q = "모든 색상 재고 합계 (주력 상품)";
  const { seen, details } = await runScript(q, [() => ({ name: "resolve_entity", args: { text: "주력 상품", featured: true, scope: "all_variants", context: q } })]);
  const v = jsonOf(seen[0].content);
  const oids = await sameNameOids();
  assert.deepEqual(new Set((v.candidates as any[]).map((c) => c._oid)), new Set(oids));
  assert.equal(v.scope, "same_name");
  assert.match(v.note, /the scope is all 4 items with this name/);
  assert.match(v.note, /Group by "product"/);
  for (const o of oids) assert.ok(v.note.includes(o), `说明里有 ${o}`);
  assert.match(v.note, /don't make up names/);
  assert.ok(details.c0, "details 照旧记了按哪条记录认的");
});

test("真实复测 r8 q9：按名称找同名几件、声明了各颜色合计——范围同样是全部几件；没声明 scope（只问主推那件）时不变；用户原话里的「每个颜色」不再起作用", async () => {
  const q = `stock de todos los colores del producto estrella「${REGINA}」`;
  const { seen } = await runScript(q, [() => ({ name: "resolve_entity", args: { text: REGINA, type: "product", featured: true, scope: "all_variants", context: q } })]);
  const v = jsonOf(seen[0].content);
  assert.equal(v.scope, "same_name");
  assert.match(v.note, /the scope is all 4 items with this name/);
  const plain = await runScript("主推那款每个颜色加起来一共多少件？", [() => ({ name: "resolve_entity", args: { text: "主推商品", featured: true, context: "主推那款每个颜色加起来一共多少件？" } })]);
  const pv = jsonOf(plain.seen[0].content);
  assert.equal(pv.scope, undefined);
  assert.equal(pv.candidates.length, 1);
});

test("真实复测 r8 q3b / 审计 #103：用户说「최근 30일」、模型传了换算好的具体日期并声明 periodQuote——details 记下用户原话，「我替你做了这些选择」照它写", async () => {
  const { resolvePeriod } = await import("../shared/ontology/time.ts");
  const p = resolvePeriod("last_30_days", "Asia/Shanghai");
  const q = "최근 30일 매일 ROAS는?";
  const { seen, details } = await runScript(q, [() => ({ name: "compute_metric", args: { metric: "platform_roas", period: { from: p.from, to: p.to }, periodKind: "rolling", periodQuote: "최근 30일", groupBy: ["date"], grain: "day" } })]);
  const d = details.c0;
  assert.equal(d?.period?.quote, "최근 30일", JSON.stringify(d?.period));
  const periods = assumptionsOf([{ id: "c0", tool: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: { from: p.from, to: p.to } }, result: seen[0].content, details: d, ok: true }] as never).filter((a: any) => a.kind === "period") as any[];
  assert.equal(periods.length, 1);
  assert.equal(periods[0].quote, "최근 30일");
  // 没声明用户的说法：不记
  const plain = await runScript("9 月每天的 ROAS 是多少？", [() => ({ name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: SEP, groupBy: ["date"], grain: "day" } })]);
  assert.equal(plain.details.c0?.period?.quote, undefined);
});

// ---------------------------------------------------------------- 真实复测 r9
test("真实复测 r9 q8：正文「周五 X」而 X 是周六的数——补一轮重写，提醒里写明 X 是哪天的数、周五那一行是多少", async () => {
  // 每天的花费各不相同（假平台默认每天一样）：给 11/1–11/8 每天另加一笔
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    fake.meta.campaigns.push({ id: "23850000000977", name: "按天变化", status: "ACTIVE" } as never);
    for (let d = 1; d <= 8; d++) fake.meta.insights.push({ campaign_id: "23850000000977", campaign_name: "按天变化", date_start: `2026-11-0${d}`, spend: String(100 * d + 0.25), account_currency: "CNY" } as never);
    const seenUser: string[] = [];
    let wrong = "";
    model.setScript("trust-model", (i: ScriptInput) => {
      seenUser.push(i.lastUser);
      if (/cannot be found in any result fetched in this run/.test(i.lastUser)) return { text: "好的，已按每天的结果重写。" };
      if (!i.toolResults.length) return { calls: [{ id: "c0", name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: NOV, groupBy: ["date"], grain: "day" } }] };
      const rows = jsonOf(i.toolResults[0].content).rows as { group: { date: string }; value: number }[];
      const of = (date: string) => rows.find((r) => r.group.date === date)!;
      const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      // 11/6 是周五、11/7 是周六
      wrong = fmt(of("2026-11-07").value);
      return { text: `逐日看：周五花了 ${wrong} 元，比周四的 ${fmt(of("2026-11-05").value)} 元多。` };
    });
    invalidateLiveCache(ws);
    const s = await app.request("/sessions", "POST", { agentId: agent.id });
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "双 11 前后每天的花费" });
    const done = await app.waitRun(r.body.runId);
    assert.equal(done.status, "completed", JSON.stringify(done));
    const reminder = seenUser.find((x) => /cannot be found in any result fetched in this run/.test(x));
    assert.ok(reminder, "补了一轮重写");
    assert.ok(reminder!.includes(wrong), reminder);
    assert.match(reminder!, /Some of these are paired with the wrong row: [\d,.]+ is the number for Sat 11\/7, not for the row this sentence talks about: Fri 11\/6 is [\d,.]+/);
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});

test("真实复测 r9 q8 / q10：用户说「上周和上上周」、模型传了具体日期——details 记下用户原话里说时间的字（periodQuote，任何语言）；对不上用户的话不记", async () => {
  const q = "用一张表对比：上周和上上周每天的花费";
  const wbl = { from: "2026-10-05", to: "2026-10-11" };
  const one = await runScript(q, [() => ({ name: "compute_metric", args: { metric: "spend", period: wbl, periodKind: "calendar", periodQuote: "上上周", groupBy: ["date"], grain: "day" } })]);
  assert.equal(one.details.c0?.period?.quote, "上上周", JSON.stringify(one.details.c0?.period));
  const both = await runScript(q, [() => ({ name: "compute_metric", args: { metric: "spend", period: wbl, periodKind: "calendar", periodQuote: "the last two weeks", groupBy: ["date"], grain: "day" } })]);
  assert.equal(both.details.c0?.period?.quote, undefined, "翻译 / 改写不算用户原话");
});


// ---------------------------------------------------------------- 真实复测 r10
test("真实复测 r10 q10：卡片引用的编号抄成了设置任务标题那一步——这一轮只有一次计算和列名的期间对得上，服务端自动对正，卡片核对通过、结果里写明", async () => {
  const { seen, details } = await runScript("双 11 每天花了多少，列成表", [
    () => ({ name: "set_task_title", args: { doing: "正在查每天花费", done: "查好了每天花费" } }),
    () => ({ name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: NOV, groupBy: ["date"], grain: "day" } }),
    () => ({
      name: "show_card",
      args: {
        type: "table",
        title: "双 11 每天花费",
        data: { columns: [{ key: "d", label: "日期", type: "text" }, { key: "v", label: "花费 11/1–11/11", type: "currency", period: NOV }], rows: [0, 1, 2].map((i) => ({ d: `11/${i + 1}`, v: { $ref: `c0#/rows/${i}/value` } })) },
        sources: [{ stepId: "c0" }],
      },
    }),
  ]);
  // 给模型看的说明写短编号（c0 → s1，c1 → s2，feat/card-speed）；卡片里记的是真实调用号
  assert.match(seen[2].content, /已按声明的期间自动对正：s1 → s2（「花费 11\/1–11\/11」）/);
  assert.match(seen[2].content, /数字核对：\d+ 个全部有出处/);
  const card = details.c2?.card;
  assert.deepEqual(card?.realigned?.map((r: any) => [r.from, r.to]), [["c0", "c1"]]);
  assert.ok(card.sources.some((s: any) => s.stepId === "c1"));
});

// ---------------------------------------------------------------- 真实复测 r11
test("真实复测 r11 q7：具体日期的结束日在今天之后——截到今天，结果说明写明，details 记下原本写到哪天", async () => {
  const { resolvePeriod, addDays } = await import("../shared/ontology/time.ts");
  const today = resolvePeriod("today", "Asia/Shanghai").to;
  const { seen, details } = await runScript("本周每天花了多少？", [() => ({ name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: { from: addDays(today, -2), to: addDays(today, 3) }, groupBy: ["date"], grain: "day" } })]);
  const v = jsonOf(seen[0].content);
  assert.equal(v.period.to, today);
  assert.equal(details.c0?.period?.clippedFrom, addDays(today, 3));
  assert.ok((v.answerNotes as string[]).some((n) => /the later days haven't come and have no numbers: counted only up to today/.test(n)), JSON.stringify(v.answerNotes));
});

test("真实复测 r11：「范围」里的筛选值写业务名——平台选项 meta 写成 Meta", async () => {
  const { details } = await runScript("9 月 Meta 花了多少？", [() => ({ name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: SEP, filters: { platform: "meta" } } })]);
  const f = (details.c0?.filters ?? []) as { key: string; values: string[] }[];
  const platform = f.find((x) => x.key === "platform");
  assert.ok(platform, JSON.stringify(f));
  assert.deepEqual(platform!.values, ["Meta"]);
});

// ---------------------------------------------------------------- 两期逐行对比的事实（feat/trust-period-facts）
test("两期逐行对比：出表格卡片时结果里写逐行对比的事实；正文「周一、周二、周三都低于上周」其实本周二更高——补一轮重写，提醒写明", async () => {
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    fake.meta.campaigns.push({ id: "23850000000981", name: "按天变化", status: "ACTIVE" } as never);
    // 11/2–11/4（周一到周三）与 11/9–11/11：第二段周二多花不少
    const extra: Record<string, number> = { "2026-11-02": 900, "2026-11-03": 300, "2026-11-04": 900, "2026-11-09": 100, "2026-11-10": 2000, "2026-11-11": 100 };
    for (const [d, v] of Object.entries(extra)) fake.meta.insights.push({ campaign_id: "23850000000981", campaign_name: "按天变化", date_start: d, spend: String(v), account_currency: "CNY" } as never);
    invalidateLiveCache(ws);
    const seenUser: string[] = [];
    let cardResult = "";
    model.setScript("trust-model", (i: ScriptInput) => {
      seenUser.push(i.lastUser);
      if (/contradict the card's row-by-row comparison/.test(i.lastUser)) return { text: "本周一、周三比上周低，周二比上周高。" };
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "c0", name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: { from: "2026-11-02", to: "2026-11-04" }, groupBy: ["date"], grain: "day" } }] };
      if (n === 1) return { calls: [{ id: "c1", name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: { from: "2026-11-09", to: "2026-11-11" }, groupBy: ["date"], grain: "day" } }] };
      if (n === 2)
        return {
          calls: [
            {
              id: "c2",
              name: "show_card",
              args: {
                type: "table",
                title: "上周与本周每天花费",
                data: {
                  columns: [{ key: "d", label: "星期", type: "text" }, { key: "last", label: "上周", type: "currency", period: { from: "2026-11-02", to: "2026-11-04" } }, { key: "this", label: "本周", type: "currency", period: { from: "2026-11-09", to: "2026-11-11" } }],
                  rows: ["周一", "周二", "周三"].map((d, k) => ({ d, _date: `2026-11-0${2 + k}`, last: { $ref: `c0#/rows/${k}/value` }, this: { $ref: `c1#/rows/${k}/value` } })),
                },
                sources: [{ stepId: "c0" }, { stepId: "c1" }],
              },
            },
          ],
        };
      cardResult = i.toolResults[2].content;
      return { text: "周一、周二、周三都低于上周。" };
    });
    const s = await app.request("/sessions", "POST", { agentId: agent.id });
    const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周和本周前三天每天的花费对比" });
    const done = await app.waitRun(r.body.runId);
    assert.equal(done.status, "completed", JSON.stringify(done));
    // 主语写明、按后一期比前一期（r14）
    assert.match(cardResult, /逐行对比（相差 5% 以内算持平）：「本周」比「上周」高的：周二；「本周」比「上周」低的：周一、周三/);
    const reminder = seenUser.find((x) => /contradict the card's row-by-row comparison/.test(x));
    assert.ok(reminder, "补了一轮重写");
    assert.match(reminder!, /"周一、周二、周三都低于上周" — actually: 周二 实际更高/);
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});

// ---------------------------------------------------------------- 懂你：排名默认排除没意义的样本（feat/ux-sensible-defaults）
test("懂你：ROAS 最差的 3 个——没有转化的活动不比，结果写明排除了什么、details 记下（「我替你做了这些选择」用）；sample: \"all\" 时照旧全比", async () => {
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    const add = (id: string, name: string, spend: number, value: number) => {
      fake.meta.campaigns.push({ id, name, status: "ACTIVE" } as never);
      fake.meta.insights.push({ campaign_id: id, campaign_name: name, date_start: "2026-11-03", spend: String(spend), account_currency: "CNY", action_values: value ? [{ action_type: "omni_purchase", value: String(value) }] : [] } as never);
    };
    add("23850000000991", "有转化 甲", 500, 1000);
    add("23850000000992", "有转化 乙", 400, 400);
    add("23850000000993", "有转化 丙", 300, 900);
    add("23850000000994", "没转化 丁", 600, 0);
    invalidateLiveCache(ws);
    const { seen, details } = await runScript("双 11 ROAS 最差的 3 个活动", [() => ({ name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV, groupBy: ["campaign"], order: "asc", limit: 3 } })]);
    const v = jsonOf(seen[0].content);
    const names = (v.rows as any[]).map((r) => String(r.group.campaign?.title ?? r.group.campaign));
    assert.deepEqual(names, ["有转化 乙", "有转化 甲", "有转化 丙"]);
    assert.ok(v.sample.zeroNumerator >= 1, JSON.stringify(v.sample));
    // 乔布斯评审 P0-4 / P1-6：说明只写事实和现成的一句（sample.say），不写「用户要看时…」「用 sample 重算」
    assert.ok((v.answerNotes as string[]).some((n) => /这次排名只比了 \d+ 个广告活动/.test(n) && /看 \d+ 个没有/.test(n)), JSON.stringify(v.answerNotes));
    assert.ok(!(v.answerNotes as string[]).some((n) => /用户要看|sample: "all"/.test(n)), JSON.stringify(v.answerNotes));
    const { say, ...sampleInfo } = v.sample;
    assert.match(say, /^另有 \d+ 个广告活动有花费、没有转化价值.*都没放进比较$/);
    assert.deepEqual(details.c0?.sample, sampleInfo);
    // 用户要看全部（sampleQuote 引用用户的原话，核对得上才全比）
    invalidateLiveCache(ws);
    const all = await runScript("把没有转化的也算进来", [() => ({ name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV, groupBy: ["campaign"], order: "asc", limit: 3, sample: "all", sampleQuote: "没有转化的也算进来" } })]);
    const va = jsonOf(all.seen[0].content);
    assert.equal(va.sample, undefined);
    assert.equal(va.rows[0].value, 0);
    // 普通合计（不排名）：不受影响
    invalidateLiveCache(ws);
    const plain = await runScript("双 11 各活动的 ROAS", [() => ({ name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV, groupBy: ["campaign"] } })]);
    assert.equal(jsonOf(plain.seen[0].content).sample, undefined);
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});

// 验收前真实复测 r14 P0-2：同一句「上周 ROAS 最差的 3 个广告活动」12 次里 5 次模型自己传了 sample: "all"（用户没要求），名单换成 3 个 0，
// 「我做的选择」里也没有「比哪些广告活动」。参数照 r14 原文（run_65b4cf7a… / run_36d8e645…）。
test("r14 P0-2：用户没要求时 sample: \"all\" 不生效——默认口径固定；用户原话要求（sampleQuote 核对得上）才全比，两种口径「我做的选择」都有「比哪些」", async () => {
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    // 上周只有下面这 6 个广告活动的数：双 11 的种子数据写死在 2026-11-01…11，今天往前推的「上周」碰上它们时会多出 9 个没有转化价值的活动（finally 里还原）
    fake.meta.insights.splice(0, Infinity);
    // 「上周」里的一天（今天往前 7 天总落在上一个自然周里），按本体时区
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - 7 * 86_400_000));
    const add = (id: string, name: string, spend: number, value: number) => {
      fake.meta.campaigns.push({ id, name, status: "ACTIVE" } as never);
      fake.meta.insights.push({ campaign_id: id, campaign_name: name, date_start: day, spend: String(spend), account_currency: "CNY", action_values: value ? [{ action_type: "omni_purchase", value: String(value) }] : [] } as never);
    };
    add("23850000000981", "有转化 甲", 500, 1000);
    add("23850000000982", "有转化 乙", 400, 400);
    add("23850000000983", "有转化 丙", 300, 900);
    add("23850000000984", "有转化 丁", 350, 1400);
    add("23850000000985", "没转化 戊", 600, 0);
    add("23850000000986", "没转化 己", 450, 0);
    const { assumptionsOf } = await import("../shared/ontology/trust.ts");
    const r14 = { metric: "ROAS（平台口径）", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 3, sample: "all" };
    for (const input of ["上周 ROAS 最差的 3 个广告活动", "把上周 ROAS 最差的 3 个广告活动准备暂停，先给我确认"]) {
      for (const args of [r14, { ...r14, groupBy: ["广告活动"] }, { ...r14, sampleQuote: "包括没有转化的" }]) {
        const { seen, details } = await runScript(input, [() => ({ name: "compute_metric", args })]);
        const v = jsonOf(seen[0].content);
        const names = (v.rows as any[]).map((r) => String(r.group.campaign?.title ?? r.group.campaign));
        assert.deepEqual(names, ["有转化 乙", "有转化 甲", "有转化 丙"], `${input} ${JSON.stringify(args)}：${names.join("、")}`);
        assert.equal(v.sample?.zeroNumerator, 2, JSON.stringify(v.sample));
        const a = assumptionsOf([{ id: "c0", tool: "compute_metric", args, result: seen[0].content.replace(/^\[step:[^\]]+\]\s*/, ""), details: details.c0, ok: true }]);
        assert.ok(a.some((x) => x.kind === "sample" && !(x as any).all), JSON.stringify(a));
      }
    }
    // 用户自己要求（原话核对得上）：全比，「我做的选择」照样有「比哪些」这一条，标明是全部、可一键改回
    const all = await runScript("上周 ROAS 最差的 3 个广告活动，没有转化的也要算进来", [() => ({ name: "compute_metric", args: { ...r14, sampleQuote: "没有转化的也要算进来" } })]);
    const va = jsonOf(all.seen[0].content);
    assert.equal(va.sample, undefined);
    assert.deepEqual((va.rows as any[]).slice(0, 2).map((r) => r.value), [0, 0]);
    assert.equal(all.details.c0?.sample?.all, true, JSON.stringify(all.details.c0));
    assert.equal(all.details.c0?.sample?.zeroNumerator, 2);
    const aa = assumptionsOf([{ id: "c0", tool: "compute_metric", args: r14, result: all.seen[0].content.replace(/^\[step:[^\]]+\]\s*/, ""), details: all.details.c0, ok: true }]);
    assert.ok(aa.some((x) => x.kind === "sample" && (x as any).all === true), JSON.stringify(aa));
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});

test("懂你：排除了没有转化的活动——不按回答的字眼强制重写（WP15：中英日以外的回答必被误判）；排除说明由「我替你做了这些选择」常显", async () => {
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    const add = (id: string, name: string, spend: number, value: number) => {
      fake.meta.campaigns.push({ id, name, status: "ACTIVE" } as never);
      fake.meta.insights.push({ campaign_id: id, campaign_name: name, date_start: "2026-11-03", spend: String(spend), account_currency: "CNY", action_values: value ? [{ action_type: "omni_purchase", value: String(value) }] : [] } as never);
    };
    add("23850000000991", "有转化 甲", 500, 1000);
    add("23850000000992", "有转化 乙", 400, 400);
    add("23850000000993", "有转化 丙", 300, 900);
    const run = async (answer: string) => {
      const seenUser: string[] = [];
      model.setScript("trust-model", (i: ScriptInput) => {
        seenUser.push(i.lastUser);
        if (/this ranking compared only meaningful/.test(i.lastUser)) return { text: "最差的是有转化 乙（另有几个活动花了钱、没有转化，没放进比较）。" };
        if (!i.toolResults.length) return { calls: [{ id: "c0", name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV, groupBy: ["campaign"], order: "asc", limit: 3 } }] };
        return { text: answer };
      });
      invalidateLiveCache(ws);
      const s = await app.request("/sessions", "POST", { agentId: agent.id });
      const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "双 11 ROAS 最差的 3 个活动" });
      const done = await app.waitRun(r.body.runId);
      assert.equal(done.status, "completed", JSON.stringify(done));
      return seenUser.find((x) => /this ranking compared only meaningful/.test(x));
    };
    assert.equal(await run("最差的 3 个是有转化 乙、有转化 甲、有转化 丙。"), undefined, "没提排除也不补重写");
    assert.equal(await run("Los 3 peores son Con conversión B, A y C."), undefined, "西语回答不被强制重写");
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});

// r15 修复后复测 p7-zero：点「看 44 个没有转化价值的广告活动」后，模型用 sample: "all" + limit 100 按值从高到低取，没有转化价值的排在最后、
// 几乎都被截掉；再拿另一次花费排名拼卡，花费列大多是「—」。结果里写明还有几个没列出来、怎么一次取到它们（升序 + limit = 个数，花费就是分母）
test("r15-5：sample: \"all\" 从高到低取、没有转化价值的被 limit 截掉 → 说明写明还差几个、按升序 limit N 取；升序取到它们时花费是每行的分母", async () => {
  const saved = { campaigns: [...fake.meta.campaigns], insights: [...fake.meta.insights] };
  try {
    // 上周只有下面这 6 个广告活动的数（同 r14 P0-2：双 11 种子数据的日期写死，碰上「上周」会多出没有转化价值的活动；finally 里还原）
    fake.meta.insights.splice(0, Infinity);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - 7 * 86_400_000));
    const add = (id: string, name: string, spend: number, value: number) => {
      fake.meta.campaigns.push({ id, name, status: "ACTIVE" } as never);
      fake.meta.insights.push({ campaign_id: id, campaign_name: name, date_start: day, spend: String(spend), account_currency: "CNY", action_values: value ? [{ action_type: "omni_purchase", value: String(value) }] : [] } as never);
    };
    add("23850000000971", "有转化 甲", 500, 1000);
    add("23850000000972", "有转化 乙", 400, 400);
    add("23850000000973", "有转化 丙", 300, 900);
    add("23850000000974", "有转化 丁", 350, 1400);
    add("23850000000975", "没转化 戊", 600, 0);
    add("23850000000976", "没转化 己", 450, 0);
    invalidateLiveCache(ws);
    const input = "把刚才排名时没比的、没有转化价值的 2 个广告活动列出来";
    // r15 原文的参数形状：sample all + sampleQuote 写整句 + limit（不写 order，按值从高到低）
    const r15 = { metric: "ROAS（平台口径）", period: "last_week", groupBy: ["campaign"], sample: "all", sampleQuote: input, limit: 3 };
    const desc = jsonOf((await runScript(input, [() => ({ name: "compute_metric", args: r15 })])).seen[0].content);
    assert.ok(!(desc.rows as any[]).some((r) => r.numerator === 0), "从高到低的前 3 个里没有它们");
    const note = (desc.answerNotes as string[]).find((n) => /have 花费 but no 转化价值/.test(n));
    assert.ok(note, JSON.stringify(desc.answerNotes));
    assert.match(note!, /^2 广告活动/);
    assert.match(note!, /order "asc" and limit 2/);
    invalidateLiveCache(ws);
    const asc = jsonOf((await runScript(input, [() => ({ name: "compute_metric", args: { ...r15, order: "asc", limit: 2 } })])).seen[0].content);
    assert.deepEqual((asc.rows as any[]).map((r) => [String(r.group.campaign?.title), r.numerator, r.denominator]).sort(), [["没转化 己", 0, 450], ["没转化 戊", 0, 600]]);
    assert.ok(!(asc.answerNotes as string[]).some((n) => /have 花费 but no/.test(n)), "都列出来了就不再提");
  } finally {
    fake.meta.campaigns.splice(0, Infinity, ...saved.campaigns);
    fake.meta.insights.splice(0, Infinity, ...saved.insights);
    invalidateLiveCache(ws);
  }
});
