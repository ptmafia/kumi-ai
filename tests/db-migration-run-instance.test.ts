import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("run-instance");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const workspaceId = "ws_run_instance";
await seedWorkspace({ workspaceId, userId: "u_ri", name: "Run Instance" });

test("runs 表有 instanceId / heartbeatAt 两列，可为空，能写能读", async () => {
  await insertRow("sessions", { id: "s_ri", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  const base = { workspaceId, sessionId: "s_ri", status: "running", mode: "live", snapshot: "{}", createdAt: now() };
  await insertRow("runs", { id: "run_legacy", ...base });
  await insertRow("runs", { id: "run_inst", ...base, instanceId: "inst-a", heartbeatAt: 1234 });
  assert.equal((await findRow("runs", { id: "run_legacy" })).instanceId, null);
  const r = await findRow("runs", { id: "run_inst" });
  assert.equal(r.instanceId, "inst-a");
  assert.equal(Number(r.heartbeatAt), 1234);
});

test("迁移幂等：对已迁移的库再执行一次 up 不报错", async () => {
  const { RunInstance1758000008000 } = await import("../server/db/migrations/1758000008000-RunInstance.ts");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new RunInstance1758000008000().up(q);
  } finally {
    await q.release();
  }
});
