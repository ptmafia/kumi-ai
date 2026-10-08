/**
 * runs.agentId 迁移（1758000029100-RunAgent，at-agent 设计 §5.1）：三方言。
 * 顶层运行回填会话的主 Agent；子运行回填 snapshot 里的 id；快照坏了留 ''；不写 agentId 的插入得到 ''；重复执行不报错。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("run-agent-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { RunAgent1758000029100 } = await import("../server/db/migrations/1758000029100-RunAgent.ts");
const workspaceId = "ws_ra_mig";
await seedWorkspace({ workspaceId, userId: "u_ra", name: "RA" });
await insertRow("sessions", { id: "s_ra", workspaceId, agentId: "ag_main", name: "s", createdAt: now(), updatedAt: now() });
const run = (id: string, extra: Record<string, unknown> = {}) =>
  insertRow("runs", { id, workspaceId, sessionId: "s_ra", status: "completed", mode: "live", snapshot: "{}", createdAt: now(), ...extra });
await run("run_top");
await run("run_sub", { lane: "sub:run_top", parentRunId: "run_top", snapshot: JSON.stringify({ id: "ag_child", name: "子" }) });
await run("run_bad", { lane: "sub:run_top", parentRunId: "run_top", snapshot: "{坏了" });

const up = async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new RunAgent1758000029100().up(q);
  } finally {
    await q.release();
  }
};

test("不写 agentId 的插入得到 ''", async () => {
  assert.equal((await findRow("runs", { id: "run_top" })).agentId, "");
});

test("回填：顶层取会话主 Agent，子运行取快照 id，坏快照留空；重复执行不动已写的值", async () => {
  await up();
  assert.equal((await findRow("runs", { id: "run_top" })).agentId, "ag_main");
  assert.equal((await findRow("runs", { id: "run_sub" })).agentId, "ag_child");
  assert.equal((await findRow("runs", { id: "run_bad" })).agentId, "");
  await updateRows("runs", { id: "run_top" }, { agentId: "ag_y" });
  await up();
  assert.equal((await findRow("runs", { id: "run_top" })).agentId, "ag_y", "已有值不被覆盖");
});
