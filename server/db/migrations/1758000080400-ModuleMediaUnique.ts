import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * module_media 每份页面的每张图只登记一行（同一张图并发存时，多进程部署下进程内串行不够）：(ownerAssetId, sha256) 唯一索引。
 * 先删掉已有的重复行（同一页面同一 sha 只留 id 最小的一行；回收按「还有没有登记」判断，留一行语义不变），再建索引，开发库里有重复也不会失败。
 * 写法同 1758000080300：IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class ModuleMediaUnique1758000080400 implements MigrationInterface {
  name = "ModuleMediaUnique1758000080400";

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "module_media" WHERE "id" NOT IN (SELECT MIN("id") FROM "module_media" GROUP BY "ownerAssetId", "sha256")`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_module_media_owner_sha ON "module_media"("ownerAssetId", "sha256")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS uq_module_media_owner_sha`);
  }
}
