/** 只读会话缓存淘汰（审查：只看过的会话常驻内存，随运行时间无限增长）：空闲超时且没有 harness 在用的会话关掉；harness 正在用的不动。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("session-cache");
after(async () => {
  await teardownTestDb();
});
const { ctx } = await seedWorkspace({ workspaceId: "ws_sc", userId: "u_sc", name: "SC" });
const sessions = await import("../server/studio/sessions");
const { createSession } = sessions;
const { addAgent } = await import("./helpers/apps.ts");

test("空闲的只读会话被淘汰；再次打开会重新加载", async () => {
  const agentId = await addAgent(ctx, "缓存");
  const s = await createSession(ctx, agentId, "缓存");
  await sessions.openSessionStore(ctx, s.id);
  assert.ok(sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)));
  await sessions.evictIdleSessions(0);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)), "被淘汰");
  const again = await sessions.openSessionStore(ctx, s.id);
  assert.ok(again, "淘汰后照常可以重新打开");
});

test("harness 正在用的会话不淘汰", async () => {
  const agentId = await addAgent(ctx, "在用");
  const s = await createSession(ctx, agentId, "在用");
  await sessions.openSessionStore(ctx, s.id);
  await sessions.evictIdleSessions(0, () => true);
  assert.ok(sessions._openSessionKeysForTests().some((k) => k.endsWith(s.id)));
});
