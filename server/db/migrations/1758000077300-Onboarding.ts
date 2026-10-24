import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 对话式上手（server/onboarding/service.ts，shared/onboarding.ts）：一张表 onboarding，一人一个工作空间一行——上手会话、走到哪一步、
 * 建会话时的界面语言，与埋点用的三个时间（第一个真实答案、第一次提问、走完）。写法同 1758000076000-SkillEnv：建表前查存在，可重复执行。只写 sqlite 与 pg。
 */
export class Onboarding1758000077300 implements MigrationInterface {
  name = "Onboarding1758000077300";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='onboarding'`)).length > 0 : await q.hasTable("onboarding");
    if (!exists)
      await q.query(
        `CREATE TABLE "onboarding"("workspaceId" TEXT NOT NULL, "userId" TEXT NOT NULL, "sessionId" TEXT NULL, "track" TEXT NOT NULL, "state" TEXT NOT NULL, "locale" TEXT NOT NULL, ` +
          `"createdAt" ${MS} NOT NULL, "updatedAt" ${MS} NOT NULL, "firstAnswerAt" ${MS} NULL, "firstQuestionAt" ${MS} NULL, "finishedAt" ${MS} NULL, PRIMARY KEY ("workspaceId", "userId"))`,
      );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "onboarding"`);
  }
}
