/**
 * 背景信息与库存（feat/ctx-inventory）：脚本化模型 + 假 Meta / Shopify / 表格与文档服务，Kumi 默认会话。
 * - 新加一类（内置模板与自定义的「竞品价格」）→ 确认卡是本体变更清单 → 确认即生效；
 * - 对话录入（确认卡列出每一条）、上传表格（没映射来源列时记文件名）、从表格 / 文档同步（替换上次同一来源的）；
 * - find_context 按时间 + 关联 + 来源找条目，活动展开成主推商品（落地页 / 对照表），附带库存、目标达成与策略；
 * - compute_metric 按活动看时附带主推商品缺货；暂停活动的确认卡提醒对应商品缺货；
 * - 自动规则 stock() <= 0：确认卡列出现在已经符合的活动，之后另一件商品卖空，立刻检查就提醒那个活动。
 * sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "3000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ctx-context");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
await import("../server/ontology/jobs.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();

// 表格与文档服务（Google Sheets values.get、Notion 页面块的最小形状）
const sheet = { values: [["竞品", "动态", "日期", "涉及商品 / 品类", "价格"], ["B 品牌", "风衣直降到 599", "2026-11-08", "风衣", "599"], ["C 品牌", "亚麻衬衫买一送一", "2026-11-09", "亚麻衬衫", ""]] as unknown[][] };
const docs = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url?.startsWith("/sheets/spreadsheets/s1/values/")) return void res.end(JSON.stringify({ range: "竞品!A1:E3", majorDimension: "ROWS", values: sheet.values }));
  if (req.url?.startsWith("/notion/blocks/p1/children"))
    return void res.end(
      JSON.stringify({
        object: "list",
        results: [
          { type: "heading_1", heading_1: { rich_text: [{ type: "text", text: { content: "2026 Q4 渠道策略" }, plain_text: "2026 Q4 渠道策略" }] } },
          { type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: "拉新优先；Meta 花费占比不超过 60%。" }, plain_text: "拉新优先；Meta 花费占比不超过 60%。" }] } },
        ],
      }),
    );
  res.statusCode = 404;
  res.end("{}");
});
await new Promise<void>((r) => docs.listen(0, "127.0.0.1", r));
const docsUrl = "http://127.0.0.1:" + (docs.address() as { port: number }).port;

after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  docs.closeAllConnections();
  await new Promise<void>((r) => docs.close(() => r()));
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoObjects, OntoRules, OntoRuleRuns } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { saveDraft, getOntology, patchOntology, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { templateCore, templateOf } = await import("../server/ontology/templates/index.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { findContext } = await import("../server/ontology/context/retrieve.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const sched = await import("../server/engine/scheduler.ts");
const R = await import("../server/ontology/rules.ts");
const { STANDARD_WRITE_ACTIONS } = await import("../shared/ontology/standard-actions.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };

// ---------------------------------------------------------------- 假平台的数据

seedDouble11(fake);
const LINK: Record<string, string> = { m1: "https://shop.example.com/products/linen-shirt?utm_campaign=d11", m2: "https://shop.example.com/products/wool-scarf", m3: "https://shop.example.com/pages/d11" };
for (const c of fake.meta.campaigns) {
  const k = Object.keys(LINK).find((x) => metaCampaignId(x) === c.id);
  Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: "50000", ...(k ? { ads: { data: [{ id: `${c.id}9`, creative: { url_tags: "utm_source=facebook", object_story_spec: { link_data: { link: LINK[k] } } } }] } } : {}) });
}
const PRODUCTS = [
  { id: "8001", handle: "linen-shirt", title: "亚麻衬衫", type: "衬衫", qty: [0, 0] },
  { id: "8002", handle: "wool-scarf", title: "羊毛围巾", type: "配饰", qty: [42] },
  { id: "8003", handle: "silk-dress", title: "真丝连衣裙", type: "连衣裙", qty: [2, 1] },
];
function seedShop() {
  fake.shopify.products.splice(0, Infinity, ...PRODUCTS.map((p) => ({ id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: p.type, vendor: "K", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", totalInventory: p.qty.reduce((a, b) => a + b, 0) })));
  fake.shopify.variants.splice(
    0,
    Infinity,
    ...PRODUCTS.flatMap((p) => p.qty.map((q, i) => ({ id: `gid://shopify/ProductVariant/${p.id}${i}`, legacyResourceId: `${p.id}${i}`, title: `款${i}`, displayName: `${p.title} - 款${i}`, sku: null, price: "100.00", availableForSale: q > 0, inventoryQuantity: q, product: { id: `gid://shopify/Product/${p.id}`, legacyResourceId: p.id, title: p.title, handle: p.handle, status: "ACTIVE", productType: p.type, tracksInventory: true, onlineStoreUrl: null, featuredMedia: null } }))),
  );
}
seedShop();

// 集成：Meta（带标准写动作）、Shopify、表格、文档
const defs = fake.integrations();
const writes = STANDARD_WRITE_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(ctx, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes] }, defs.meta.secret);
await addResource(ctx, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
const plain = (slug: string, base: string, actions: unknown[]) => ({ slug, description: "测试", baseUrl: docsUrl + base, auth: { type: "none" }, credentialScope: "workspace", headers: {}, actions, status: "ready" });
const sheetsInt = await addResource(ctx, "integration", "Google Sheets", plain("google-sheets", "/sheets", [{ name: "get_values", title: "读取区域", description: "", method: "GET", path: "/spreadsheets/{spreadsheet_id}/values/{range}", input: { type: "object", properties: { spreadsheet_id: { type: "string" }, range: { type: "string" } }, required: ["spreadsheet_id", "range"] }, effect: "read" }]));
const notionInt = await addResource(ctx, "integration", "Notion", plain("notion", "/notion", [{ name: "get_page_blocks", title: "读页面内容", description: "", method: "GET", path: "/blocks/{page_id}/children", input: { type: "object", properties: { page_id: { type: "string" } }, required: ["page_id"] }, effect: "read" }]));

// 公共本体：DTC 模板（Meta + Shopify，含商品、款式、活动落地页）
{
  const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  await patchOntology(ctx, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY", shopify_low_stock_threshold: "5" }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
}
const coreId = (await getOntology(ctx, "core")).id;
const oidOf = (k: string) => objectId(ws, "campaign", `meta|${metaCampaignId(k)}`);

// 时钟：2026-11-12 09:30（上海）
let clock = Date.parse("2026-11-12T01:30:00Z");
sched._setSchedulerClock(() => clock);

const pr = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "ctx-model", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let steps: ((i: ScriptInput) => any)[] = [];
let lastInput: ScriptInput | null = null;
model.setScript("ctx-model", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  lastInput = i;
  const f = steps[i.toolResults.length];
  return f ? f(i) : { text: "好了。" };
});

const messagesOf = async (sessionId: string) => (await app.request(`/sessions/${sessionId}`)).body.messages as any[];
const resultText = (messages: any[], callId: string) => ((messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data?.content ?? []) as any[]).filter((b) => b.type === "text").map((b) => b.text).join("\n");
const jsonOf = (s: string) => JSON.parse(s.replace(/^\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
const call = (id: string, name: string, args: unknown) => () => ({ calls: [{ id, name, args }] });

/** 跑一轮 Kumi：遇到确认卡就记下预览并允许（或拒绝），直到跑完 */
async function kumi(input: string, s: ((i: ScriptInput) => any)[], o: { approve?: boolean; sessionId?: string } = {}) {
  steps = s;
  const sessionId = o.sessionId ?? (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const previews: any[] = [];
  const seen = new Set<string>();
  for (let n = 0; n < 10; n++) {
    const w = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval" || !["running"].includes(x.status));
    if (w.status !== "awaiting_approval") {
      assert.equal(w.status, "completed", w.error);
      break;
    }
    for (const act of w.actions) {
      if (seen.has(act.id) || (act.status && act.status !== "awaiting_approval")) continue;
      seen.add(act.id);
      previews.push(act);
      const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: o.approve !== false });
      assert.equal(d.status, 200, d.text);
    }
  }
  return { sessionId, runId: r.body.runId as string, previews, messages: await messagesOf(sessionId) };
}

