import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 「等你处理」的回执（server/decisions/service.ts，shared/decisions.ts）：一张表 decision_receipts，一次拍板一行——拍的是哪件、哪个按钮、
 * 写成什么、怎么撤回、撤回了没有、来源后来补写的结果、「先不」到什么时候。写法同 1758000077300-Onboarding：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class DecisionReceipts1758000079000 implements MigrationInterface {
  name = "DecisionReceipts1758000079000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='decision_receipts'`)).length > 0 : await q.hasTable("decision_receipts");
    if (!exists)
      await q.query(
        `CREATE TABLE "decision_receipts"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "userId" TEXT NOT NULL, "itemId" TEXT NOT NULL, "kind" TEXT NOT NULL, "actionId" TEXT NOT NULL, ` +
          `"title" TEXT NOT NULL, "done" TEXT NOT NULL, "revert" TEXT NULL, "revertDelay" INTEGER NOT NULL DEFAULT 0, "revertedAt" ${MS} NULL, "result" TEXT NULL, "until" ${MS} NULL, "link" TEXT NULL, "createdAt" ${MS} NOT NULL)`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_decision_receipts_user ON "decision_receipts"("workspaceId", "userId", "createdAt")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_decision_receipts_item ON "decision_receipts"("workspaceId", "userId", "itemId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "decision_receipts"`);
  }
}
