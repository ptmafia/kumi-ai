/**
 * 回归：retention 在 initDb 之前就被静态 import（ontology/import.ts 等就是这样）时，回收与 releaseBlob 照常工作。
 * 之前 retention 在模块顶层把实体装进数组，那时实体还是 undefined，真实服务里一律抛「No metadata for "undefined" was found.」。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";

// 先 import retention（实体尚未初始化），再建库
const { runRetention, releaseBlob } = await import("../server/engine/retention");
const { setupTestDb, teardownTestDb, seedWorkspace } = await import("./helpers/db.ts");

await setupTestDb("retention_order");
after(async () => {
  await teardownTestDb();
});
await seedWorkspace({ workspaceId: "ws_ro", userId: "u_ro", name: "RO" });

test("initDb 之前 import 的 retention：releaseBlob 与 runRetention 不抛错", async () => {
  await assert.doesNotReject(() => releaseBlob("ws_ro", "0".repeat(64)));
  await assert.doesNotReject(() => runRetention({ days: 90 }));
});
