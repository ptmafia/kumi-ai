/**
 * 外部信号与背景信息（server/ontology/signals）：
 * - 纯函数：天气日值 → 连续降雨 / 暴雨等事件；节假日按日期范围；新闻去重、丢掉不安全链接与范围外的；X 帖子按互动数、打码、不存作者；
 * - 背景信息角色：外部事件与用户自建类型都认得；不够格的类型不认；
 * - 接入：解析地区（中文别名）、公共本体加「外部事件」并生效（草稿里别的改动留着）、写设置、建每天的自动化、先采一次；
 * - 采集：去重（同一件事只更新）、X 403 如实降级到新闻、某个来源挂了不影响别的、没有编辑权限拒绝、写进用户自建的背景信息类型；
 * - 检索：按时间重叠、地区（同国家的节假日也算）、关键词；时段说明（大促）一起给；compute_metric 的同期提示。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakeSignals } from "./helpers/fake-signals.ts";

await setupTestDb("signals");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { addMember } = await import("./helpers/apps.ts");
const ev = await import("../server/ontology/signals/events.ts");
const bg = await import("../server/ontology/signals/background.ts");
const svc = await import("../server/ontology/signals/service.ts");
const { saveDraft, getOntology, patchOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { queryObjects } = await import("../server/ontology/objects.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Automations } = await import("../server/db/entities.ts");
const { localDate } = await import("../shared/ontology/time.ts");

const TZ = "Asia/Tokyo";
const today = localDate(Date.now(), TZ)!;
const fake = await startFakeSignals({ today });
Object.assign(process.env, fake.env());
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- 接入、采集、检索（真实库）

const { ctx } = await seedWorkspace({ workspaceId: "ws_signals", userId: "u_sig_owner", name: "Signals" });
const viewer = await addMember("ws_signals", "u_sig_viewer", "viewer");
await ensureCore(ctx);
await patchOntology(ctx, "core", { settings: { timezone: TZ } as never });
// 已发布的公共本体：一个团队维护的「门店活动」（场景外的业务），草稿里另有一个未发布的改动
const store = {
  name: "store_event", title: "门店活动", description: "门店办的活动", kind: "event", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name", timeProperty: "event_date",
  properties: [
    { name: "code", title: "编号", type: "identifier", required: true, description: "编号" },
    { name: "name", title: "名称", type: "text", required: true, description: "名称" },
    { name: "event_date", title: "日期", type: "date", required: true, description: "日期" },
  ],
};
const def0 = { types: [store], links: [], constraints: [], guidance: [{ name: "d11", on: "store_event", text: `这里的「秋季大促」指 ${addDays(today, -10)} 至 ${addDays(today, -4)}。`, triggers: ["大促"], from: addDays(today, -10), to: addDays(today, -4) }], measures: [], metrics: [], actions: [] };
await saveDraft(ctx, "core", { definition: def0 as never, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
await publish(ctx, "core", { kind: "auto_apply" } as never);
const pendingDraft = { ...def0, description: "草稿里还没发布的说明" };
await saveDraft(ctx, "core", { definition: pendingDraft as never, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });

// ---------------------------------------------------------------- 纯函数

test("天气：连续 ≥3 天降雨合成一条（起止日期、累计）；暴雨单独一条；不下雨没有事件；预报不判断影响方向", () => {
  const days = [
    { date: "2026-10-01", tMax: 20, tMin: 10, precip: 0, snow: 0, wind: 5, code: 1 },
    { date: "2026-10-02", tMax: 20, tMin: 10, precip: 5, snow: 0, wind: 5, code: 61 },
    { date: "2026-10-03", tMax: 20, tMin: 10, precip: 40, snow: 0, wind: 5, code: 63 },
    { date: "2026-10-04", tMax: 36, tMin: 10, precip: 2, snow: 0, wind: 70, code: 95 },
    { date: "2026-10-05", tMax: 20, tMin: 10, precip: 0.2, snow: 0, wind: 5, code: 1 },
    { date: "2026-10-06", tMax: 20, tMin: 10, precip: 3, snow: 0, wind: 5, code: 61 },
  ];
  const es = ev.weatherEvents({ name: "东京", country: "JP" }, days, "https://api.open-meteo.com/v1/forecast?x=1");
  const run = es.find((e) => e.keywords === "连续降雨")!;
  assert.equal(run.start_date, "2026-10-02");
  assert.equal(run.end_date, "2026-10-04");
  assert.match(run.title, /东京连续 3 天降雨/);
  assert.match(run.summary, /累计约 47 mm/);
  assert.deepEqual(es.map((e) => e.keywords).sort(), ["大风", "暴雨", "连续降雨", "雷暴", "高温"].sort());
  assert.ok(es.every((e) => e.kind === "weather" && e.source_url.startsWith("https://") && e.source_name === "Open-Meteo"));
  assert.ok(!("impact" in es[0]));
  // 同一地区、同一类、同一天开始：编号不变（重复采集只更新）
  assert.equal(ev.weatherEvents({ name: "东京", country: "JP" }, days, "u")[0].event_key, es[0].event_key);
  assert.deepEqual(ev.weatherEvents({ name: "大阪", country: "JP" }, days.map((d) => ({ ...d, precip: 0, tMax: 20, wind: 5, code: 1 })), "u"), []);
  // 英文
  assert.match(ev.weatherEvents({ name: "Tokyo", country: "JP" }, days, "u", [], "en")[0].title, /Tokyo/);
});

test("节假日：只留范围内的；局部节假日写适用地区", () => {
  const list = [
    { date: "2026-10-12", localName: "スポーツの日", name: "Sports Day", global: true, counties: null },
    { date: "2026-12-25", localName: "X", name: "X", global: true },
    { date: "2026-10-13", localName: "州の日", name: "State Day", global: false, counties: ["US-CA"] },
  ];
  const es = ev.holidayEvents(list, { code: "JP", name: "日本" }, { from: "2026-10-01", to: "2026-10-31" }, "https://date.nager.at/api/v3/PublicHolidays/2026/JP");
  assert.equal(es.length, 2);
  assert.equal(es[0].title, "スポーツの日（Sports Day）");
  assert.equal(es[0].region, "日本");
  assert.equal(es[1].region, "US-CA");
  assert.match(es[1].summary, /只在部分地区/);
  assert.deepEqual(ev.holidayEvents("not a list", { code: "JP", name: "日本" }, { from: "a", to: "b" }, "u"), []);
});

test("新闻：去重、丢掉 javascript: 链接和范围外的、文字打码；X：按互动数、不存作者、@账号与邮箱打码", () => {
  const items = [
    { title: "A 090-1234-5678", link: "https://n.example/a", published: "Wed, 14 Oct 2026 02:55:00 GMT", summary: "运动鞋 a@b.example", source: "S", sourceUrl: "", guid: "1" },
    { title: "A2", link: "https://n.example/a", published: "Wed, 14 Oct 2026 02:55:00 GMT", summary: "", source: "S", sourceUrl: "", guid: "2" },
    { title: "B", link: "javascript:alert(1)", published: "Wed, 14 Oct 2026 02:55:00 GMT", summary: "", source: "", sourceUrl: "", guid: "3" },
    { title: "C", link: "https://n.example/c", published: "Wed, 01 Jan 2025 02:55:00 GMT", summary: "", source: "", sourceUrl: "", guid: "4" },
  ];
  const es = ev.newsEvents(items, { keyword: "运动鞋", region: "日本", country: "JP", range: { from: "2026-10-08", to: "2026-10-15" }, sourceName: "Google News", terms: ["运动鞋"] });
  assert.equal(es.length, 1);
  assert.doesNotMatch(es[0].title, /1234-5678/);
  assert.doesNotMatch(es[0].summary, /a@b\.example/);
  assert.equal(es[0].related, "运动鞋");
  assert.equal(es[0].kind, "hot_topic");
  const tw = ev.tweetEvents(
    { data: [{ id: "1", text: "low", created_at: "2026-10-13T00:00:00Z", public_metrics: { like_count: 1 } }, { id: "2", text: "@someone hi x@y.example", created_at: "2026-10-13T00:00:00Z", public_metrics: { like_count: 100 } }, { id: "../x", text: "bad id" }] },
    { keyword: "k", region: "日本", country: "JP", range: { from: "2026-10-08", to: "2026-10-15" }, top: 1 },
  );
  assert.equal(tw.length, 1);
  assert.equal(tw[0].source_url, "https://x.com/i/web/status/2");
  assert.doesNotMatch(tw[0].summary, /@someone|x@y\.example/);
  assert.match(tw[0].summary, /点赞 100/);
});

test("新闻地址的 ceid 用 Google News 的语言写法（写错会被重定向）；国家名按语言写", async () => {
  const p = await import("../server/ontology/signals/providers.ts");
  assert.match(p.newsUrl("运动鞋", "CN"), /hl=zh-CN&gl=CN&ceid=CN%3Azh-Hans/);
  assert.match(p.newsUrl("x", "TW"), /ceid=TW%3Azh-Hant/);
  assert.match(p.newsUrl("x", "JP"), /hl=ja&gl=JP&ceid=JP%3Aja/);
  assert.match(p.newsUrl("x", "ZZ"), /hl=en-US&gl=US&ceid=US%3Aen/);
  assert.match(p.newsUrl("x", "JP"), /q=x\+when%3A7d/);
  assert.equal(p.countryName("JP", "en"), "Japan");
  assert.equal(p.countryName("JP", "zh"), "日本");
});

test("背景信息角色：外部事件、带日期 + 标题 + 地区 / 摘要的自建类型都认；只有日期和名字的不认", () => {
  const r = bg.backgroundRoles(bg.externalEventType())!;
  assert.deepEqual([r.time, r.end, r.title, r.region, r.sourceUrl, r.kind, r.impact], ["start_date", "end_date", "title", "region", "source_url", "kind", "impact"]);
  const custom = { name: "competitor_news", title: "竞品动态", kind: "event", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "headline", timeProperty: "date", properties: [{ name: "headline", title: "标题", type: "text" }, { name: "date", title: "日期", type: "date" }, { name: "url", title: "链接", type: "text" }, { name: "note", title: "说明", type: "long_text" }] } as any;
  const cr = bg.backgroundRoles(custom)!;
  assert.equal(cr.sourceUrl, "url");
  assert.equal(cr.summary, "note");
  const plain = { ...custom, properties: [{ name: "headline", title: "标题", type: "text" }, { name: "date", title: "日期", type: "date" }] };
  assert.equal(bg.backgroundRoles(plain), null);
  assert.equal(bg.backgroundRoles({ ...custom, origin: "source" }), null);
  // 长期存在的东西（门店：开业日期 + 城市）不算背景信息
  assert.equal(bg.backgroundRoles({ ...custom, kind: "entity" }), null);
});

test("接入：地区按中文别名解析、外部事件生效且草稿里别的改动留着、写设置、建每天的自动化、先采一次", async () => {
  fake.setX("forbidden");
  const r = await svc.setupSignals({ ...ctx, trusted: false } as any, { sources: ["weather", "holidays", "news"], regions: ["东京", "火星城"], keywords: ["スニーカー"], time: "07:30" });
  assert.deepEqual(r.regions.map((g) => [g.name, g.country, g.lat]), [["东京", "JP", 35.6895]]);
  assert.deepEqual(r.unresolved, ["火星城"]);
  assert.equal(r.type.status, "published");
  const core = await getOntology(ctx, "core");
  assert.ok(core.data.published.types.some((t: any) => t.name === "external_event"));
  assert.ok(core.data.published.guidance.some((g: any) => g.name === "external_event_citation"));
  assert.equal(core.data.draft.description, "草稿里还没发布的说明", "草稿里未发布的改动原样留着");
  assert.ok(core.data.draft.types.some((t: any) => t.name === "external_event"));
  const s = (await svc.readSignalSettings(ctx))!;
  assert.deepEqual(s.sources, ["weather", "holidays", "news"]);
  assert.equal(s.country, "JP");
  assert.deepEqual(s.keywords, ["スニーカー"]);
  assert.equal(s.automationId, r.automation!.id);
  const auto = await repo(Automations).findOne({ where: { id: r.automation!.id } });
  assert.equal(JSON.parse(auto!.schedule).time, "07:30");
  assert.match(auto!.instruction, /collect_external_signals/);
  // 第一次采集：连续降雨、暴雨、节假日、新闻（去重、丢掉坏链接、范围外的）
  const c = r.collected!;
  assert.ok(c, r.collectError);
  assert.deepEqual(c.sources.map((x) => [x.source, x.status]), [["weather", "ok"], ["holidays", "ok"], ["news", "ok"]]);
  const titles = c.events.map((e) => e.title);
  assert.ok(titles.some((t) => /东京连续 4 天降雨/.test(t)), titles.join(" | "));
  assert.ok(titles.some((t) => /暴雨/.test(t)));
  assert.ok(titles.some((t) => /スポーツの日/.test(t)));
  assert.equal(c.events.filter((e) => e.kind === "hot_topic").length, 1);
  assert.ok(!c.events.some((e) => /javascript|old/.test(e.source_url)));
  assert.equal(c.written.inserted, c.events.length);
  // 外部来源都是公开地址、请求里没有任何凭据
  assert.ok(fake.calls.every((x) => !/key|token|secret/i.test(JSON.stringify(x.query))));
});

test("再采一次：同一件事只更新不重复；人填的影响方向不被覆盖", async () => {
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  const before = await queryObjects(ctx, rt, "external_event", { limit: 200 });
  const rainRow = before.rows.find((x: any) => /连续/.test(x.title))!;
  const { updateObject } = await import("../server/ontology/objects.ts");
  await updateObject(ctx, rt, String(rainRow._oid), { impact: "negative" });
  const r = await svc.collectSignals({ ...ctx, trusted: false } as any);
  assert.equal(r.written.inserted, 0);
  assert.equal(r.written.failed, 0);
  const after2 = await queryObjects(ctx, rt, "external_event", { limit: 200 });
  assert.equal(after2.rows.length, before.rows.length);
  assert.equal(after2.rows.find((x: any) => x._oid === rainRow._oid)!.impact, "negative");
});

test("X：权限不够（403）如实降级、热点照常从新闻取；能用时帖子写进来（不存作者、打码）", async () => {
  const { createIntegrationFor } = await xIntegration();
  await createIntegrationFor();
  fake.setX("forbidden");
  let r = await svc.collectSignals({ ...ctx, trusted: false } as any, { sources: ["x"] });
  const x = r.sources.find((s) => s.source === "x")!;
  assert.equal(x.status, "degraded");
  assert.match(x.message!, /权限不足/);
  assert.equal(x.params?.status, 403);
  assert.equal(r.sources.find((s) => s.source === "news")?.status, "ok", "X 不可用时热点改从新闻取");
  fake.setX("ok");
  r = await svc.collectSignals({ ...ctx, trusted: false } as any, { sources: ["x"] });
  assert.equal(r.sources.find((s) => s.source === "x")?.status, "ok");
  const posts = r.events.filter((e) => e.source_name === "X");
  assert.equal(posts.length, 2);
  assert.ok(posts.every((p) => !/tanaka_shop|a\.b@example\.com/.test(p.summary)));
  assert.ok(!r.sources.some((s) => s.source === "news"), "X 正常时不再额外取新闻（除非设置里有）");
});

test("某个来源挂了：照实记失败，别的来源照常写入", async () => {
  fake.setDown("holidays");
  try {
    const r = await svc.collectSignals({ ...ctx, trusted: false } as any, { sources: ["weather", "holidays"] });
    assert.equal(r.sources.find((s) => s.source === "holidays")?.status, "failed");
    assert.equal(r.sources.find((s) => s.source === "weather")?.status, "ok");
  } finally {
    fake.setDown(null);
  }
});

test("没有编辑权限：不能采集（不写入）", async () => {
  await assert.rejects(svc.collectSignals({ ...viewer, trusted: false } as any), (e: any) => e.status === 403 || e.status === 404);
});

test("检索：时间重叠 + 地区（同国家的节假日也算）+ 关键词；时段说明一起给", async () => {
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  const range = { from: addDays(today, -10), to: addDays(today, -4) };
  const r = await bg.searchBackground({ ...ctx, trusted: false } as any, rt, { ...range, region: "东京", countries: ["JP", "日本"] });
  const kinds = new Set(r.hits.map((h) => h.kind));
  assert.ok(kinds.has("weather") && kinds.has("holiday"), JSON.stringify(r.hits.map((h) => h.title)));
  const rain = r.hits.find((h) => /连续/.test(h.title))!;
  assert.equal(rain.match.region, "exact");
  assert.ok(rain.source.url?.includes("/meteo/v1/forecast"));
  assert.equal(r.hits.find((h) => h.kind === "holiday")!.match.region, "country");
  assert.ok(r.hits.every((h) => h.external));
  // 大阪：没有大阪的天气事件，只有全国性的节假日
  const osaka = await bg.searchBackground({ ...ctx, trusted: false } as any, rt, { ...range, region: "大阪", countries: ["JP", "日本"] });
  assert.ok(osaka.hits.every((h) => h.kind !== "weather"));
  // 关键词只排序不过滤（语言无关设计 #100）：对上的排最前，没对上的这段时间的事件照样在后面
  const kw = await bg.searchBackground({ ...ctx, trusted: false } as any, rt, { ...range, keywords: ["スニーカー"] });
  assert.ok(kw.hits[0]?.match.keywords?.includes("スニーカー"), JSON.stringify(kw.hits.map((h) => h.title)));
  assert.ok(kw.hits.some((h) => !h.match.keywords), "对不上关键词的不过滤掉");
  const firstMiss = kw.hits.findIndex((h) => !h.match.keywords);
  assert.ok(kw.hits.slice(firstMiss).every((h) => !h.match.keywords), "对上的都排在前面");
  // 范围外：没有
  const none = await bg.searchBackground({ ...ctx, trusted: false } as any, rt, { from: "2020-01-01", to: "2020-01-31", region: "东京" });
  assert.equal(none.hits.length, 0);
  const promos = bg.promoPeriods(rt, range);
  assert.equal(promos[0]?.name, "d11");
  const counts = await bg.countBackground({ ...ctx, trusted: false } as any, rt, range);
  assert.ok(counts.find((c) => c.type === "external_event")!.count >= 3);
});

test("写进用户自建的背景信息类型（竞品动态，自动编号的按来源链接去重）", async () => {
  const comp = {
    name: "competitor_news", title: "竞品动态", description: "竞品的新品与活动", kind: "event", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "headline", timeProperty: "date",
    properties: [
      { name: "headline", title: "标题", type: "text", required: true, description: "标题" },
      { name: "date", title: "日期", type: "date", required: true, description: "日期" },
      { name: "url", title: "链接", type: "text", description: "出处" },
      { name: "note", title: "说明", type: "long_text", description: "说明" },
    ],
  };
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: { ...cur.data.draft, types: [...cur.data.draft.types, comp] } as never, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core", { kind: "auto_apply" } as never);
  const r1 = await svc.collectSignals({ ...ctx, trusted: false } as any, { sources: ["news"], target: "竞品动态" });
  assert.equal(r1.target, "competitor_news");
  assert.equal(r1.written.inserted, 1);
  const r2 = await svc.collectSignals({ ...ctx, trusted: false } as any, { sources: ["news"], target: "competitor_news" });
  assert.equal(r2.written.inserted, 0);
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  const rows = (await queryObjects(ctx, rt, "competitor_news", { limit: 10 })).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, "https://news.example.com/sneaker-rain");
  // 不够格的类型：拒绝
  await assert.rejects(svc.collectSignals({ ...ctx, trusted: false } as any, { target: "store_event" }), (e: any) => e.code === "signals_no_target");
});

test("接入时地区一个都认不出：拒绝（不猜）；新闻没有关键词：拒绝", async () => {
  await assert.rejects(svc.setupSignals({ ...ctx, trusted: false } as any, { sources: ["weather"], regions: ["火星城"], keywords: [] }), (e: any) => e.code === "signals_region_unknown");
  await assert.rejects(svc.setupSignals({ ...ctx, trusted: false } as any, { sources: ["news"], regions: ["东京"], keywords: [] }), (e: any) => e.code === "signals_no_keywords");
});

test("没给投放地区：用 Meta 广告组的定向地区（城市优先、国家给节假日）", async () => {
  await addIntegration({ slug: "meta-ads", name: "Meta", baseUrl: fake.url + "/meta", auth: { type: "bearer" }, actions: [{ name: "list_adsets", title: "广告组", description: "", method: "GET", path: "/{ad_account_id}/adsets", input: { type: "object", properties: { ad_account_id: { type: "string" }, fields: { type: "string" } } }, effect: "read" }] }, { token: "meta-token" });
  const cur = (await getOntology(ctx, "core")).data.settings.values;
  await patchOntology(ctx, "core", { settings: { values: { ...cur, meta_account_id: "act_123" } } as never });
  const r = await svc.setupSignals({ ...ctx, trusted: false } as any, { sources: ["weather", "holidays"], regions: [], keywords: [] });
  assert.equal(r.regionsFrom, "meta");
  assert.deepEqual(r.regions.map((g) => g.name), ["Osaka"]);
  assert.equal(r.country, "JP");
  assert.equal(r.automation?.status, "updated", "已有的每天采集自动化只更新、不再建一个");
});

// X 集成（工作空间里已有的，近期搜索动作；经接口建，带全空间 Bearer 凭据）
async function xIntegration() {
  return {
    createIntegrationFor: () =>
      addIntegration(
        { slug: "x-api", name: "X", baseUrl: fake.url + "/x/2", auth: { type: "bearer" }, actions: [{ name: "search_recent", title: "近期搜索", description: "", method: "GET", path: "/tweets/search/recent", input: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, effect: "read" }] },
        { token: "x-bearer-token-1" },
      ),
  };
}
async function addIntegration(d: { slug: string; name: string; baseUrl: string; auth: unknown; actions: unknown[] }, secret: object) {
  const { createServer } = await import("node:http");
  const { handleApi } = await import("../server/api.ts");
  const { sha } = await import("../server/store");
  const { insertRow } = await import("./helpers/db.ts");
  const server = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  try {
    await insertRow("auth_sessions", { token: sha("tok_sig_owner_" + d.slug), userId: ctx.userId, expiresAt: Date.now() + 3600_000 });
    const r = await fetch(base + "/api/resources", {
      method: "POST",
      headers: { cookie: "kumi_session=tok_sig_owner_" + d.slug, "x-workspace-id": ctx.workspaceId, "content-type": "application/json", origin: base },
      body: JSON.stringify({
        kind: "integration",
        name: d.name,
        data: { slug: d.slug, description: d.name, baseUrl: d.baseUrl, auth: d.auth, credentialScope: "workspace", status: "ready", actions: d.actions },
        secret: JSON.stringify(secret),
      }),
    });
    assert.equal(r.status, 201, await r.text());
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
