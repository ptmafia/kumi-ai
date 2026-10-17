import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * MCP 服务最近一次连不上（server/mcp-health.ts）：一张表 mcp_health，一个 MCP 连接一行，连上了就删。
 * 写法同 1758000073200-IntegrationUsage：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class McpHealth1758000073600 implements MigrationInterface {
  name = "McpHealth1758000073600";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='mcp_health'`)).length > 0 : await q.hasTable("mcp_health");
    if (!exists) await q.query(`CREATE TABLE "mcp_health"("mcpId" VARCHAR(64) NOT NULL PRIMARY KEY, "workspaceId" VARCHAR(64) NOT NULL, "problem" VARCHAR(32) NOT NULL, "reason" TEXT NOT NULL, "failedAt" ${MS} NOT NULL)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_mcp_health_ws ON "mcp_health"("workspaceId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "mcp_health"`);
  }
}
