import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 成员邀请（生产加固 2026-10-07，安全审查 C1）：所有者不再用自己设的密码建账号、也不再静默复用已有账号
 * （那会让预先注册了别人邮箱的攻击者直接进入任何邀请这个邮箱的空间）。改成一次性邀请链接：
 * 只存 token 的 sha256，绑定邮箱与角色，7 天过期，接受后作废。新增表，滚动发布期间旧代码不受影响。幂等。
 */
export class Invites1758000016000 implements MigrationInterface {
  name = "Invites1758000016000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(128)" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='invites'")).length > 0
        : await q.hasTable("invites");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("invites")}(${[
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("email", `${d === "mysql" ? "VARCHAR(200)" : "TEXT"} NOT NULL`),
      c("role", `${KEY} NOT NULL`),
      c("tokenHash", `${d === "mysql" ? "VARCHAR(64)" : "TEXT"} NOT NULL UNIQUE`),
      c("invitedBy", `${KEY} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("expiresAt", `${MS} NOT NULL`),
      c("acceptedAt", `${MS}`),
      c("acceptedBy", `${KEY}`),
      c("revokedAt", `${MS}`),
      `FOREIGN KEY (${Q("workspaceId")}) REFERENCES ${Q("workspaces")}(${Q("id")}) ON DELETE CASCADE`,
    ].join(",")})`);
    const on = `${Q("invites")}(${Q("workspaceId")},${Q("email")})`;
    await q.query(d === "mysql" ? `CREATE INDEX idx_invites_workspace_email ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_invites_workspace_email ON ${on}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}invites${QUOTE}`);
  }
}
