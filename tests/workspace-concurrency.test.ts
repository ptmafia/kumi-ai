/** 按工作空间的并发上限（审查 B8）：一个工作空间（或它卡住的运行）不能占满实例的全部运行槽位，让其他租户都收到 429。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

process.env.MAX_RUNS_PER_WORKSPACE = "1";
await setupTestDb("ws-concurrency");
after(async () => {
  await teardownTestDb();
});
const { runWithHarness, whenRunSettles } = await import("../server/engine/wiring");
const { runWorkspaces, harnessRuns, MAX_RUNS_PER_WORKSPACE } = await import("../server/engine/concurrency");
const { createSession } = await import("../server/engine/sessions");
const { addAgent } = await import("./helpers/apps.ts");
const a = await seedWorkspace({ workspaceId: "ws_cc_a", userId: "u_cc_a", name: "A" });
const b = await seedWorkspace({ workspaceId: "ws_cc_b", userId: "u_cc_b", name: "B" });

test("工作空间 A 占满自己的配额后再发起回 429（带 Retry-After）；工作空间 B 照常", async () => {
  assert.equal(MAX_RUNS_PER_WORKSPACE, 1);
  const agentA = await addAgent(a.ctx, "A");
  const agentB = await addAgent(b.ctx, "B");
  const sa = await createSession(a.ctx, agentA, "a");
  const sb = await createSession(b.ctx, agentB, "b");
  // 模拟 A 有一个运行卡着
  harnessRuns.set("run_stuck_a", new Promise<void>(() => {}));
  runWorkspaces.set("run_stuck_a", "ws_cc_a");
  try {
    await assert.rejects(runWithHarness(a.ctx, agentA, sa.id, "你好"), (e: any) => e.status === 429 && e.retryAfter > 0 && /工作空间/.test(e.message));
    const r = await runWithHarness(b.ctx, agentB, sb.id, "你好");
    await whenRunSettles(r.runId);
  } finally {
    harnessRuns.delete("run_stuck_a");
    runWorkspaces.delete("run_stuck_a");
  }
  const ok = await runWithHarness(a.ctx, agentA, sa.id, "你好");
  await whenRunSettles(ok.runId);
  assert.equal(runWorkspaces.has(ok.runId), false, "运行结束后释放配额");
});
