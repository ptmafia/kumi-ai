import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 系统集成最近一次成功取数（server/integrations/usage.ts；乔布斯评审 P2-9）：一张表 integration_usage，一个集成一行。
 * 写法同 1758000071500-HomeToday：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class IntegrationUsage1758000073200 implements MigrationInterface {
  name = "IntegrationUsage1758000073200";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='integration_usage'`)).length > 0 : await q.hasTable("integration_usage");
    if (!exists) await q.query(`CREATE TABLE "integration_usage"("integrationId" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "lastUsedAt" ${MS} NOT NULL)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_integration_usage_ws ON "integration_usage"("workspaceId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "integration_usage"`);
  }
}