const rtNow = async () => loadRuntime(ctx, { ids: [coreId] });

// ---------------------------------------------------------------- 新加一类、对话录入

test("新加「代言人」（内置模板）：确认卡是本体变更清单，确认即生效；对话里记一条，确认卡列出每个字段，来源记「对话录入」", async () => {
  const r1 = await kumi("以后把代言人和档期也记进来", [call("d1", "define_context_type", { template: "spokesperson" })]);
  assert.equal(r1.previews[0].preview.component, "ontology_changes");
  const out = jsonOf(resultText(r1.messages, "d1"));
  assert.equal(out.published, true, JSON.stringify(out));
  assert.match(out.next, /三种录入方式|record_context/);
  const pub = ontologyData(await getOntology(ctx, "core")).published!;
  const t = pub.types.find((x) => x.name === "spokesperson")!;
  assert.equal(t.context?.kind, "fact");
  assert.deepEqual(t.context?.relates, [{ property: "products", type: "product" }]);
  assert.ok(t.properties.some((p) => p.name === "source"));
  // 同一个对话里接着记（新类型马上能用）
  const r2 = await kumi(
    "代言人林夏代言亚麻衬衫，档期 10/1 到 11/5，渠道 Meta、小红书",
    [call("r1", "record_context", { type: "代言人", entries: [{ name: "林夏", products: "亚麻衬衫", start_date: "2026-10-01", end_date: "2026-11-05", channels: "Meta、小红书" }] })],
    { sessionId: r1.sessionId },
  );
  const p = r2.previews[0].preview;
  assert.equal(p.component, "diff");
  assert.equal(p.data.ontologyAction.typeTitle, "代言人");
  assert.deepEqual(
    p.data.rows.map((x: any) => [x.label, x.after]),
    [
      ["代言人", "林夏"],
      ["代言商品 / 品类", "亚麻衬衫"],
      ["档期开始", "2026-10-01"],
      ["档期结束", "2026-11-05"],
      ["渠道", "Meta、小红书"],
    ],
  );
  const res = jsonOf(resultText(r2.messages, "r1"));
  assert.equal(res.recorded, 1, JSON.stringify(res));
  const rows = await repo(OntoObjects).find({ where: { workspaceId: ws, type: "spokesperson" } });
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(rows[0].value).source, "对话录入");
});

