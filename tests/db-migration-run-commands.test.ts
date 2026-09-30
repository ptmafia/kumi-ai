import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("run-commands");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const workspaceId = "ws_run_commands";
await seedWorkspace({ workspaceId, userId: "u_rc", name: "Run Commands" });

test("run_commands 表：写入一条 steer 命令、按 runId 读回、标记 handledAt 与 result", async () => {
  await insertRow("sessions", { id: "s_rc", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: "run_rc", workspaceId, sessionId: "s_rc", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  await insertRow("run_commands", { id: "cmd_1", workspaceId, runId: "run_rc", kind: "steer", payload: JSON.stringify({ input: "先做 A", mode: "steer" }), createdAt: now(), handledAt: null, result: null });
  const row = await findRow("run_commands", { id: "cmd_1" });
  assert.equal(row.runId, "run_rc");
  assert.equal(row.kind, "steer");
  assert.equal(row.handledAt, null);
  await updateRows("run_commands", { id: "cmd_1" }, { handledAt: now(), result: JSON.stringify({ ok: true, entryId: "e1" }) });
  const done = await findRow("run_commands", { id: "cmd_1" });
  assert.ok(done.handledAt > 0);
  assert.deepEqual(JSON.parse(done.result), { ok: true, entryId: "e1" });
});

test("迁移幂等：对已迁移的库再执行一次 up 不报错", async () => {
  const { RunCommands1758000006000 } = await import("../server/db/migrations/1758000006000-RunCommands.ts");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new RunCommands1758000006000().up(q);
  } finally {
    await q.release();
  }
});
