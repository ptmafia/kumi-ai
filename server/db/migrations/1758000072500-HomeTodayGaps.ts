import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 首页「今天」没取到的数据写明是哪一类、哪个平台（fix/today-partial）：home_today 加一列 gaps（JSON 文本，可空，shared/today.ts TodayGap[]）。
 * 加列前查有没有，可重复执行。只写 sqlite 与 pg。
 */
export class HomeTodayGaps1758000072500 implements MigrationInterface {
  name = "HomeTodayGaps1758000072500";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const has = d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("home_today")`)) as { name: string }[]).some((x) => x.name === "gaps") : await q.hasColumn("home_today", "gaps");
    if (!has) await q.query(`ALTER TABLE "home_today" ADD "gaps" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "home_today" DROP COLUMN "gaps"`);
  }
}