test("字段对不上、缺必填：不出确认卡，把字段清单交给模型改", async () => {
  const r = await kumi("记一下", [call("bad", "record_context", { type: "spokesperson", entries: [{ 代言产品: "亚麻衬衫" }] })]);
  assert.equal(r.previews.length, 0);
  assert.match(resultText(r.messages, "bad"), /没出确认卡.*代言产品.*缺「代言人」/s);
});

test("自定义一类「竞品价格」：自己写字段、时间、关联到商品；对话里录两条", async () => {
  const r = await kumi("以后把竞品价格也记进来", [
    call("d2", "define_context_type", {
      name: "competitor_price",
      title: "竞品价格",
      description: "竞品同类商品的售价变化。",
      usage: "解释转化、ROAS 为什么变了时，看那几天竞品有没有调价。",
      fields: [
        { name: "competitor", title: "竞品", type: "text", description: "哪个品牌", required: true },
        { name: "product", title: "对标商品", type: "text", description: "和我们哪个商品撞上" },
        { name: "price", title: "价格", type: "currency", description: "竞品现在的售价" },
        { name: "seen_on", title: "日期", type: "date", description: "哪天看到的" },
      ],
      timeFrom: "seen_on",
      relates: [{ field: "product", type: "product" }],
      feeds: ["chat", "upload"],
      maintainer: "投放组",
      // 和内置模板「竞品动态」名字接近，但是另一类（售价，不是动态）
      custom: true,
    }),
    call("r2", "record_context", { type: "competitor_price", entries: [{ competitor: "B 品牌", product: "羊毛围巾", price: 99, seen_on: "2026-11-06" }, { 竞品: "C 品牌", 对标商品: "真丝连衣裙", 价格: 459, 日期: "2026-10-01" }] }),
  ]);
  assert.equal(r.previews.length, 2);
  assert.equal(jsonOf(resultText(r.messages, "d2")).published, true);
  assert.equal(jsonOf(resultText(r.messages, "r2")).recorded, 2);
  const t = ontologyData(await getOntology(ctx, "core")).published!.types.find((x) => x.name === "competitor_price")!;
  assert.equal(t.context?.maintainer, "投放组");
  assert.deepEqual(t.context?.feeds, ["chat", "upload"]);
});

