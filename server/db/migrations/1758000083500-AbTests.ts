import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * A/B 测试（计划 2026-11-22-ptengine-native Task 19；设计 2026-11-22-ptengine-native-design.md §4.5）：新表 ab_tests，资产类型 ab_test 的明细（id = 资产 id）。
 * - pageId 来源落地页；activePageId 只在测试没结束、也不在回收站时等于 pageId，否则为 null——唯一索引 uq_ab_tests_active 保证同一页同时只有一个
 *   没结束的测试（检查点 CP-11；两种库的唯一索引里 NULL 互不相等，结束的不冲突）；
 * - profileAssetId / sid / engageVersion（v5 | v4）建测试时按前提检查定下、之后不变；engageId 是 Ptengine 体验记录编号（发布后才有）；
 * - 版本 B 草稿在对象存储（variantDraftSha / variantDraftSize），variantDraftRev 是它的修订号（条件写）；baseVersion = 建测试时页面线上的版本；
 * - settings 是设置 JSON（shared/abtests/schema.ts，没有受众）；idemKey 是发布的幂等键（资产 id + 版本 B 修订号，Task 22），唯一；
 * - stage / error：进行中各阶段的位置与最近一次错误（JSON）；planId / origin：来源企划、来源建议。
 * 写法同 1758000082000：建表前查存在、索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class AbTests1758000083500 implements MigrationInterface {
  name = "AbTests1758000083500";

  private async hasTable(q: QueryRunner, table: string): Promise<boolean> {
    return q.connection.options.type === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`)).length > 0 : q.hasTable(table);
  }

  public async up(q: QueryRunner): Promise<void> {
    const MS = q.connection.options.type === "postgres" ? "BIGINT" : "INTEGER";
    if (!(await this.hasTable(q, "ab_tests")))
      await q.query(
        `CREATE TABLE "ab_tests"("id" VARCHAR(64) NOT NULL PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "pageId" VARCHAR(64) NOT NULL, "activePageId" VARCHAR(64) NULL, ` +
          `"profileAssetId" VARCHAR(64) NOT NULL, "sid" VARCHAR(32) NOT NULL, "engageId" VARCHAR(64) NULL, "engageVersion" VARCHAR(8) NOT NULL, ` +
          `"status" VARCHAR(16) NOT NULL, "stage" VARCHAR(32) NULL, "error" TEXT NULL, ` +
          `"variantDraftSha" VARCHAR(64) NOT NULL, "variantDraftSize" INTEGER NOT NULL DEFAULT 0, "variantDraftRev" INTEGER NOT NULL DEFAULT 1, "baseVersion" INTEGER NOT NULL, ` +
          `"settings" TEXT NOT NULL, "idemKey" VARCHAR(128) NULL, "planId" VARCHAR(64) NULL, "origin" VARCHAR(160) NULL, ` +
          `"createdBy" VARCHAR(64) NOT NULL, "createdAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL, "publishedAt" ${MS} NULL, "endedAt" ${MS} NULL)`,
      );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ab_tests_active ON "ab_tests"("activePageId")`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ab_tests_idem ON "ab_tests"("idemKey")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_ab_tests_page ON "ab_tests"("workspaceId", "pageId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_ab_tests_page`);
    await q.query(`DROP INDEX IF EXISTS uq_ab_tests_idem`);
    await q.query(`DROP INDEX IF EXISTS uq_ab_tests_active`);
    await q.query(`DROP TABLE IF EXISTS "ab_tests"`);
  }
}
