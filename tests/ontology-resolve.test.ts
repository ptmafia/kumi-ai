// 实体解析（计划 M1-6，设计 §4.3 resolve_entity）：「双 11」/「双十一」（中文数字规范化）命中团队维护的营销活动；
// 带类型词（「双十一营销活动」）只在该类型里找；订单号「#1001」按标识精确命中（Shopify 下推 name:#1001）；
// 广告活动（live）按名称在内存里匹配；缺集成的类型跳过并给提醒。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-resolve");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { resolveEntity, normalizeText } = await import("../server/ontology/resolve.ts");
const { insertObject } = await import("../server/ontology/objects.ts");

const ws = "ws_onto_resolve";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_resolve", name: "Resolve" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促" });
await insertObject(ctx, rt, "marketing_initiative", { code: "x618", name: "618 年中大促" });
fake.shopify.orders.push(
  { id: "gid://shopify/Order/9001", legacyResourceId: "9001", name: "#1001", createdAt: "2026-11-01T02:00:00Z", test: false, currencyCode: "CNY", email: "z@example.com" },
  { id: "gid://shopify/Order/9002", legacyResourceId: "9002", name: "#1002", createdAt: "2026-11-01T03:00:00Z", test: false, currencyCode: "CNY" },
);

test("规范化：全角、空白、大小写、中文数字", () => {
  assert.equal(normalizeText("双 11"), "双11");
  assert.equal(normalizeText("双十一"), "双11");
  assert.equal(normalizeText("双十二"), "双12");
  assert.equal(normalizeText("６１８ 年中"), "618年中");
  assert.equal(normalizeText("Black-Friday"), "blackfriday");
  assert.equal(normalizeText("#1001"), "#1001");
});

test("「双 11」按名称、「双十一」按规范化（同义写法）都命中营销活动，排在同分的广告活动前面", async () => {
  const a = await resolveEntity(ctx, rt, { text: "双 11" });
  assert.equal(a.candidates[0]._oid, d11._oid);
  assert.equal(a.candidates[0].matchedBy, "name");
  assert.equal(a.candidates[0].mode, "stored");
  assert.equal(a.candidates[0].title, "双 11 大促");
  assert.equal(a.candidates[0].typeTitle, "营销活动");
  const b = await resolveEntity(ctx, rt, { text: "双十一" });
  assert.equal(b.candidates[0]._oid, d11._oid);
  assert.equal(b.candidates[0].matchedBy, "synonym");
  assert.ok(b.candidates.some((c) => c.type === "campaign" && c.mode === "live"), "广告活动「双11 Meta m1」也是候选（实时）");
  // 带类型词：只在营销活动里找
  const c = await resolveEntity(ctx, rt, { text: "双十一营销活动" });
  assert.deepEqual(c.candidates.map((x) => x._oid), [d11._oid]);
  const t = await resolveEntity(ctx, rt, { text: "618", type: "marketing_initiative" });
  assert.deepEqual(t.candidates.map((x) => x.title), ["618 年中大促"]);
});

test("订单号「#1001」按标识精确命中（下推 name:#1001，不需要日期）", async () => {
  fake.reset();
  const r = await resolveEntity(ctx, rt, { text: "#1001" });
  const hit = r.candidates.find((x) => x.type === "order")!;
  assert.equal(hit.title, "#1001");
  assert.equal(hit.matchedBy, "identifier");
  assert.equal(hit.score, 1);
  assert.equal(hit.mode, "live");
  assert.ok(fake.callsOf("shopify").some((c) => c.body?.variables?.query === "name:#1001"));
  assert.ok(!r.candidates.some((x) => x.title === "#1002"));
});

