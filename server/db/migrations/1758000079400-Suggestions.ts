import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 缺什么自己提（流 g，server/suggestions/service.ts，docs/superpowers/specs/2026-10-26-g-design.md §8）：
 *   - suggestions：一件 Kumi 补得上的事一行（工作空间 + 种类 + 键唯一）——叫法、内容、状态（open / building / done / failed / dismissed / muted）、
 *     先不到哪天、这一轮从什么时候算、补上用的搭建会话与回执、建出来的东西；
 *   - suggestion_hits：碰到一次一行（建议 + 运行唯一：每次运行只算一次），只存人、会话、运行、时间，不存原话。
 * 写法同 1758000079000-DecisionReceipts：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class Suggestions1758000079400 implements MigrationInterface {
  name = "Suggestions1758000079400";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const has = async (t: string) => (d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t));
    if (!(await has("suggestions")))
      await q.query(
        `CREATE TABLE "suggestions"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "kind" TEXT NOT NULL, "key" TEXT NOT NULL, "term" TEXT NOT NULL, "detail" TEXT NOT NULL, ` +
          `"wishedBy" TEXT NULL, "status" TEXT NOT NULL, "until" ${MS} NULL, "since" ${MS} NOT NULL, "fillSessionId" TEXT NULL, "receiptId" TEXT NULL, "decidedBy" TEXT NULL, "decidedAt" ${MS} NULL, ` +
          `"doneAt" ${MS} NULL, "result" TEXT NULL, "firstSeenAt" ${MS} NOT NULL, "lastSeenAt" ${MS} NOT NULL)`,
      );
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_suggestions_key ON "suggestions"("workspaceId", "kind", "key")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_suggestions_status ON "suggestions"("workspaceId", "status")`);
    if (!(await has("suggestion_hits")))
      await q.query(`CREATE TABLE "suggestion_hits"("id" TEXT NOT NULL PRIMARY KEY, "workspaceId" TEXT NOT NULL, "suggestionId" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "runId" TEXT NOT NULL, "userId" TEXT NOT NULL, "at" ${MS} NOT NULL)`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_suggestion_hits_run ON "suggestion_hits"("suggestionId", "runId")`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_suggestion_hits_session ON "suggestion_hits"("workspaceId", "sessionId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "suggestion_hits"`);
    await q.query(`DROP TABLE IF EXISTS "suggestions"`);
  }
}
