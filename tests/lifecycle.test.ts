/** 服务生命周期（零停机发布）：starting → ready → draining。排空时不接新运行（503 + Retry-After），其余请求照常。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("lifecycle");
after(async () => {
  await teardownTestDb();
});
const lifecycle = await import("../server/lifecycle");
const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
const { createSession } = await import("../server/engine/sessions");
const { ctx } = await seedWorkspace({ workspaceId: "ws_lifecycle", userId: "u_lc", name: "LC" });
const { addAgent } = await import("./helpers/apps.ts");

test("状态流转：starting → ready → draining；排空后不再接新运行", () => {
  lifecycle._resetForTests();
  assert.equal(lifecycle.phase(), "starting");
  lifecycle.markReady();
  assert.equal(lifecycle.phase(), "ready");
  assert.doesNotThrow(() => lifecycle.assertAcceptingRuns());
  lifecycle.beginDrain();
  assert.equal(lifecycle.phase(), "draining");
  assert.equal(lifecycle.isDraining(), true);
  assert.throws(() => lifecycle.assertAcceptingRuns(), (e: any) => e.status === 503 && e.retryAfter > 0);
  lifecycle.markReady();
  assert.equal(lifecycle.phase(), "draining", "排空后不能再回到 ready");
});

test("排空中 runWithHarness 回 503（带 Retry-After），负载均衡 / 前端换个实例重试；恢复后正常", async () => {
  const agentId = await addAgent(ctx, "排空");
  const s = await createSession(ctx, agentId, "排空");
  lifecycle._resetForTests();
  lifecycle.markReady();
  lifecycle.beginDrain();
  await assert.rejects(runWithHarness(ctx, agentId, s.id, "你好"), (e: any) => e.status === 503 && e.retryAfter > 0);
  lifecycle._resetForTests();
  lifecycle.markReady();
  const r = await runWithHarness(ctx, agentId, s.id, "你好");
  await whenRunSettles(r.runId);
});
