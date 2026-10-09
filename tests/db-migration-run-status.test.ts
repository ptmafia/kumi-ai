/**
 * 运行状态迁移（1758000030500-RunStatus）：三方言。
 * 表 session_reads（userId + sessionId 主键）、sessions.lastFinishedAt（可空）、runs.reasoningMs（默认 0）；
 * 旧行由默认值回填；重复执行 up 不报错；down 撤掉之后能再 up 回来。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, countRows } from "./helpers/db.ts";

await setupTestDb("run-status-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { RunStatus1758000030500 } = await import("../server/db/migrations/1758000030500-RunStatus.ts");
const workspaceId = "ws_rs_mig";
await seedWorkspace({ workspaceId, userId: "u_rs", name: "RS" });
await insertRow("sessions", { id: "s_rs", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_rs", workspaceId, sessionId: "s_rs", status: "completed", mode: "live", snapshot: "{}", createdAt: now() });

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
const hasTable = async (t: string) => {
  let ok = false;
  await withRunner(async (q) => {
    ok = await q.hasTable(t);
  });
  return ok;
};

test("旧行：lastFinishedAt 为空，reasoningMs 为 0；session_reads 能写", async () => {
  const s = await findRow("sessions", { id: "s_rs" });
  assert.equal(s.lastFinishedAt ?? null, null);
  assert.equal(Number((await findRow("runs", { id: "run_rs" })).reasoningMs), 0);
  await insertRow("session_reads", { userId: "u_rs", sessionId: "s_rs", workspaceId, readAt: now() });
  assert.equal(await countRows("session_reads", { userId: "u_rs" }), 1);
  await assert.rejects(insertRow("session_reads", { userId: "u_rs", sessionId: "s_rs", workspaceId, readAt: now() }), "userId + sessionId 是主键");
});

test("迁移幂等：再执行一次 up 不报错，数据不动", async () => {
  await withRunner((q) => new RunStatus1758000030500().up(q));
  assert.equal(await countRows("session_reads", { userId: "u_rs" }), 1);
});

test("down 撤掉表与两列，再 up 回来", async () => {
  await withRunner((q) => new RunStatus1758000030500().down(q));
  assert.equal(await hasTable("session_reads"), false);
  assert.equal(await hasColumn("sessions", "lastFinishedAt"), false);
  assert.equal(await hasColumn("runs", "reasoningMs"), false);
  await withRunner((q) => new RunStatus1758000030500().up(q));
  assert.equal(await hasTable("session_reads"), true);
  assert.equal(await hasColumn("sessions", "lastFinishedAt"), true);
  assert.equal(await hasColumn("runs", "reasoningMs"), true);
  assert.equal(Number((await findRow("runs", { id: "run_rs" })).reasoningMs), 0);
});
