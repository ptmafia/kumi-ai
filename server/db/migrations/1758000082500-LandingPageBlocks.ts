import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页的区块与 Ptengine 区块配置（计划 2026-11-22-ptengine-native Task 12、检查点 CP-4；server/landing-pages/blocks.ts）：
 * - landing_page_versions 加 blocksSha：这一版的区块清单（区块名、选择器、对应企划段落）JSON 在对象存储里的 sha；没有区块为 NULL。
 *   版本不可变，存版本时写一次；之前的版本为 NULL（未上线，不回填）。
 * - 新表 landing_page_block_configs：一页一行，最近一次算出 / 写进档案的区块配置（输入摘要 inputSha、配置快照 configSha 在对象存储里、status、
 *   以谁的身份写 requestedBy、写成的时间、Ptengine 里现在是哪一版的哪份配置 writtenVersion / writtenConfigSha、接管别人配置的人与时间 takeoverBy / takeoverAt）。
 * 写法同 1758000082200：列已在就跳过，建表前查存在，可重复执行。只写 sqlite 与 pg。
 */
export class LandingPageBlocks1758000082500 implements MigrationInterface {
  name = "LandingPageBlocks1758000082500";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const MS = pg ? "BIGINT" : "INTEGER";
    if (!(await this.has(q, "landing_page_versions", "blocksSha"))) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "blocksSha" VARCHAR(64) NULL`);
    const exists = pg ? await q.hasTable("landing_page_block_configs") : (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='landing_page_block_configs'`)).length > 0;
    if (!exists)
      await q.query(
        `CREATE TABLE "landing_page_block_configs"("pageId" VARCHAR(64) NOT NULL PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "version" INTEGER NOT NULL, ` +
          `"profileAssetId" VARCHAR(64) NOT NULL, "sid" VARCHAR(32) NOT NULL, "url" TEXT NOT NULL, "inputSha" VARCHAR(64) NOT NULL, "configSha" VARCHAR(64) NOT NULL, "blocks" INTEGER NOT NULL DEFAULT 0, ` +
          `"status" VARCHAR(16) NOT NULL, "reason" VARCHAR(64) NULL, "requestedBy" VARCHAR(64) NULL, "writtenAt" ${MS} NULL, "writtenVersion" INTEGER NULL, "writtenConfigSha" VARCHAR(64) NULL, "takeoverBy" VARCHAR(64) NULL, "takeoverAt" ${MS} NULL, "updatedAt" ${MS} NOT NULL)`,
      );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "landing_page_block_configs"`);
    if (await this.has(q, "landing_page_versions", "blocksSha")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "blocksSha"`);
  }
}
