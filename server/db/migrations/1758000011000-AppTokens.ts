import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用令牌（docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md §4.3 / §8.3）：工具后端回调 Studio 的短期令牌。
 * 只存 sha256；绑定空间、用户、应用与签发时的权限。幂等。
 */
export class AppTokens1758000011000 implements MigrationInterface {
  name = "AppTokens1758000011000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='app_tokens'")).length > 0
        : await q.hasTable("app_tokens");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("app_tokens")}(${[
      c("tokenHash", `${d === "mysql" ? "VARCHAR(64)" : "TEXT"} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("userId", `${KEY} NOT NULL`),
      c("appRef", `${KEY} NOT NULL`),
      c("scopes", "TEXT NOT NULL"),
      c("expiresAt", `${MS} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ].join(",")})`);
    const on = `${Q("app_tokens")}(${Q("expiresAt")})`;
    await q.query(d === "mysql" ? `CREATE INDEX idx_app_tokens_expires ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_app_tokens_expires ON ${on}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}app_tokens${QUOTE}`);
  }
}