// ---------------------------------------------------------------- 检索：时间 + 关联 + 来源

test("find_context：活动展开成主推商品（落地页），按期间（往前 14 天）找代言档期与竞品，附带库存；引用写来源和日期", async () => {
  const rt = await rtNow();
  const r = await findContext(ctx, rt, { period: { from: "2026-11-05", to: "2026-11-11" }, objects: ["双11 Meta m1"], about: "上周双11 Meta m1 的 ROAS 为什么掉了" }, { now: clock });
  const titles = r.entries.map((e) => `${e.typeTitle}:${e.title}`);
  assert.ok(titles.includes("代言人:林夏"), titles.join(","));
  const lin = r.entries.find((e) => e.title === "林夏")!;
  assert.ok(lin.why.includes("object"), "代言的亚麻衬衫就是 m1 的主推商品");
  assert.match(lin.cite, /「林夏」（代言人，10\/1–11\/5；来源：对话录入，\d+\/\d+ 录入）/);
  // 竞品：围巾（11/6）和 m1 的商品无关 → 问到具体对象时不给；连衣裙（10/1）在期间外
  assert.ok(!titles.some((x) => x.startsWith("竞品价格:")), titles.join(","));
  assert.deepEqual(r.stockNotes, ["「双11 Meta m1」的主推商品「亚麻衬衫」现在缺货（可售 0，2 个款式都没货；按落地页对上）"]);
  // 不限对象：期间里的竞品都给
  const all = await findContext(ctx, rt, { period: { from: "2026-11-05", to: "2026-11-11" } }, { now: clock });
  assert.deepEqual(all.entries.filter((e) => e.type === "competitor_price").map((e) => e.title), ["B 品牌"]);
  assert.deepEqual(all.types.map((x) => x.title).sort(), ["代言人", "竞品价格"].sort());
});

test("find_context 检索只作排序（语言无关设计 #62）：用户换成韩文 / 西语问，原话和关键词对不上也不过滤；传 id 的条目总给、排最前", async () => {
  const rt = await rtNow();
  const period = { from: "2026-11-05", to: "2026-11-11" };
  const base = await findContext(ctx, rt, { period }, { now: clock });
  const ko = await findContext(ctx, rt, { period, about: "지난주 ROAS가 왜 떨어졌어?", keywords: ["모델", "경쟁사"] }, { now: clock });
  assert.deepEqual(ko.entries.map((e) => e.id).sort(), base.entries.map((e) => e.id).sort(), "原话、关键词对不上：条目一条不少");
  assert.ok(!ko.types.some((x) => x.unrelated), "不再记成「和关键词无关」");
  // 关键词对上的排前面（B 品牌那条写着「风衣」）
  const es = await findContext(ctx, rt, { period, keywords: ["风衣"] }, { now: clock });
  assert.equal(es.entries.filter((e) => e.kind !== "strategy" && e.kind !== "goal")[0]?.title, "B 品牌");
  // 点名 id：期间外的代言档期（林夏 10/1–11/5 之外换一段时间）照样给，排最前
  const lin = base.entries.find((e) => e.title === "林夏") ?? (await findContext(ctx, rt, {}, { now: clock })).entries.find((e) => e.title === "林夏");
  assert.ok(lin, "有林夏这一条");
  const byId = await findContext(ctx, rt, { period: { from: "2026-03-01", to: "2026-03-07" }, ids: [lin!.id], about: "린샤 모델 일정" }, { now: clock });
  assert.equal(byId.entries[0]?.id, lin!.id);
  assert.ok(byId.entries[0].why.includes("id"));
});

