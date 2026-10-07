/**
 * 系统集成迁移（1758000026000）：asset_integrations、integration_credentials（integrationId + userId 一人一份）、oauth_states.data（可空）。三方言。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, countRows } from "./helpers/db.ts";

await setupTestDb("integrations-migration");
after(async () => {
  await teardownTestDb();
});
const { now } = await import("../server/store");
const { getDataSource } = await import("../server/db/data-source.ts");
const { Integrations1758000026000 } = await import("../server/db/migrations/1758000026000-Integrations.ts");
const workspaceId = "ws_int_mig";
await seedWorkspace({ workspaceId, userId: "u_im", name: "Int Mig" });

test("asset_integrations 与其他配置明细同形：config 大文本 + 可空的密钥列", async () => {
  await insertRow("asset_integrations", { id: "integrationd_1", config: JSON.stringify({ slug: "x", pad: "y".repeat(70_000) }), secret: null });
  const r = await findRow("asset_integrations", { id: "integrationd_1" });
  assert.equal(JSON.parse(r.config).pad.length, 70_000, "config 能存超过 64KB（mysql 是 LONGTEXT）");
  assert.equal(r.secret, null);
});

test("integration_credentials：integrationId + userId 唯一，同一个人重复插入报错", async () => {
  const row = { integrationId: "integration_1", userId: "u_im", workspaceId, secret: "enc", updatedAt: now() };
  await insertRow("integration_credentials", row);
  await insertRow("integration_credentials", { ...row, userId: "u_other" });
  await assert.rejects(insertRow("integration_credentials", row));
  assert.equal(await countRows("integration_credentials", { integrationId: "integration_1" }), 2);
  assert.equal(Number((await findRow("integration_credentials", { integrationId: "integration_1", userId: "u_im" })).updatedAt), row.updatedAt);
});

test("oauth_states.data 可空、能写能读", async () => {
  await insertRow("oauth_states", { state: "st_plain", workspaceId, resourceId: "mcp_1", userId: "u_im", expiresAt: now() + 1000 });
  await insertRow("oauth_states", { state: "st_data", workspaceId, resourceId: "integration_1", userId: "u_im", expiresAt: now() + 1000, data: JSON.stringify({ kind: "integration", scope: "user", verifier: "v" }) });
  assert.equal((await findRow("oauth_states", { state: "st_plain" })).data, null);
  assert.equal(JSON.parse((await findRow("oauth_states", { state: "st_data" })).data).verifier, "v");
});

test("迁移幂等：对已迁移的库再执行一次 up 不报错，数据不动", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new Integrations1758000026000().up(q);
  } finally {
    await q.release();
  }
  assert.equal(await countRows("integration_credentials", { integrationId: "integration_1" }), 2);
});
