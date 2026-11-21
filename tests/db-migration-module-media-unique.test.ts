/** module_media 每份页面每张图只登记一行：迁移 1758000080400 先去重再建 (ownerAssetId, sha256) 唯一索引；storeMedia 并发存同一张图只留一行。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("module-media-unique");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { ModuleMediaUnique1758000080400 } = await import("../server/db/migrations/1758000080400-ModuleMediaUnique.ts");

async function indexNames(table: string): Promise<string[]> {
  const ds = getDataSource();
  if (ds.options.type === "better-sqlite3") return ((await ds.query(`PRAGMA index_list(${table})`)) as any[]).map((r) => r.name);
  return ((await ds.query(`SELECT indexname FROM pg_indexes WHERE tablename = $1`, [table])) as any[]).map((r) => r.indexname);
}

const row = (id: string, owner: string, sha: string) => [id, "ws_mmu", owner, sha, "image/png", 10, Date.now()];
const insert = (r: unknown[]) => {
  const ds = getDataSource();
  const p = ds.options.type === "better-sqlite3" ? "?, ?, ?, ?, ?, ?, ?" : "$1, $2, $3, $4, $5, $6, $7";
  return ds.query(`INSERT INTO "module_media"("id", "workspaceId", "ownerAssetId", "sha256", "mime", "bytes", "createdAt") VALUES (${p})`, r);
};

test("迁移：有重复行的库也能建唯一索引（同一页面同一张图留一行），可重复执行", async () => {
  assert.ok((await indexNames("module_media")).includes("uq_module_media_owner_sha"));
  const ds = getDataSource();
  // 模拟升级前的开发库：去掉索引、插入重复行
  await ds.query(`DROP INDEX IF EXISTS uq_module_media_owner_sha`);
  const sha = "a".repeat(64);
  await insert(row("mm_1", "lp_x", sha));
  await insert(row("mm_2", "lp_x", sha));
  await insert(row("mm_3", "lp_y", sha));
  const q = ds.createQueryRunner();
  try {
    await new ModuleMediaUnique1758000080400().up(q);
    await new ModuleMediaUnique1758000080400().up(q);
  } finally {
    await q.release();
  }
  assert.equal(await countRows("module_media", { ownerAssetId: "lp_x" }), 1);
  assert.equal(await countRows("module_media", { ownerAssetId: "lp_y" }), 1);
  assert.ok((await indexNames("module_media")).includes("uq_module_media_owner_sha"));
  await assert.rejects(insert(row("mm_4", "lp_x", sha)), "唯一索引拦住重复登记");
});

test("storeMedia：并发存同一张图只登记一行", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_mmu2", userId: "u_mmu2" });
  const { storeMedia } = await import("../server/landing-pages/media.ts");
  // 图片登记在一份真的资产名下（2026-11-19 起图片是资产，引用它的资产要存在）
  await (await import("../server/assets/repo.ts")).createAsset(ctx, "landing_page", "并发", null, { id: "lp_concurrent" });
  const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  const out = await Promise.all(Array.from({ length: 6 }, () => storeMedia(ctx, "lp_concurrent", PNG)));
  assert.equal(new Set(out.map((o) => o.url)).size, 1);
  assert.equal(await countRows("module_media", { ownerAssetId: "lp_concurrent" }), 1);
});
