import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("run-lanes");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const workspaceId = "ws_run_lanes";
await seedWorkspace({ workspaceId, userId: "u_rl", name: "Run Lanes" });

test("runs 表有 lane / parentRunId / parentToolCallId 三列，可为空，能写能读", async () => {
  await insertRow("sessions", { id: "s_rl", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  const base = { workspaceId, sessionId: "s_rl", status: "completed", mode: "live", snapshot: "{}", inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0, error: null, createdAt: now(), finishedAt: now() };
  await insertRow("runs", { id: "run_parent", ...base });
  await insertRow("runs", { id: "run_child", ...base, lane: "sub:run_child", parentRunId: "run_parent", parentToolCallId: "call_1" });
  const parent = await findRow("runs", { id: "run_parent" });
  const child = await findRow("runs", { id: "run_child" });
  assert.equal(parent.lane, null);
  assert.equal(parent.parentRunId, null);
  assert.equal(child.lane, "sub:run_child");
  assert.equal(child.parentRunId, "run_parent");
  assert.equal(child.parentToolCallId, "call_1");
});

test("迁移幂等：对已迁移的库再执行一次 up 不报错", async () => {
  const { RunLanes1758000003000 } = await import("../server/db/migrations/1758000003000-RunLanes.ts");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new RunLanes1758000003000().up(q);
  } finally {
    await q.release();
  }
});
