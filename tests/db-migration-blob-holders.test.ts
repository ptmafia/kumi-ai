/**
 * 文件正文持有人迁移（1758000064000-BlobHolders，产品稳定性审查 C1）：建表；可重复执行；up → down → up；
 * 回填：已有文件资产的当前正文与历史版本正文，按创建人 / 最后修改人 / 版本记录人登记为持有人，迁移后照常可读；坏快照不让迁移失败。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("blob-holders-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource, repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { BlobHolders1758000064000 } = await import("../server/db/migrations/1758000064000-BlobHolders.ts");
// 版本快照后来搬进了对象存储（1758000080800）：重跑这个旧迁移前先回到当时的表结构，跑完再搬回去
const { AssetContentBlobs1758000080800 } = await import("../server/db/migrations/1758000080800-AssetContentBlobs.ts");
const { storeAssetBytes, readAssetFile } = await import("../server/engine/assets");
const { addResource, updateResource } = await import("../server/store");

const withRunner = async <T>(fn: (q: import("typeorm").QueryRunner) => Promise<T>): Promise<T> => {
  const q = getDataSource().createQueryRunner();
  try {
    return await fn(q);
  } finally {
    await q.release();
  }
};

test("建表；up 可重复执行；down 后再 up", async () => {
  assert.ok(await withRunner((q) => q.hasTable("blob_holders")));
  await withRunner((q) => new AssetContentBlobs1758000080800().down(q));
  await withRunner((q) => new BlobHolders1758000064000().up(q));
  await withRunner((q) => new BlobHolders1758000064000().down(q));
  assert.equal(await withRunner((q) => q.hasTable("blob_holders")), false);
  await withRunner((q) => new BlobHolders1758000064000().up(q));
  await withRunner((q) => new BlobHolders1758000064000().up(q));
  assert.ok(await withRunner((q) => q.hasTable("blob_holders")));
  await withRunner((q) => new AssetContentBlobs1758000080800().up(q));
});

test("回填：迁移前就有的文件资产（当前与历史版本）迁移后照常可读；坏快照跳过", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_bh_mig", userId: "u_bh_mig" });
  const v1 = Buffer.from("第一版");
  const s1 = await storeAssetBytes(ctx, v1);
  const a = await addResource(ctx, "artifact", "报表.csv", { format: "file", content: "", fileName: "报表.csv", mimeType: "text/csv", size: v1.byteLength, sha: s1, description: "", agentId: "", sessionId: "" });
  const v2 = Buffer.from("第二版");
  const s2 = await storeAssetBytes(ctx, v2);
  await updateResource(ctx, a.id, a.name, { ...a.data, sha: s2, size: v2.byteLength });
  await withRunner((q) => new AssetContentBlobs1758000080800().down(q));
  const pg = getDataSource().options.type === "postgres";
  const ph = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => (pg ? "$" + i : "?")).join(", ");
  await withRunner((q) =>
    q.query(`INSERT INTO "asset_versions" ("id", "assetId", "workspaceId", "version", "name", "snapshot", "createdAt", "createdBy") VALUES (${ph})`, ["ver_bad", a.id, ctx.workspaceId, 99, "坏", "{不是 JSON", 1, "u_bh_mig"]),
  );
  // 模拟迁移前：持有表是空的
  await withRunner((q) => new BlobHolders1758000064000().down(q));
  await withRunner((q) => new BlobHolders1758000064000().up(q));
  await withRunner((q) => new AssetContentBlobs1758000080800().up(q));
  const holders = await repo(E.BlobHolders).find({ where: { workspaceId: ctx.workspaceId } });
  assert.deepEqual(new Set(holders.map((h) => h.sha)), new Set([s1, s2]));
  assert.ok(holders.every((h) => h.userId === "u_bh_mig" && typeof h.createdAt === "number"));
  assert.equal((await readAssetFile(ctx, a.id)).bytes.toString(), "第二版");
  assert.equal((await readAssetFile(ctx, a.id, s1)).bytes.toString(), "第一版");
});
