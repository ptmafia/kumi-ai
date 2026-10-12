/**
 * 单一主助手迁移（1758000057000-SingleAssistant）：sessions.build、eval_runs.targetVersion 两列；三方言 up → down → up 可重复执行；
 * 新列可空、读写正常（build 存 JSON 文本，shared/assistant.ts parseSessionBuild 读回）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("single-assistant-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { SingleAssistant1758000057000, SINGLE_ASSISTANT_COLUMNS } = await import("../server/db/migrations/1758000057000-SingleAssistant.ts");
const { parseSessionBuild } = await import("../shared/assistant.ts");

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};
const cols = () => withRunner(async (q) => Promise.all(SINGLE_ASSISTANT_COLUMNS.map(([t, c]) => q.hasColumn(t, c))));

test("两列建好；up 可重复执行；down 删掉两列；再 up 回来", async () => {
  assert.deepEqual(await cols(), [true, true]);
  await withRunner((q) => new SingleAssistant1758000057000().up(q));
  await withRunner((q) => new SingleAssistant1758000057000().down(q));
  assert.deepEqual(await cols(), [false, false]);
  await withRunner((q) => new SingleAssistant1758000057000().down(q));
  await withRunner((q) => new SingleAssistant1758000057000().up(q));
  await withRunner((q) => new SingleAssistant1758000057000().up(q));
  assert.deepEqual(await cols(), [true, true]);
});

test("读写：sessions.build 默认 NULL，可存 JSON；eval_runs.targetVersion 默认 NULL，可存整数", async () => {
  const { workspaceId: ws, userId } = await seedWorkspace({ workspaceId: "ws_sa_mig", userId: "u_sa_mig" });
  const now = Date.now();
  await repo(E.Sessions).insert({ id: "session_sa_1", workspaceId: ws, agentId: "agent_x", name: "s", archived: false, activeRun: null, createdAt: now, updatedAt: now, storagePath: null, activeBranch: null, lastPreview: null, needsResume: false, migratedAt: null, appRef: null, appUserId: null, kind: "conversation", createdBy: userId, approvalMode: null, lastFinishedAt: null });
  assert.equal((await repo(E.Sessions).findOneByOrFail({ id: "session_sa_1" })).build ?? null, null);
  const build = { kind: "ontology", target: { name: "双 11 投放", layer: "scenario" }, step: 2, total: 5, active: true, startedAt: now };
  await repo(E.Sessions).update({ id: "session_sa_1" }, { build: JSON.stringify(build) });
  assert.deepEqual(parseSessionBuild((await repo(E.Sessions).findOneByOrFail({ id: "session_sa_1" })).build), build);

  await repo(E.EvalRuns).insert({ id: "evr_sa_1", workspaceId: ws, kind: "manual", agentId: "agent_x", setId: null, day: null, config: "{}", status: "done", total: 0, done: 0, passed: 0, failed: 0, summary: "{}", createdBy: userId, createdAt: now, finishedAt: null, error: null });
  assert.equal((await repo(E.EvalRuns).findOneByOrFail({ id: "evr_sa_1" })).targetVersion ?? null, null);
  await repo(E.EvalRuns).update({ id: "evr_sa_1" }, { targetVersion: 3 });
  assert.equal(Number((await repo(E.EvalRuns).findOneByOrFail({ id: "evr_sa_1" })).targetVersion), 3);
});

test("parseSessionBuild：空、坏 JSON、不认识的 kind 都是 null；active 只认 true", () => {
  assert.equal(parseSessionBuild(null), null);
  assert.equal(parseSessionBuild(""), null);
  assert.equal(parseSessionBuild("{"), null);
  assert.equal(parseSessionBuild(JSON.stringify({ kind: "report", active: true })), null);
  assert.deepEqual(parseSessionBuild(JSON.stringify({ kind: "app", active: "yes" })), { kind: "app", active: false });
});
