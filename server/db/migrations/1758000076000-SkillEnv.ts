import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 技能的环境变量（feat/skill-env，server/skill-env.ts）：两张新表。
 *   skill_env_values    技能 × 变量名 × 范围（userId 空串 = 工作空间共用）一行，值加密
 *   skill_env_consents  某人同意过「这个技能的脚本拿到这组环境变量」（第一次带着环境变量执行时的确认）
 * 写法同 1758000073200-IntegrationUsage：建表前查存在，索引 IF NOT EXISTS，可重复执行。只写 sqlite 与 pg。
 */
export class SkillEnv1758000076000 implements MigrationInterface {
  name = "SkillEnv1758000076000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    if (!(await exists("skill_env_values")))
      await q.query(
        `CREATE TABLE "skill_env_values"("skillId" TEXT NOT NULL, "name" TEXT NOT NULL, "userId" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "secret" TEXT NOT NULL, "updatedBy" TEXT NOT NULL, "updatedAt" ${MS} NOT NULL, PRIMARY KEY ("skillId", "name", "userId"))`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_skill_env_values_ws ON "skill_env_values"("workspaceId")`);
    if (!(await exists("skill_env_consents")))
      await q.query(
        `CREATE TABLE "skill_env_consents"("skillId" TEXT NOT NULL, "userId" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "varsKey" TEXT NOT NULL, "createdAt" ${MS} NOT NULL, PRIMARY KEY ("skillId", "userId"))`,
      );
    await q.query(`CREATE INDEX IF NOT EXISTS idx_skill_env_consents_ws ON "skill_env_consents"("workspaceId")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "skill_env_consents"`);
    await q.query(`DROP TABLE IF EXISTS "skill_env_values"`);
  }
}
