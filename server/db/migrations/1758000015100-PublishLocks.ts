import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * publish_locks：应用发布的跨实例互斥（同一作者同名应用同时只有一个发布在进行）。
 * 主键裁决抢锁，expiresAt 让崩溃实例留下的锁自动失效。三方言写法与 1758000011000-AppTokens.ts 一致，幂等。
 */
export class PublishLocks1758000015100 implements MigrationInterface {
  name = "PublishLocks1758000015100";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='publish_locks'")).length > 0
        : await q.hasTable("publish_locks");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("publish_locks")}(${[
      c("lockKey", `${d === "mysql" ? "VARCHAR(64)" : "TEXT"} PRIMARY KEY`),
      c("holder", `${KEY} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
    ].join(",")})`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}publish_locks${QUOTE}`);
  }
}
