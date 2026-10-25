/**
 * S 按需同步的任务（server/ontology/sync.ts；设计 §2、§4、§7）：用假平台跑真实的取数链路。
 * - 开始同步：建状态与任务、幂等；只有所有者、编辑者能开始；
 * - 回填一段段跑到已同步：写对象、记录每一段；回填完通知、在原对话里接着回答一次；
 * - 出错：授权失效 → 出错（下一步去连接）、停任务；平台 5xx → 1 分钟后再试，连续 3 次 → 出错；同步账号离开 → 换成用我的连接；
 * - 容量到上限 → 暂停；停止并删除。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows, findRows } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-sync");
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
const { getJob } = await import("../server/engine/scheduler.ts");
const { countSynced } = await import("../server/ontology/sync-store.ts");

const ws = "ws_onto_sync";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_sync_owner", name: "Sync" });
const member = await addMember(ws, "u_sync_member", "member");
await addFakeIntegrations(ctx, fake);
await publishDtcCore(ctx);

const today = dateInZone(Date.now(), "Asia/Shanghai");
const order = (i: number, day: string) => ({ id: `gid://shopify/Order/${i}`, legacyResourceId: String(i), name: `#${i}`, createdAt: `${day}T04:00:00Z`, test: false, currencyCode: "CNY", totalPriceSet: { shopMoney: { amount: String(10 * i), currencyCode: "CNY" } }, customer: { id: `gid://shopify/Customer/${i % 3}` }, email: `p${i}@x.com` });
fake.shopify.orders.splice(0, Infinity, ...Array.from({ length: 20 }, (_, i) => order(i + 1, addDays(today, -i))));
fake.shopify.customers.splice(0, Infinity, ...[0, 1, 2].map((i) => ({ id: `gid://shopify/Customer/${i}`, legacyResourceId: String(i), createdAt: `${addDays(today, -i)}T01:00:00Z`, numberOfOrders: String(i + 1), amountSpent: { amount: "10", currencyCode: "CNY" } })));

const continued: { sessionId: string; text: string; user: string }[] = [];
const notes: { userId: string; data: Record<string, unknown> }[] = [];
sync._setSyncHooks({ continue: async (c, sessionId, text) => void continued.push({ sessionId, text, user: c.userId }), notify: async (n) => void notes.push({ userId: n.userId, data: n.data }) });

test("开始同步：只有所有者、编辑者能开始", async () => {
  await assert.rejects(sync.startSync(member, { types: ["order"] }), (e: any) => e.status === 403 && e.code === "sync_forbidden");
  await assert.rejects(sync.startSync(ctx, { types: ["marketing_initiative"] }), (e: any) => e.code === "not_syncable");
});

test("回填一段段跑到已同步：写对象、记录每一段；回填完通知并在原对话里接着回答一次；再开始不重复", async () => {
  const v = await sync.startSync(ctx, { types: ["order"], since: addDays(today, -19), question: { sessionId: "sess_1", text: "过去 20 天每天的订单" } });
  assert.equal(v.length, 1);
  assert.equal(v[0].status, "backfilling");
  assert.equal(v[0].windowFrom, addDays(today, -19));
  assert.deepEqual(v[0].platforms, ["Shopify"]);
  assert.ok(await getJob(ws, sync.SYNC_JOB, "order"), "建了任务");
  const first = await sync.runSyncSlice(ws, "order");
  assert.ok(first.nextRunAt !== null && first.nextRunAt <= Date.now() + 1000, "回填中马上接着下一段");
  const mid = (await sync.listSyncs(ctx))[0];
  assert.equal(mid.status, "backfilling");
  assert.equal(mid.coveredFrom, addDays(today, -6));
  assert.equal(mid.progress.done, 7);
  assert.equal(mid.progress.total, 20);
  assert.ok(mid.etaSeconds !== null && mid.etaSeconds > 0);
  assert.equal(continued.length, 0, "回填中不接着回答");
  await sync.runSyncUntilIdle(ws, "order");
  const done = (await sync.listSyncs(ctx))[0];
  assert.equal(done.status, "ready");
  assert.equal(done.updating, undefined, "下次更新在一小时后：不算正在更新");
  assert.equal(done.rows, 20);
  assert.equal(done.etaSeconds, null);
  assert.ok(done.asOf);
  assert.equal(await countSynced(ws, "order"), 20);
  const stored = (await findRows("onto_objects", { workspaceId: ws, type: "order" })) as any[];
  assert.ok(stored.every((r) => r.origin === "sync" && JSON.parse(r.value).email === undefined), "个人信息不存");
  assert.ok((await countRows("onto_sync_runs", { workspaceId: ws, source: "sync:order" })) >= 2);
  assert.equal(continued.length, 1);
  assert.equal(continued[0].sessionId, "sess_1");
  assert.equal(continued[0].user, ctx.userId);
  assert.match(continued[0].text, /数据同步完成了（订单），按完整数据接着回答：「过去 20 天每天的订单」/);
  // 这次运行「用户说的原话」（口径判断、工作卡片的兜底标题、会话标题）按原来的问题算，不按给模型的那句说明
  const { stripSyncDoneBlock } = await import("../shared/sync-done.ts");
  assert.equal(stripSyncDoneBlock(continued[0].text).info?.question, "过去 20 天每天的订单");
  const { runRequestSummary } = await import("../server/engine/wiring.ts");
  assert.equal(runRequestSummary({ kind: "prompt", text: continued[0].text }), "过去 20 天每天的订单");
  assert.ok(notes.some((n) => n.data.status === "done" && n.data.type === "order"));
  // 再开始：不重复建状态、不再接着回答
  await sync.startSync(ctx, { types: ["order"] });
  assert.equal(await countRows("onto_sync_states", { workspaceId: ws }), 1);
  await sync.runSyncUntilIdle(ws, "order");
  assert.equal(continued.length, 1);
  const cov = await sync.syncCoverage(ws, "order");
  assert.equal(cov!.backfilled, true);
  assert.equal(cov!.coveredFrom, addDays(today, -19));
});

test("平台 5xx：1 分钟后再试，连续 3 次 → 出错（下一步重试）；重试后接着同步", async () => {
  await sync.refreshSync(ctx, "order");
  assert.equal((await sync.listSyncs(ctx))[0].updating, true, "点了立即更新、还没跑：正在更新");
  fake.fail.shopify = { status: 500 };
  const t0 = Date.now();
  for (let i = 0; i < 2; i++) {
    const r = await sync.runSyncSlice(ws, "order", t0);
    assert.ok(r.nextRunAt && r.nextRunAt >= t0 + 60_000, "1 分钟后再试");
    assert.equal((await sync.listSyncs(ctx))[0].status, "ready", "还没到 3 次：状态不变");
  }
  const r3 = await sync.runSyncSlice(ws, "order", t0);
  assert.ok(r3.nextRunAt && r3.nextRunAt >= t0 + 3_600_000, "连续 3 次：不停掉，1 小时后自动再试");
  assert.ok(await getJob(ws, sync.SYNC_JOB, "order"), "任务还在");
  const v = (await sync.listSyncs(ctx))[0];
  assert.equal(v.status, "error");
  assert.equal(v.error?.code, "platform");
  assert.equal(v.error?.next?.kind, "retry");
  assert.ok(notes.some((n) => n.data.status === "failed"));
  // 平台恢复后自动再试那一次就好了（不用人点重试）
  fake.reset();
  await sync.runSyncUntilIdle(ws, "order", t0 + 3_600_001);
  assert.equal((await sync.listSyncs(ctx))[0].status, "ready", "自动再试成功：回到已同步");
  await sync.refreshSync(ctx, "order");
  fake.fail.shopify = { status: 500 };
  for (let i = 0; i < 3; i++) await sync.runSyncSlice(ws, "order", t0);
  fake.reset();
  await sync.resumeSync(ctx, "order");
  await sync.runSyncUntilIdle(ws, "order");
  assert.equal((await sync.listSyncs(ctx))[0].status, "ready");
});

test("授权失效：出错（下一步去连接）；任务留着隔一阵自己再试，重新连好后不用点就接着同步", async () => {
  await sync.startSync(ctx, { types: ["customer"], since: addDays(today, -5) });
  fake.fail.shopify = { status: 401 };
  const t0 = Date.now();
  notes.length = 0;
  const r = await sync.runSyncSlice(ws, "customer", t0);
  assert.ok(r.nextRunAt !== null && r.nextRunAt >= t0 + 5 * 60_000, "不停任务：5 分钟后自己再看一次");
  assert.ok(await getJob(ws, sync.SYNC_JOB, "customer"), "任务还在");
  const v = (await sync.listSyncs(ctx)).find((x) => x.type === "customer")!;
  assert.equal(v.status, "error");
  assert.equal(v.error?.code, "not_connected");
  assert.equal(v.syncUser?.me, true, "看的人就是同步账号");
  assert.equal(v.error?.message, "{platform} 的连接失效或还没连接（同步用的是你的连接）", "同步账号本人看：写「你的连接」");
  // 还没连好：再试一次照旧出错，间隔拉长，不重复通知
  const r2 = await sync.runSyncSlice(ws, "customer", r.nextRunAt!);
  assert.ok(r2.nextRunAt! - r.nextRunAt! > r.nextRunAt! - t0, "间隔拉长");
  assert.equal(notes.filter((n) => n.data.status === "failed" && n.data.type === "customer").length, 1, "只通知一次");
  // 重新连好：到点自己接着同步，不用点重试
  fake.reset();
  await sync.runSyncUntilIdle(ws, "customer", r2.nextRunAt! + 1);
  const ok = (await sync.listSyncs(ctx)).find((x) => x.type === "customer")!;
  assert.equal(ok.status, "ready");
  assert.equal(ok.rows, 3);
});

test("同步账号离开：出错（换成用我的连接）；接管后接着同步", async () => {
  const editor = await addMember(ws, "u_sync_editor", "editor");
  await sync.takeoverSync(editor, "customer");
  await (await import("../server/db/data-source.ts")).repo((await import("../server/db/entities.ts")).Memberships).delete({ workspaceId: ws, userId: "u_sync_editor" });
  await sync.refreshSync(ctx, "customer");
  const r = await sync.runSyncSlice(ws, "customer");
  assert.equal(r.nextRunAt, null);
  const v = (await sync.listSyncs(ctx)).find((x) => x.type === "customer")!;
  assert.equal(v.error?.code, "member_left");
  assert.equal(v.error?.next?.kind, "takeover");
  await sync.takeoverSync(ctx, "customer");
  await sync.runSyncUntilIdle(ws, "customer");
  const ok = (await sync.listSyncs(ctx)).find((x) => x.type === "customer")!;
  assert.equal(ok.status, "ready");
  assert.equal(ok.syncUser?.id, ctx.userId);
});

test("容量到上限：暂停，已同步的保留；停止并删除", async () => {
  await sync.stopSync(ctx, "order");
  assert.equal(await countSynced(ws, "order"), 0);
  const prev = process.env.ONTOLOGY_MAX_OBJECTS;
  const base = await countRows("onto_objects", { workspaceId: ws });
  process.env.ONTOLOGY_MAX_OBJECTS = String(base + 5);
  try {
    await sync.startSync(ctx, { types: ["order"], since: addDays(today, -19) });
    await sync.runSyncUntilIdle(ws, "order");
    const v = (await sync.listSyncs(ctx)).find((x) => x.type === "order")!;
    assert.equal(v.status, "paused");
    assert.equal(v.pausedReason, "quota");
    assert.equal(v.rows, 5);
    assert.equal(await getJob(ws, sync.SYNC_JOB, "order"), null, "任务停了");
  } finally {
    if (prev === undefined) delete process.env.ONTOLOGY_MAX_OBJECTS;
    else process.env.ONTOLOGY_MAX_OBJECTS = prev;
  }
  await sync.stopSync(ctx, "order");
  assert.equal(await countSynced(ws, "order"), 0);
  assert.equal((await sync.listSyncs(ctx)).some((x) => x.type === "order"), false);
  await assert.rejects(sync.pauseSync(member, "customer"), (e: any) => e.status === 403);
});

test("连接是好的但缺权限（setup_required）：出错写明缺什么、下一步去补，任务留着补好后自己接着同步", async () => {
  await sync.startSync(ctx, { types: ["order"], since: addDays(today, -3) });
  fake.fail.shopify = { status: 403 };
  const r = await sync.runSyncSlice(ws, "order");
  const v = (await sync.listSyncs(ctx)).find((x) => x.type === "order")!;
  assert.equal(v.status, "error");
  assert.equal(v.error?.code, "setup_required", JSON.stringify(v.error));
  assert.equal(v.error?.next?.kind, "connect");
  assert.ok(r.nextRunAt !== null, "任务留着");
  fake.reset();
  await sync.runSyncUntilIdle(ws, "order", r.nextRunAt! + 1);
  assert.equal((await sync.listSyncs(ctx)).find((x) => x.type === "order")!.status, "ready");
  await sync.stopSync(ctx, "order");
});