test("对照表：落地页不是商品页的活动（m3 落在活动页）按「活动主推商品」对上真丝连衣裙（低库存）", async () => {
  await kumi("建活动主推商品对照表，双11 Meta m3 推真丝连衣裙", [call("d3", "define_context_type", { template: "campaign_featured_product" }), call("r3", "record_context", { type: "campaign_featured_product", entries: [{ campaign: "双11 Meta m3", product: "真丝连衣裙" }] })]);
  const r = await findContext(ctx, await rtNow(), { objects: ["双11 Meta m3"] }, { now: clock });
  assert.deepEqual(r.stockNotes, ["「双11 Meta m3」的主推商品「真丝连衣裙」库存低（可售 3 件，不高于低库存阈值 5；按「活动主推商品」对照表）"]);
});

test("目标与策略：目标给出实际值、达成率、差距（花费不高于、按 Meta）；策略总是给（建议必须符合）", async () => {
  await kumi("记目标和策略", [
    call("d4", "define_context_type", { template: "goal" }),
    call("r4", "record_context", { type: "goal", entries: [{ name: "11 月 Meta 花费", metric: "花费", target_value: 5000, direction: "at_most", start_date: "2026-11-01", end_date: "2026-11-30", channel: "Meta" }] }),
    call("d5", "define_context_type", { template: "strategy" }),
    call("r5", "record_context", { type: "strategy", entries: [{ principle: "Meta 花费占比不超过 60%", area: "budget" }] }),
  ]);
  const r = await findContext(ctx, await rtNow(), { period: { from: "2026-11-01", to: "2026-11-11" } }, { now: clock });
  const g = r.goals.find((x) => x.goal === "11 月 Meta 花费")!;
  assert.ok(g, JSON.stringify(r.goals));
  assert.equal(g.error, undefined);
  assert.deepEqual(g.scope, ["Meta"]);
  // Meta 双 11：m1–m8 每天 10×i，m9 每天 1000，11 天 = 3960 + 11000
  assert.equal(g.actual, 14960);
  assert.equal(g.gap, 5000 - 14960);
  assert.equal(g.status, "exceeded");
  assert.ok(r.entries.some((e) => e.kind === "strategy" && e.title === "Meta 花费占比不超过 60%" && e.why.includes("standing")));
});

// ---------------------------------------------------------------- 三种录入：上传、同步表格、同步文档

