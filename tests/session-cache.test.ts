/** 只读会话缓存淘汰（审查：只看过的会话常驻内存，随运行时间无限增长）：空闲超时且没有 harness 在用的会话关掉；harness 正在用的不动。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("session-cache");
after(async () => {
  await teardownTestDb();
});
const { ctx } = await seedWorkspace({ workspaceId: "ws_sc", userId: "u_sc", name: "SC" });
const sessions = await import("../server/engine/sessions");
const { createSession } = sessions;
const { addAgent } = await import("./helpers/apps.ts");

test("空闲的只读会话被淘汰；再次打开会重新加载", async () => {
  const agentId = await addAgent(ctx, "缓存");
  const s = await createSession(ctx, agentId, "缓存");
  await sessions.openSessionStore(ctx, s.id);
  assert.ok(sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)));
  await sessions.evictIdleSessions(0);
  assert.ok(!sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)), "被淘汰");
  const again = await sessions.openSessionStore(ctx, s.id);
  assert.ok(again, "淘汰后照常可以重新打开");
});

// 淘汰只是发起关闭、不等它关完。关闭在途时（存储句柄还没释放）有人重新打开同一个会话：以前会撞上
// JsonlSessionRepo 的「已经打开」保护，而旧实例关完后又会把新打开的缓存项删掉。用闸门把关闭卡在
// 半路，确定性地复现这个窗口（以前的用例在淘汰后睡 20ms，正好把它盖住了）。
test("淘汰的会话还没关完就被重新打开：等旧实例关完再开新的，新缓存项不被旧实例删掉", async () => {
  const agentId = await addAgent(ctx, "关闭在途");
  const s = await createSession(ctx, agentId, "关闭在途");
  const old = await sessions.openSessionStore(ctx, s.id);
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const close = old.close.bind(old);
  old.close = (async (c: any) => {
    await gate;
    return close(c);
  }) as typeof old.close;
  await sessions.evictIdleSessions(0);
  const reopening = sessions.openSessionStore(ctx, s.id);
  open();
  const again = await reopening;
  assert.notEqual(again, old, "应是新实例");
  assert.ok(sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)), "新打开的会话应留在缓存里");
  assert.equal(await sessions.openSessionStore(ctx, s.id), again, "再取一次还是同一个实例");
});

test("harness 正在用的会话不淘汰", async () => {
  const agentId = await addAgent(ctx, "在用");
  const s = await createSession(ctx, agentId, "在用");
  await sessions.openSessionStore(ctx, s.id);
  await sessions.evictIdleSessions(0, () => true);
  assert.ok(sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)));
});
