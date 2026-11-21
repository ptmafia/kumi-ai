import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 企划、图片与设计规范资产的地基（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1、§3、§4、§5.1）：
 *   - plans / plan_versions：资产类型 plan（第三个官方模块）的草稿与版本（id = 资产 id）；
 *   - asset_design_specs：资产类型 design_spec 的明细（id = locatorId）；
 *   - module_media.fileAssetId：页面 / 表单 / 企划 / 设计规范引用的图片对应的图片资产（旧行为空，图片资产化时补上）。
 * 写法同 1758000080300：建表前查存在，加列前查列，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class PlanAndDesignSpec1758000080500 implements MigrationInterface {
  name = "PlanAndDesignSpec1758000080500";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) => (d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t));
    if (!(await exists("plans")))
      await q.query(`CREATE TABLE "plans"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "draft" TEXT NOT NULL, "draftRev" INTEGER NOT NULL DEFAULT 0, "stage" TEXT NOT NULL, "updatedAt" ${MS} NOT NULL)`);
    if (!(await exists("plan_versions")))
      await q.query(
        `CREATE TABLE "plan_versions"("planId" TEXT NOT NULL, "version" INTEGER NOT NULL, "workspaceId" TEXT NOT NULL, "draft" TEXT NOT NULL, "note" TEXT NULL, "createdBy" TEXT NOT NULL, "createdAt" ${MS} NOT NULL, PRIMARY KEY ("planId", "version"))`,
      );
    if (!(await exists("asset_design_specs")))
      await q.query(`CREATE TABLE "asset_design_specs"("id" TEXT NOT NULL PRIMARY KEY, "data" TEXT NOT NULL, "status" TEXT NOT NULL, "error" TEXT NULL, "updatedAt" ${MS} NOT NULL)`);
    const cols = d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("module_media")`)) as { name: string }[]).map((c) => c.name) : (await q.getTable("module_media"))?.columns.map((c) => c.name) ?? [];
    if (!cols.includes("fileAssetId")) await q.query(`ALTER TABLE "module_media" ADD COLUMN "fileAssetId" TEXT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_plans_ws ON "plans"("workspaceId")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_module_media_file ON "module_media"("fileAssetId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_module_media_file`);
    await q.query(`ALTER TABLE "module_media" DROP COLUMN "fileAssetId"`);
    await q.query(`DROP TABLE IF EXISTS "asset_design_specs"`);
    await q.query(`DROP TABLE IF EXISTS "plan_versions"`);
    await q.query(`DROP TABLE IF EXISTS "plans"`);
  }
}
