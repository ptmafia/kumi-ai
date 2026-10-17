import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 质量把关按天的命中计数（server/engine/quality/telemetry.ts；设计 §3.7）：一张表 quality_daily，主键（day, checkId, action）。
 * 写法同 1758000073200-IntegrationUsage：建表前查存在，可重复执行。只写 sqlite 与 pg。
 */
export class QualityDaily1758000075000 implements MigrationInterface {
  name = "QualityDaily1758000075000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const exists = d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='quality_daily'`)).length > 0 : await q.hasTable("quality_daily");
    if (!exists) await q.query(`CREATE TABLE "quality_daily"("day" VARCHAR(10) NOT NULL, "checkId" VARCHAR(64) NOT NULL, "action" VARCHAR(16) NOT NULL, "n" INTEGER NOT NULL DEFAULT 0, PRIMARY KEY ("day", "checkId", "action"))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "quality_daily"`);
  }
}
