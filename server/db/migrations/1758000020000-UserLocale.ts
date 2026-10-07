import type { MigrationInterface, QueryRunner } from "typeorm";

/** 用户界面语言（国际化 2026-10-07）：users.locale，可空（空 = 跟随浏览器）。幂等。 */
export class UserLocale1758000020000 implements MigrationInterface {
  name = "UserLocale1758000020000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const has =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info("users")`)) as { name: string }[]).some((c) => c.name === "locale")
        : await q.hasColumn("users", "locale");
    if (has) return;
    await q.query(`ALTER TABLE ${QUOTE}users${QUOTE} ADD ${QUOTE}locale${QUOTE} ${d === "mysql" ? "VARCHAR(16)" : "TEXT"} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}users${QUOTE} DROP COLUMN ${QUOTE}locale${QUOTE}`);
  }
}
