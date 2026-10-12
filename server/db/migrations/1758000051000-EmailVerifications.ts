import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 邮箱验证链接（server/email-verify.ts）：注册、改邮箱、在账号设置里重新发送时各发一条。
 * 链接里的令牌是「id.密文」：id 用来查这一行，密文只存 sha256（tokenHash），比对用常量时间；
 * 绑定发出时的邮箱（改过邮箱后旧链接作废），24 小时过期，用过即作废（usedAt）。
 * users.emailVerifiedAt 在计费迁移（1758000050000-Billing）里已经加好，这里只建表。新增表，幂等。
 */
export class EmailVerifications1758000051000 implements MigrationInterface {
  name = "EmailVerifications1758000051000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(128)" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='email_verifications'")).length > 0
        : await q.hasTable("email_verifications");
    if (!exists)
      await q.query(`CREATE TABLE ${Q("email_verifications")}(${[
        c("id", `${KEY} PRIMARY KEY`),
        c("userId", `${KEY} NOT NULL`),
        c("email", `${d === "mysql" ? "VARCHAR(200)" : "TEXT"} NOT NULL`),
        c("tokenHash", `${d === "mysql" ? "VARCHAR(64)" : "TEXT"} NOT NULL`),
        c("createdAt", `${MS} NOT NULL`),
        c("expiresAt", `${MS} NOT NULL`),
        c("usedAt", `${MS}`),
        `FOREIGN KEY (${Q("userId")}) REFERENCES ${Q("users")}(${Q("id")}) ON DELETE CASCADE`,
      ].join(",")})`);
    const on = `${Q("email_verifications")}(${Q("userId")},${Q("createdAt")})`;
    try {
      await q.query(d === "mysql" ? `CREATE INDEX idx_email_verifications_user ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON ${on}`);
    } catch (e: any) {
      if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE IF EXISTS ${QUOTE}email_verifications${QUOTE}`);
  }
}
