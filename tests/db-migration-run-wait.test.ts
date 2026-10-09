/**
 * 等你时间迁移（1758000034500-RunWait）：三方言。runs.waitedMs（默认 0），旧行由默认值回填；重复执行 up 不报错；down 撤掉之后能再 up 回来。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("run-wait-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { RunWait1758000034500 } = await import("../server/db/migrations/1758000034500-RunWait.ts");
const workspaceId = "ws_rw_mig";
await seedWorkspace({ workspaceId, userId: "u_rw", name: "RW" });
await insertRow("sessions", { id: "s_rw", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_rw", workspaceId, sessionId: "s_rw", status: "completed", mode: "live", snapshot: "{}", createdAt: now() });

const withRunner = async (fn: (q: import("typeorm").QueryRunner) => Promise<void>) => {
  const q = getDataSource().createQueryRunner();
  try {
    await fn(q);
  } finally {
    await q.release();
  }
};
const hasColumn = async (t: string, c: string) => {
  let ok = false;
  await withRunner(async (q) => {
    ok =
      q.connection.options.type === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c)
        : await q.hasColumn(t, c);
  });
  return ok;
};

test("旧行 waitedMs 为 0；重复 up 不报错；down 撤掉再 up 回来", async () => {
  assert.equal(Number((await findRow("runs", { id: "run_rw" })).waitedMs), 0);
  await withRunner((q) => new RunWait1758000034500().up(q));
  await withRunner((q) => new RunWait1758000034500().down(q));
  assert.equal(await hasColumn("runs", "waitedMs"), false);
  await withRunner((q) => new RunWait1758000034500().up(q));
  assert.equal(await hasColumn("runs", "waitedMs"), true);
  assert.equal(Number((await findRow("runs", { id: "run_rw" })).waitedMs), 0);
});