test("上传表格：没映射「来源」列时记上文件名；从 Google Sheets 同步（表头对字段），再同步替换上次的；Notion 一页记成一条策略", async () => {
  // 上传
  const s = await app.request("/sessions", "POST", {});
  const up = await fetch(app.base + `/api/sessions/${s.body.id}/uploads?name=${encodeURIComponent("竞品价格.csv")}`, { method: "POST", headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base }, body: "竞品,对标商品,价格,日期\nD 品牌,亚麻衬衫,199,2026-11-10\n" });
  assert.equal(up.status, 201);
  const file = (await up.json()).id;
  let importArgs: any = null;
  await kumi(
    "把这个表导进竞品价格",
    [call("p1", "preview_import", { file, type: "competitor_price" }), (i) => ((importArgs = jsonOf(i.toolResults[0].content).importArgs), { calls: [{ id: "i1", name: "import_objects", args: importArgs }] })],
    { sessionId: s.body.id },
  );
  const imported = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "competitor_price" } })).map((x) => JSON.parse(x.value)).find((v) => v.competitor === "D 品牌");
  assert.equal(imported?.source, "上传：竞品价格.csv");
  // 同步表格（竞品动态模板）
  await kumi("从竞品表同步", [call("d6", "define_context_type", { template: "competitor", sync: { integration: sheetsInt.id, action: "get_values", mode: "table", input: { spreadsheet_id: "s1", range: "竞品!A1:E3" } } }), call("s1", "sync_context", { type: "competitor" })]);
  const rows = async () => (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "competitor" } })).filter((x) => !x.deletedAt).map((x) => JSON.parse(x.value));
  assert.deepEqual((await rows()).map((v) => [v.competitor, v.event, v.event_date, v.source]).sort(), [
    ["B 品牌", "风衣直降到 599", "2026-11-08", "Google Sheets：get_values"],
    ["C 品牌", "亚麻衬衫买一送一", "2026-11-09", "Google Sheets：get_values"],
  ]);
  sheet.values = [sheet.values[0], sheet.values[2]];
  const again = await kumi("再同步一次", [call("s2", "sync_context", { type: "竞品动态" })]);
  assert.match(JSON.stringify(again.previews[0].preview.data.ontologyAction.warnings), /替换上次从这里同步的/);
  assert.deepEqual((await rows()).map((v) => v.competitor), ["C 品牌"]);
  // 文档（Notion 页面）→ 一条策略
  await kumi("把 Notion 里的 Q4 策略页同步进来", [call("s3", "sync_context", { type: "strategy", integration: notionInt.id, action: "get_page_blocks", input: { page_id: "p1" }, mode: "document" })]);
  const strat = (await repo(OntoObjects).find({ where: { workspaceId: ws, type: "strategy" } })).map((x) => JSON.parse(x.value)).find((v) => v.principle === "2026 Q4 渠道策略");
  assert.ok(strat, "整页记成一条策略");
  assert.match(strat.detail, /拉新优先；Meta 花费占比不超过 60%/);
  assert.equal(strat.source, "Notion：2026 Q4 渠道策略");
});

// ---------------------------------------------------------------- 回答附带、暂停提醒、自动规则

test("compute_metric 按活动看 ROAS：结果附带主推商品缺货 / 库存低，问「为什么」时提示查背景信息", async () => {
  const r = await kumi("双11 各 Meta 活动 ROAS 为什么掉了", [call("m1", "compute_metric", { metric: "platform_roas", periodKind: "calendar", period: { from: "2026-11-01", to: "2026-11-11" }, groupBy: ["campaign"] })]);
  const out = jsonOf(resultText(r.messages, "m1"));
  assert.deepEqual(out.stock, ["「双11 Meta m1」的主推商品「亚麻衬衫」现在缺货（可售 0，2 个款式都没货；按落地页对上）", "「双11 Meta m3」的主推商品「真丝连衣裙」库存低（可售 3 件，不高于低库存阈值 5；按「活动主推商品」对照表）"]);
  assert.ok(out.answerNotes.some((n: string) => /Stock alert/.test(n)));
  assert.ok(out.answerNotes.some((n: string) => /find_context/.test(n)));
  // 系统提示词：背景信息的规则、工具都在
  assert.match(lastInput!.system, /find_context/);
  assert.ok(["define_context_type", "record_context", "sync_context", "find_context"].every((x) => lastInput!.tools.includes(x)), lastInput!.tools.join(","));
});

test("compute_metric 的背景条数与用户怎么问无关（语言无关设计 #91）：西语、韩语、不问原因都附上各类条数", async () => {
  for (const [i, q] of ["¿por qué bajó el ROAS?", "왜 ROAS가 떨어졌어?", "双11 各 Meta 活动的 ROAS"].entries()) {
    const r = await kumi(q, [call(`n${i}`, "compute_metric", { metric: "platform_roas", period: { from: "2026-11-01", to: "2026-11-11" } })]);
    const out = jsonOf(resultText(r.messages, `n${i}`));
    const note = out.answerNotes.find((n: string) => n.startsWith("有可查的背景信息"));
    assert.ok(note, `${q}：${JSON.stringify(out.answerNotes)}`);
    assert.match(note, /代言人 \d+ 条/);
  }
});

