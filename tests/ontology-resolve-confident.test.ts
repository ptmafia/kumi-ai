// resolve_entity 的精确命中（计划 M1-8 主会话裁定）：名称或规范化后完全等于名称的候选排在只是子串命中的前面；
// 只有一个精确命中时 confident: true（Agent 直接用、在回答里说明选了哪个，不追问）；多个精确命中时不 confident。
// 夹具 dtc-core：营销活动「双 11」与 14 个名字里带「双11」的广告活动（实时）。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-resolve-confident");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { resolveEntity } = await import("../server/ontology/resolve.ts");
const { insertObject } = await import("../server/ontology/objects.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_confident", userId: "u_confident", name: "Confident" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11" });
await insertObject(ctx, rt, "marketing_initiative", { code: "d11x", name: "双 11 大促返场" });

test("「双 11」：营销活动「双 11」精确命中、排第一，confident；子串命中的广告活动、返场活动排在后面", async () => {
  const r = await resolveEntity(ctx, rt, { text: "双 11", limit: 20 });
  assert.equal(r.candidates[0]._oid, d11._oid);
  assert.equal(r.candidates[0].exact, true);
  assert.equal(r.confident, true);
  assert.ok(r.candidates.slice(1).every((c) => !c.exact), "其余都是子串命中");
  assert.ok(r.candidates.some((c) => c.type === "campaign"), "广告活动仍是候选");
  // 规范化后相等（「双十一」）也算精确
  const b = await resolveEntity(ctx, rt, { text: "双十一" });
  assert.equal(b.candidates[0]._oid, d11._oid);
  assert.equal(b.confident, true);
  // 限定类型同样
  const c = await resolveEntity(ctx, rt, { text: "双 11", type: "marketing_initiative" });
  assert.deepEqual(c.candidates.map((x) => x.title), ["双 11", "双 11 大促返场"]);
  assert.equal(c.confident, true);
});

test("没有精确命中、或有多个精确命中：不 confident", async () => {
  const r = await resolveEntity(ctx, rt, { text: "双11 Meta" });
  assert.equal(r.confident, false);
  assert.ok(r.candidates.length > 1);
  await insertObject(ctx, rt, "marketing_initiative", { code: "d11b", name: "双十一" });
  const two = await resolveEntity(ctx, rt, { text: "双 11", type: "marketing_initiative" });
  assert.equal(two.candidates.filter((c) => c.exact).length, 2);
  assert.equal(two.confident, false);
});