test("一个来源出错：其余照常、给出提醒；空文本 400", async () => {
  fake.reset();
  fake.fail.meta = { status: 401 };
  fake.fail.google_ads = { status: 401 };
  const r = await resolveEntity(ctx, rt, { text: "双 11" });
  assert.equal(r.candidates[0]._oid, d11._oid);
  assert.ok(r.warnings.length >= 1);
  fake.reset();
  await assert.rejects(resolveEntity(ctx, rt, { text: "  " }), (e: any) => e.status === 400);
});

// ---------------------------------------------------------------- P1 E4：解析三档 + 上下文消歧（设计 §12.4）
const { disambiguate, contextTokens } = await import("../server/ontology/resolve.ts");
const { repo } = await import("../server/db/data-source.ts");
const { OntoAliases } = await import("../server/db/entities.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

test("上下文分词：中文二字组、拉丁字母按单词（含中英混合）、去掉要找的文字本身的词", () => {
  assert.deepEqual([...contextTokens("Meta 上的品牌词")].sort(), ["meta", "上的", "品牌", "牌词", "的品"].sort());
  assert.deepEqual([...contextTokens("2026 年双十一花了多少")].sort(), ["2026", "11", "了多", "多少", "年双", "花了"].sort());
  assert.deepEqual([...contextTokens("google_ads")].sort(), ["ads", "google"]);
  assert.deepEqual([...contextTokens("Meta 上的品牌词", "品牌词")].sort(), ["meta", "上的", "的品"].sort());
});

test("disambiguate（纯函数）：重合数唯一最大且 > 0 选它；并列或都是 0 返回 null", () => {
  const c = (id: string) => ({ _oid: id, type: "campaign", typeTitle: "广告活动", title: "品牌词", score: 1, matchedBy: "name" as const, mode: "live" as const, exact: true });
  const profiles = new Map([
    ["a", "品牌词 广告活动 meta Meta"],
    ["b", "品牌词 广告活动 google_ads Google Ads"],
  ]);
  assert.equal(disambiguate([c("a"), c("b")], profiles, "Meta 上的品牌词")?._oid, "a");
  assert.equal(disambiguate([c("a"), c("b")], profiles, "Google Ads 的品牌词 spend 多少")?._oid, "b");
  assert.equal(disambiguate([c("a"), c("b")], profiles, "品牌词花了多少", "品牌词"), null);
  assert.equal(disambiguate([c("a"), c("b")], profiles, ""), null);
  assert.equal(disambiguate([c("a")], profiles, "随便"), null, "只有一个候选不用消歧");
});

test("三档：唯一精确命中 full；没有候选 none；只有包含式命中且分不出 partial + ambiguous", async () => {
  const full = await resolveEntity(ctx, rt, { text: "618 年中大促", type: "marketing_initiative" });
  assert.equal(full.coverage, "full");
  assert.equal(full.ambiguous, false);
  assert.equal(full.confident, true);
  const none = await resolveEntity(ctx, rt, { text: "完全不存在的东西" });
  assert.equal(none.coverage, "none");
  assert.equal(none.ambiguous, false);
  assert.equal(none.candidates.length, 0);
  const part = await resolveEntity(ctx, rt, { text: "双 11" });
  assert.equal(part.coverage, "partial");
  assert.equal(part.ambiguous, true);
  assert.equal(part.confident, false);
});

test("上下文消歧：「2026 双 11」「2025 双 11」，上下文「2026 年双 11 花了多少」→ full，选 2026；平分时仍 partial（要追问）", async () => {
  const { object: y26 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11_26", name: "2026 双 11" });
  await insertObject(ctx, rt, "marketing_initiative", { code: "d11_25", name: "2025 双 11" });
  const r = await resolveEntity(ctx, rt, { text: "双 11", context: "2026 年双 11 花了多少" });
  assert.equal(r.coverage, "full");
  assert.equal(r.ambiguous, false);
  assert.equal(r.confident, true);
  assert.equal(r.candidates[0]._oid, y26._oid);
  // 中文数字写法的上下文也能对上（规范化）
  const cn = await resolveEntity(ctx, rt, { text: "双十一", context: "二〇二六年的双十一效果怎样" });
  assert.equal(cn.coverage, "full", "「二〇二六」规范化成 2026");
  assert.equal(cn.candidates[0]._oid, y26._oid);
  // 上下文里没有能区分的词：平分 → partial，要追问
  const tie = await resolveEntity(ctx, rt, { text: "双 11", context: "双 11 花了多少" });
  assert.equal(tie.coverage, "partial");
  assert.equal(tie.ambiguous, true);
  assert.equal(tie.confident, false);
});

test("上下文消歧：Meta 与 Google Ads 各有一个「品牌词」，「Meta 上的品牌词」→ full 选 Meta；中英混合「Google Ads 的品牌词 spend」→ Google；平分仍追问", async () => {
  fake.meta.campaigns.push({ id: "238500000077", name: "品牌词", status: "ACTIVE" });
  fake.google.campaigns.push({ campaign: { id: "900077", name: "品牌词", status: "ENABLED" } });
  const both = await resolveEntity(ctx, rt, { text: "品牌词" });
  assert.equal(both.candidates.filter((c) => c.exact).length, 2);
  assert.equal(both.coverage, "partial");
  assert.equal(both.ambiguous, true);
  const meta = await resolveEntity(ctx, rt, { text: "品牌词", context: "Meta 上的品牌词" });
  assert.equal(meta.coverage, "full");
  assert.equal(meta.confident, true);
  assert.equal(meta.candidates[0].title, "品牌词");
  assert.equal(meta.candidates[0]._oid, objectId(ws, "campaign", "meta|238500000077"));
  const google = await resolveEntity(ctx, rt, { text: "品牌词", context: "Google Ads 的品牌词 spend 是多少" });
  assert.equal(google.coverage, "full");
  assert.equal(google.candidates[0]._oid, objectId(ws, "campaign", "google_ads|900077"));
  const tie = await resolveEntity(ctx, rt, { text: "品牌词", context: "品牌词上周花了多少" });
  assert.equal(tie.coverage, "partial");
  assert.equal(tie.ambiguous, true);
});

test("对象别名（onto_aliases，规范化后相等）命中 → full、matchedBy alias；限定了别的类型时不算", async () => {
  await repo(OntoAliases).insert({ id: "alias_e4_1", workspaceId: ws, ontologyId: coreId, objectId: d11._oid, type: "marketing_initiative", alias: "光棍节大促", aliasNorm: normalizeText("光棍节大促"), source: "user", gapId: null, by: "u_resolve", at: Date.now() });
  const r = await resolveEntity(ctx, rt, { text: "光棍节 大促" });
  assert.equal(r.coverage, "full");
  assert.equal(r.confident, true);
  assert.equal(r.candidates[0]._oid, d11._oid);
  assert.equal(r.candidates[0].matchedBy, "alias");
  assert.equal(r.candidates[0].exact, true);
  assert.equal(r.candidates[0].title, "双 11 大促");
  const other = await resolveEntity(ctx, rt, { text: "光棍节大促", type: "campaign" });
  assert.equal(other.coverage, "none");
  // 实时类型（广告活动）的别名：按 _oid 取回这一行
  const metaOid = objectId(ws, "campaign", "meta|238500000077");
  await repo(OntoAliases).insert({ id: "alias_e4_2", workspaceId: ws, ontologyId: coreId, objectId: metaOid, type: "campaign", alias: "脸书品牌", aliasNorm: normalizeText("脸书品牌"), source: "gap", gapId: null, by: "u_resolve", at: Date.now() });
  const live = await resolveEntity(ctx, rt, { text: "脸书品牌" });
  assert.equal(live.coverage, "full");
  assert.deepEqual([live.candidates[0]._oid, live.candidates[0].title, live.candidates[0].matchedBy, live.candidates[0].mode], [metaOid, "品牌词", "alias", "live"]);
});
