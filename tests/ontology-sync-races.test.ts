/**
 * 按需同步的状态机（代码复核的问题，server/ontology/sync.ts）：
 * - 容量满时游标不推进（恢复后重取那一段，不留缺口）；
 * - 取数途中暂停：写回不把「已暂停」盖成「已同步」；取数途中停止并删除：这一段写进来的也删掉；
 * - 几个人、几个对话各自确认：各自的问题都留着，回填完各自以提问人的身份接着回答一次、通知各自的人；
 * - 对话那一步还在等回填（waitingUntil）时回填完：不另外接着回答（那一步自己答）；
 * - 没有时间属性的类型（广告活动）同步完算「有数据」。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-sync-races");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { addMember } = await import("./helpers/apps.ts");
const { addDays } = await import("../shared/ontology/time.ts");
const { dateInZone } = await import("../shared/ontology/expr.ts");
const sync = await import("../server/ontology/sync.ts");
const { countSynced } = await import("../server/ontology/sync-store.ts");
const { countRows } = await import("./helpers/db.ts");

const ws = "ws_onto_sync_races";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_sr_owner", name: "SR" });
const editor = await addMember(ws, "u_sr_editor", "editor");
await addFakeIntegrations(ctx, fake);
await publishDtcCore(ctx);
const today = dateInZone(Date.now(), "Asia/Shanghai");
const order = (i: number, day: string) => ({ id: `gid://shopify/Order/${i}`, legacyResourceId: String(i), name: `#${i}`, createdAt: `${day}T04:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: { shopMoney: { amount: "10", currencyCode: "CNY" } }, customer: null });
fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 30 }, (_, i) => order(i + 1, addDays(today, -i))));
fake.meta.campaigns.splice(0, Infinity, { id: metaCampaignId("m1"), name: "spring", status: "ACTIVE" });

const continued: { sessionId: string; user: string }[] = [];
const notes: { userId: string; data: Record<string, unknown> }[] = [];
sync._setSyncHooks({ continue: async (c, sessionId) => void continued.push({ sessionId, user: c.userId }), notify: async (n) => void notes.push({ userId: n.userId, data: n.data }) });
const cov = () => sync.syncCoverage(ws, "order");

test("容量满：这一段没写全，游标不推进；恢复后重取这一段", async () => {
  const prev = process.env.ONTOLOGY_MAX_OBJECTS;
  const base = await countRows("onto_objects", { workspaceId: ws });
  process.env.ONTOLOGY_MAX_OBJECTS = String(base + 3);
  try {
    await sync.startSync(ctx, { types: ["order"], since: addDays(today, -29) });
    await sync.runSyncSlice(ws, "order");
    const c = await cov();
    assert.equal(c!.status, "paused");
    assert.equal(c!.coveredFrom, null, "第一段只写进 3 条：不算回填过");
  } finally {
    if (prev === undefined) delete process.env.ONTOLOGY_MAX_OBJECTS;
    else process.env.ONTOLOGY_MAX_OBJECTS = prev;
  }
  await sync.resumeSync(ctx, "order");
  await sync.runSyncUntilIdle(ws, "order");
  assert.equal((await cov())!.status, "ready");
  assert.equal(await countSynced(ws, "order"), 30, "一条不缺");
  await sync.stopSync(ctx, "order");
});

test("取数途中暂停：写回不盖掉暂停；取数途中停止并删除：这一段写进来的也删掉", async () => {
  await sync.startSync(ctx, { types: ["order"], since: addDays(today, -29) });
  fake.delayMs.shopify = 300;
  const p = sync.runSyncSlice(ws, "order");
  await new Promise((r) => setTimeout(r, 100));
  await sync.pauseSync(ctx, "order");
  const r = await p;
  assert.equal(r.nextRunAt, null);
  const v = (await sync.listSyncs(ctx)).find((x) => x.type === "order")!;
  assert.equal(v.status, "paused", "还是已暂停");
  assert.equal(v.pausedReason, "user");
  assert.ok(v.paused?.by && v.paused.at, "写明谁、什么时候暂停的");
  assert.ok(v.coveredFrom, "这一段的进度照样合进去了");
  await sync.resumeSync(ctx, "order");
  const p2 = sync.runSyncSlice(ws, "order");
  await new Promise((r2) => setTimeout(r2, 100));
  await sync.stopSync(ctx, "order");
  await p2;
  fake.delayMs.shopify = 0;
  assert.equal(await countSynced(ws, "order"), 0, "停止后不留这一段写进来的数据");
  assert.equal((await sync.listSyncs(ctx)).some((x) => x.type === "order"), false);
});

test("两个人、两个对话各自确认：各自以提问人的身份接着回答一次；对话还在等时不另外接着回答", async () => {
  continued.length = 0;
  notes.length = 0;
  await sync.startSync(ctx, { types: ["order"], since: addDays(today, -29), question: { sessionId: "s_owner", text: "订单一个月怎么样", group: "g1" } });
  await sync.startSync(editor, { types: ["order"], question: { sessionId: "s_editor", text: "最近订单", group: "g2", waitingUntil: Date.now() + 60_000 } });
  assert.deepEqual((await sync.listSyncs(ctx)).find((v) => v.type === "order")!.pending?.sort(), ["g1", "g2"], "两组都在等（对话里的状态条按这个判断还会不会接着回答）");
  await sync.runSyncUntilIdle(ws, "order");
  assert.deepEqual(continued, [{ sessionId: "s_owner", user: ctx.userId }], "所有者的接着回答；编辑者那一步还在等，不另外接");
  assert.deepEqual((await sync.listSyncs(ctx)).find((v) => v.type === "order")!.pending, ["g2"], "接着回答过的不再算在等");
  const n1 = notes.filter((n) => n.data.status === "done");
  assert.deepEqual(n1.map((n) => [n.userId, n.data.sessionId]), [[ctx.userId, "s_owner"]], "一组一条通知，点开去那个对话");
  // 编辑者那一步等完了：都回填完 → 那一步自己答，标成已答
  assert.equal(await sync.settleQuestion(ws, "g2"), true);
  await sync.refreshSync(ctx, "order");
  await sync.runSyncUntilIdle(ws, "order");
  assert.equal(continued.length, 1, "不会再接着回答");
  await sync.stopSync(ctx, "order");
});

test("没有时间属性的类型（广告活动）同步完：算有数据", async () => {
  await sync.startSync(ctx, { types: ["campaign"] });
  await sync.runSyncUntilIdle(ws, "campaign");
  const c = await sync.syncCoverage(ws, "campaign");
  assert.equal(c!.kind, "snapshot");
  assert.equal(c!.covered, true);
  await sync.stopSync(ctx, "campaign");
});
