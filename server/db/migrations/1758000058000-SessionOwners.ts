import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话所有权租约（pi-durable 迁移基础批 B1，docs/superpowers/plans/2026-10-13-pi-durable-migration.md §5.1）：
 *   session_owners  每个 durable 会话一行（主键 sessionId）：当前持有者 ownerInstance、单调递增的 epoch、
 *                   租约到期时刻 leaseUntil。DurableDbStorage 每次提交在同一事务里按 (sessionId, ownerInstance, epoch)
 *                   条件更新这一行，影响 0 行就拒绝（fencing）。释放只把 leaseUntil 清零、不删行，epoch 永不回退。
 * 写法同 1758000007000-SessionStore：建表前查存在，可重复执行。
 */
export class SessionOwners1758000058000 implements MigrationInterface {
  name = "SessionOwners1758000058000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const QUOTE = '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='session_owners'`)).length > 0
        : await q.hasTable("session_owners");
    if (!exists) {
      await q.query(`CREATE TABLE ${Q("session_owners")}(${[
        c("sessionId", "TEXT NOT NULL PRIMARY KEY"),
        c("ownerInstance", "TEXT NOT NULL"),
        c("epoch", `${MS} NOT NULL`),
        c("leaseUntil", `${MS} NOT NULL`),
        c("updatedAt", `${MS} NOT NULL`),
      ].join(", ")})`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "session_owners"`);
  }
}
