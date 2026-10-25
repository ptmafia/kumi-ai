import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 首页「今天」的「昨天的数」（h 流 2.1，无配置也有内容）：home_today 加一列 pulse（JSON 文本，可空，shared/today.ts TodayPulse[]）。
 * 加列前查有没有，可重复执行。只写 sqlite 与 pg。
 */
export class HomeTodayPulse1758000078300 implements MigrationInterface {
  name = "HomeTodayPulse1758000078300";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const has = d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("home_today")`)) as { name: string }[]).some((x) => x.name === "pulse") : await q.hasColumn("home_today", "pulse");
    if (!has) await q.query(`ALTER TABLE "home_today" ADD "pulse" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "home_today" DROP COLUMN "pulse"`);
  }
}
