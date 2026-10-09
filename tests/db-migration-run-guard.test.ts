/**
 * 运行保护迁移（1758000034700-RunGuard）：三方言。runs.guard（JSON 文本，可空）；旧行为空；重复执行 up 不报错；
 * down 撤掉之后能再 up 回来；长一点的 JSON 存得下。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("run-guard-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { RunGuard1758000034700 } = await import("../server/db/migrations/1758000034700-RunGuard.ts");
const workspaceId = "ws_rg_mig";
await seedWorkspace({ workspaceId, userId: "u_rg", name: "RG" });
await insertRow("sessions", { id: "s_rg", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_rg", workspaceId, sessionId: "s_rg", status: "completed", mode: "live", snapshot: "{}", createdAt: now() });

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

test("旧行 guard 为空；能写 JSON", async () => {
  assert.equal((await findRow("runs", { id: "run_rg" })).guard ?? null, null);
  const g = JSON.stringify({ repeats: 12, reused: 12, reminded: true, wrapUp: "max_turns", summarized: true });
  await updateRows("runs", { id: "run_rg" }, { guard: g });
  assert.equal((await findRow("runs", { id: "run_rg" })).guard, g);
});

test("迁移幂等；down 撤掉列，再 up 回来", async () => {
  await withRunner((q) => new RunGuard1758000034700().up(q));
  await withRunner((q) => new RunGuard1758000034700().down(q));
  assert.equal(await hasColumn("runs", "guard"), false);
  await withRunner((q) => new RunGuard1758000034700().up(q));
  assert.equal(await hasColumn("runs", "guard"), true);
});