test("暂停活动的确认卡：对应商品缺货时提醒「暂停能避免没货还在花钱」", async () => {
  const r = await kumi("把双11 Meta m1 暂停", [call("p1", "onto_pause_campaign", { object: oidOf("m1") })], { approve: false });
  const warnings = r.previews[0].preview.data.ontologyAction.warnings;
  assert.ok(warnings.some((w: any) => /暂停能避免没货还在花钱/.test(w.message) && w.params.product === "亚麻衬衫"), JSON.stringify(warnings));
});

test("自动规则「主推款缺货就提醒」：where stock() <= 0；确认卡列出现在已经符合的（m1），之后围巾卖空，立刻检查就提醒 m2", async () => {
  const r = await kumi("主推款缺货就提醒我，并建议暂停对应活动", [
    call("c1", "create_rule", { title: "主推款缺货", when: { type: "campaign", where: "status == 'active' && stock() <= 0" }, then: [{ notify: ["creator"] }, { action: "pause_campaign", mode: "prepare" }] }),
  ]);
  const d = r.previews[0].preview.data;
  assert.equal(r.previews[0].preview.component, "ontology_rule");
  const { msgSay } = await import("../shared/ontology/readable.ts");
  assert.match(msgSay(d.sentence, "zh"), /主推商品现在的可售库存不高于 0 的广告活动/);
  assert.deepEqual(d.current.titles, ["双11 Meta m1"]);
  const rule = (await repo(OntoRules).find({ where: { workspaceId: ws } })).map(R.ruleRecordOf).find((x) => x.title === "主推款缺货")!;
  assert.ok(rule);
  // 围巾卖空 → 立刻检查
  fake.shopify.variants.find((v) => v.product.handle === "wool-scarf")!.inventoryQuantity = 0;
  const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
  invalidateLiveCache(ws);
  clock += 5 * 60_000;
  await R.checkRuleNow(ctx, rule.id, { now: clock });
  await R.checkDueRules({ ...ctx, system: true } as never, coreId, clock);
  const runs = await repo(OntoRuleRuns).find({ where: { workspaceId: ws, ruleId: rule.id } });
  const fired = runs.map((x) => JSON.parse(x.fired)).flatMap((f) => f.objects.map((o: any) => o.title));
  assert.deepEqual(fired, ["双11 Meta m2"], JSON.stringify(runs.map((x) => [x.status, x.error, x.fired])));
  seedShop();
});

test("利润与成本：给了平均毛利率就加「毛利 ROAS」（能发布的人确认即生效），数 = 平台 ROAS × 毛利率，口径写在说明里", async () => {
  const r = await kumi("把毛利也记进来，平均毛利率 40%", [call("u1", "define_context_type", { template: "unit_economics", defaultMargin: 0.4 })]);
  const items = r.previews[0].preview.data.groups.flatMap((g: any) => g.items).map((i: any) => i.title);
  assert.ok(items.some((x: string) => /毛利 ROAS/.test(x)), items.join(","));
  assert.equal(jsonOf(resultText(r.messages, "u1")).published, true);
  const m = ontologyData(await getOntology(ctx, "core")).published!.metrics.find((x) => "name" in x && x.name === "profit_roas") as any;
  assert.equal(m.multiplier, 0.4);
  assert.match(m.description, /平均毛利率 40%/);
  // 下一条消息就能问（同一个会话）
  const q = await kumi("双11 Meta m1 按毛利算 ROAS 多少", [call("m2", "compute_metric", { metric: "profit_roas", periodKind: "calendar", period: { from: "2026-11-01", to: "2026-11-11" }, filters: { campaign: "双11 Meta m1" } }), call("m3", "compute_metric", { metric: "platform_roas", periodKind: "calendar", period: { from: "2026-11-01", to: "2026-11-11" }, filters: { campaign: "双11 Meta m1" } })], { sessionId: r.sessionId });
  const profit = jsonOf(resultText(q.messages, "m2")).total.value;
  const platform = jsonOf(resultText(q.messages, "m3")).total.value;
  assert.equal(platform, 3);
  assert.equal(Math.round(profit * 1000) / 1000, 1.2);
  // 不是 ROAS 的另一种口径：问 ROAS 时不先问口径
  const { basisFamilies } = await import("../server/ontology/basis.ts");
  assert.ok(!basisFamilies(await rtNow()).some((f) => f.variants.some((v) => v.name === "profit_roas")));
});

