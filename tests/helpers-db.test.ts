import test, { after } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("helpers");
after(async () => { await teardownTestDb(); });

test("DATA_DIR 一律落在系统临时目录，任何方言都不碰 ./data", () => {
  assert.ok(process.env.DATA_DIR?.startsWith(tmpdir()), process.env.DATA_DIR);
});

test("seedWorkspace 建出用户、工作空间与 owner 成员关系", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_h1", userId: "u_h1" });
  assert.deepEqual(ctx, { workspaceId: "ws_h1", userId: "u_h1", role: "owner" });
  assert.equal(await countRows("memberships"), 1);
});

test("在测试自己的 tx() 里调用夹具，随事务一起回滚（Task 4B 语义）", async () => {
  const { tx } = await import("../server/db/data-source.ts");
  const before = await countRows("workspaces");
  await assert.rejects(tx(async () => {
    await seedWorkspace({ workspaceId: "ws_h2", userId: "u_h2" });
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(await countRows("workspaces"), before);
});
