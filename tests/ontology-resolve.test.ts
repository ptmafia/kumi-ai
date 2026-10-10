// 实体解析（计划 M1-6，设计 §4.3 resolve_entity）：「双 11」/「双十一」（中文数字规范化）命中人工维护的营销活动；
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