test("套数据包时 integration 写成集成的标识或名字也认（不当成没有集成，不冒出改数据源的变更）", async () => {
  const { applyPackFor } = await import("../server/ontology/packs/sources.ts");
  const byId = await applyPackFor(ctx, "shopify", {});
  for (const ref of ["shopify", "Shopify", byId.integration!.id]) {
    const r = await applyPackFor(ctx, "shopify", { integrationId: ref });
    assert.equal(r.integration?.id, byId.integration!.id, ref);
    assert.ok(!r.problems.some((p) => p.code === "integration_missing"), ref);
  }
});

test("统一检索：外部事件（kind signal，带出处链接）和团队记的背景信息一起出现在 find_context 里；外接的来源（registerContextProvider）也并进来", async () => {
  const { externalEventType } = await import("../server/ontology/signals/background.ts");
  const { autoApply } = await import("../server/ontology/auto-apply.ts");
  const { normalizeChange } = await import("../shared/ontology/diff.ts");
  const { registerContextProvider } = await import("../server/ontology/context/retrieve.ts");
  const t = externalEventType("zh");
  assert.equal(t.context?.kind, "signal");
  const r = await autoApply(ctx, coreId, [normalizeChange({ op: "add", kind: "type", name: t.name, value: t } as never)]);
  assert.equal(r.status, "applied", "外部事件带背景信息说明、没有个人信息：只新增，自动生效");
  const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
  const { insertObject } = await import("../server/ontology/objects.ts");
  await insertObject(ctx, await loadInstanceRuntime(ws), "external_event", { event_key: "n1", title: "亚麻衬衫被曝起球", kind: "hot_topic", start_date: "2026-11-06", end_date: "2026-11-06", keywords: "亚麻衬衫", summary: "联系 090-1234-5678 了解详情", source_url: "https://news.example.com/a", source_name: "示例新闻" });
  const off = registerContextProvider({ id: "test.local", title: "门店活动", find: async () => [{ type: "test.local", typeTitle: "门店活动", kind: "signal", id: "x1", title: "旗舰店装修闭店", fields: {}, time: { from: "2026-11-07", to: "2026-11-09" }, source: { label: "门店系统" }, why: ["time"], cite: "「旗舰店装修闭店」（门店活动，11/7–11/9；来源：门店系统）" }] });
  try {
    const res = await findContext(ctx, await rtNow(), { period: { from: "2026-11-05", to: "2026-11-11" }, objects: ["双11 Meta m1"] }, { now: clock });
    const byTitle = new Map(res.entries.map((e) => [e.title, e]));
    assert.ok(byTitle.has("林夏"), "团队记的代言档期");
    const news = byTitle.get("亚麻衬衫被曝起球")!;
    assert.ok(news, res.entries.map((e) => e.title).join(","));
    assert.equal(news.kind, "signal");
    assert.equal(news.external, true);
    assert.match(news.cite, /\[示例新闻\]\(https:\/\/news\.example\.com\/a\)/);
    assert.doesNotMatch(JSON.stringify(news), /090-1234-5678/, "外部内容的联系方式打码");
    assert.ok(byTitle.has("旗舰店装修闭店"), "外接来源并进来");
    assert.equal(res.external, true);
  } finally {
    off();
  }
});
