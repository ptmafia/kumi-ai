/**
 * 应用即扩展（spec 2026-10-06 §2.2 / §2.3）：app_installs 表与 sessions.appRef 列；应用数据见数据表资产（2026-10-07）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, findRows, updateRows } from "./helpers/db.ts";

await setupTestDb("apps-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const workspaceId = "ws_apps_mig";
await seedWorkspace({ workspaceId, userId: "u_apps", name: "Apps" });

const install = (id: string, userId = "u_apps") => ({
  id,
  workspaceId,
  userId,
  appRef: "res:artifact_1",
  pinned: true,
  position: 0,
  grantedScopes: JSON.stringify(["data.user"]),
  revokedScopes: "[]",
  grantedVersion: 1,
  agentBindings: JSON.stringify({ writer: "agent_1" }),
  toolAgents: "[]",
  createdAt: now(),
  updatedAt: now(),
});

test("app_installs：写入读回；同一用户同一应用只能有一条", async () => {
  await insertRow("app_installs", install("inst_1"));
  const row = await findRow("app_installs", { id: "inst_1" });
  assert.equal(row.appRef, "res:artifact_1");
  assert.equal(row.pinned, true);
  assert.deepEqual(JSON.parse(row.agentBindings), { writer: "agent_1" });
  await assert.rejects(insertRow("app_installs", install("inst_dup")));
  await insertRow("app_installs", install("inst_2", "u_other"));
  assert.equal((await findRows("app_installs", { appRef: "res:artifact_1" })).length, 2);
});

test("应用数据（资产模型后是数据表资产）：asset_tables 按 (workspaceId, appRef, userId) 唯一；table_rows 按 (tableId, key) 唯一", async () => {
  await insertRow("asset_tables", { id: "tabled_1", workspaceId, appRef: "res:artifact_1", scope: "user", userId: "u_apps" });
  await assert.rejects(insertRow("asset_tables", { id: "tabled_2", workspaceId, appRef: "res:artifact_1", scope: "user", userId: "u_apps" }));
  await insertRow("table_rows", { tableId: "tabled_1", key: "k", value: '"mine"', size: 6, updatedAt: now() });
  await assert.rejects(insertRow("table_rows", { tableId: "tabled_1", key: "k", value: '"again"', size: 7, updatedAt: now() }));
  assert.equal((await findRow("table_rows", { tableId: "tabled_1", key: "k" })).value, '"mine"');
});

test("sessions.appRef：可写可空", async () => {
  await insertRow("sessions", { id: "s_app", workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  assert.equal((await findRow("sessions", { id: "s_app" })).appRef ?? null, null);
  await updateRows("sessions", { id: "s_app" }, { appRef: "res:artifact_1" });
  assert.equal((await findRow("sessions", { id: "s_app" })).appRef, "res:artifact_1");
});

test("迁移幂等：对已迁移的库再执行一次 up 不报错", async () => {
  const { Apps1758000009000 } = await import("../server/db/migrations/1758000009000-Apps.ts");
  const { getDataSource } = await import("../server/db/data-source.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new Apps1758000009000().up(q);
  } finally {
    await q.release();
  }
});
