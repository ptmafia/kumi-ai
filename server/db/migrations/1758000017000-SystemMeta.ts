import type { MigrationInterface, QueryRunner } from "typeorm";

/** 系统级键值（生产加固 2026-10-07）：目前存主密钥指纹（server/key-check.ts）。新增表，幂等。 */
export class SystemMeta1758000017000 implements MigrationInterface {
  name = "SystemMeta1758000017000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='system_meta'")).length > 0
        : await q.hasTable("system_meta");
    if (exists) return;
    await q.query(
      `CREATE TABLE ${Q("system_meta")}(${Q("key")} ${d === "mysql" ? "VARCHAR(128)" : "TEXT"} PRIMARY KEY, ${Q("value")} TEXT NOT NULL, ${Q("updatedAt")} ${MS} NOT NULL)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}system_meta${QUOTE}`);
  }
}
