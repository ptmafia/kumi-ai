import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页组件是资产（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §16）：
 * lp_components 是资产类型 lp_component 的明细（id = 资产 id），存 v4 库组件目录项；landing_page_components 记落地页引用了哪些组件 / 表单。
 * 另给 landing_page_versions 加 trackKeys（这一版信标收的埋点名 / 表单公开码白名单，JSON；发布时由版本源算出）。
 * 写法同 1758000080200：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class LpComponents1758000080300 implements MigrationInterface {
  name = "LpComponents1758000080300";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) => (d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t));
    if (!(await exists("lp_components")))
      await q.query(
        `CREATE TABLE "lp_components"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "html" TEXT NOT NULL, "css" TEXT NOT NULL, "js" TEXT NOT NULL, ` +
          `"settingsSchema" TEXT NOT NULL, "defaultSettings" TEXT NOT NULL, "thumbnail" TEXT NULL, "updatedAt" ${MS} NOT NULL)`,
      );
    if (!(await exists("landing_page_components")))
      await q.query(`CREATE TABLE "landing_page_components"("pageId" TEXT NOT NULL, "componentId" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, PRIMARY KEY ("pageId", "componentId"))`);
    const cols = d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("landing_page_versions")`)) as { name: string }[]).map((c) => c.name) : (await q.getTable("landing_page_versions"))?.columns.map((c) => c.name) ?? [];
    if (!cols.includes("trackKeys")) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "trackKeys" TEXT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_landing_page_components_component ON "landing_page_components"("componentId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "landing_page_components"`);
    await q.query(`DROP TABLE IF EXISTS "lp_components"`);
    await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "trackKeys"`);
  }
}
