import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话正文入库（spec §4 Phase 10，SESSION_STORE=db）：
 *   session_meta    —— 每个会话一行（createdAt / storageVersion）
 *   session_commits —— 提交日志：每次 Storage.commit 一行，writes 是 CommittedWrite[] 的 JSON，seq 是这批的首个序号。
 * 打开会话时按 seq 顺序回放到内存态（server/engine/db-session/storage.ts）。
 * 三方言写法与 1758000005000-Spans.ts 一致，幂等。
 */
export class SessionStore1758000007000 implements MigrationInterface {
  name = "SessionStore1758000007000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const has = async (table: string) =>
      d === "better-sqlite3"
        ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`)).length > 0
        : await q.hasTable(table);
    if (!(await has("session_meta"))) {
      await q.query(`CREATE TABLE ${Q("session_meta")}(${[
        c("sessionId", `${KEY} PRIMARY KEY`),
        c("workspaceId", `${KEY} NOT NULL`),
        c("createdAt", `${MS} NOT NULL`),
        c("storageVersion", "INTEGER NOT NULL"),
        c("updatedAt", `${MS} NOT NULL`),
      ].join(",")})`);
    }
    if (!(await has("session_commits"))) {
      await q.query(`CREATE TABLE ${Q("session_commits")}(${[
        c("sessionId", `${KEY} NOT NULL`),
        c("seq", `${MS} NOT NULL`),
        c("workspaceId", `${KEY} NOT NULL`),
        c("writes", `${BIG} NOT NULL`),
        c("timestamp", `${MS} NOT NULL`),
        `PRIMARY KEY (${Q("sessionId")}, ${Q("seq")})`,
      ].join(",")})`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}session_commits${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}session_meta${QUOTE}`);
  }
}
