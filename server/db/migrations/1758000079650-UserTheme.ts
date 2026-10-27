import type { MigrationInterface, QueryRunner } from "typeorm";

/** 外观（暗色主题，docs/superpowers/specs/2026-10-26-dk-design.md §五）：users.theme，可空（空 = 按本机 / 系统）。写法同 1758000020000-UserLocale，幂等。 */
export class UserTheme1758000079650 implements MigrationInterface {
  name = "UserTheme1758000079650";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const has =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info("users")`)) as { name: string }[]).some((c) => c.name === "theme")
        : await q.hasColumn("users", "theme");
    if (has) return;
    await q.query(`ALTER TABLE "users" ADD "theme" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "users" DROP COLUMN "theme"`);
  }
}
