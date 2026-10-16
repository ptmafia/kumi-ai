import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 首页「今天」（server/today/service.ts，shared/today.ts）：一张表 home_today，一人一个工作空间一行——后台检测出的候选、降频与关掉的类、
 * 最近一次检测 / 全量检测 / 打开首页的时间。写法同 1758000070000-McpServer：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class HomeToday1758000071500 implements MigrationInterface {
  name = "HomeToday1758000071500";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='home_today'`)).length > 0 : await q.hasTable("home_today");
    if (!exists)
      await q.query(
        `CREATE TABLE "home_today"("workspaceId" TEXT NOT NULL, "userId" TEXT NOT NULL, "items" TEXT NOT NULL, "prefs" TEXT NOT NULL, "partial" INTEGER NOT NULL DEFAULT 0, ` +
          `"computedAt" ${MS} NULL, "fullAt" ${MS} NULL, "seenAt" ${MS} NOT NULL, "createdAt" ${MS} NOT NULL, PRIMARY KEY ("workspaceId", "userId"))`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_home_today_seen ON "home_today"("workspaceId", "seenAt")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "home_today"`);
  }
}
