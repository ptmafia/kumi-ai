import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 学一下（docs/superpowers/specs/2026-10-26-l-design.md，server/learn/）：一张表 learn_items，学到的一条一行（同一次学一下同一个 batchId）——
 * 是什么、现在 / 学完 / 以后、原话与段号、去哪（route）、状态、写进了哪（target JSON，撤回按它）、成员的个人那份、谁定的。
 * 写法同 1758000079000-DecisionReceipts：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class LearnItems1758000079200 implements MigrationInterface {
  name = "LearnItems1758000079200";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='learn_items'`)).length > 0 : await q.hasTable("learn_items");
    if (!exists)
      await q.query(
        `CREATE TABLE "learn_items"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "batchId" TEXT NOT NULL, "idx" INTEGER NOT NULL, "userId" TEXT NOT NULL, "sessionId" TEXT NULL, ` +
          `"sourceName" TEXT NOT NULL, "sourceAssetId" TEXT NULL, "kind" TEXT NOT NULL, "route" TEXT NOT NULL, "status" TEXT NOT NULL, "title" TEXT NOT NULL, "before" TEXT NULL, "after" TEXT NOT NULL, ` +
          `"usage" TEXT NOT NULL, "quote" TEXT NOT NULL, "paragraph" INTEGER NULL, "input" TEXT NOT NULL, "target" TEXT NULL, "personalId" TEXT NULL, "error" TEXT NULL, "decidedBy" TEXT NULL, "decidedAt" ${MS} NULL, "createdAt" ${MS} NOT NULL)`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_learn_items_batch ON "learn_items"("workspaceId", "batchId")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_learn_items_status ON "learn_items"("workspaceId", "status")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "learn_items"`);
  }
}
