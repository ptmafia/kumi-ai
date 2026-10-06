/** 迁移 1758000013000：库里已有重复上架行时先去重再建唯一索引，不让启动失败（第三轮审查 I4）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRows } from "./helpers/db.ts";

await setupTestDb("apps-hardening-mig");
after(teardownTestDb);

const row = (id: string, status: string, listedAt: number) => ({
  id, sourceAppId: "artifact_dup", sourceWorkspaceId: "ws", sourceVersion: 1, name: "n", description: "", manifest: "{}", iconData: null,
  bundleSha: "a".repeat(64), scriptName: `s-${id}`, url: "https://x/", ownerId: "u", ownerName: "u", status, listedBy: "u", listedAt, updatedAt: listedAt,
});

test("已有同一应用的重复上架行：保留上架中且最早的一条，其余改掉 sourceAppId，再建唯一索引", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { AppsHardening1758000013000 } = await import("../server/db/migrations/1758000013000-AppsHardening.ts");
  const q = getDataSource().createQueryRunner();
  try {
    const d = getDataSource().options.type;
    await q.query(d === "mysql" ? "DROP INDEX uq_store_listings_source ON `store_listings`" : 'DROP INDEX IF EXISTS "uq_store_listings_source"');
    await insertRow("store_listings", row("l_late", "listed", 200));
    await insertRow("store_listings", row("l_early", "listed", 100));
    await insertRow("store_listings", row("l_off", "delisted", 50));
    await new AppsHardening1758000013000().up(q);
    const rows = await findRows("store_listings", {});
    const keep = rows.filter((r: any) => r.sourceAppId === "artifact_dup");
    assert.deepEqual(keep.map((r: any) => r.id), ["l_early"]);
    assert.equal(rows.length, 3, "重复行保留（脚本还在线），只是不再占用唯一键");
    await assert.rejects(insertRow("store_listings", row("l_new", "listed", 300)), "唯一索引已建好");
  } finally {
    await q.release();
  }
});
