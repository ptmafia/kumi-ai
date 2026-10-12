import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * session_sandboxes：会话的内置 E2B 沙箱 id。沙箱跨实例、跨重启复用（Sandbox.connect），
 * 部署 / 换实例不再让会话丢掉沙箱里的文件与开发服务器；删除会话时据此 kill 沙箱。
 * 两种方言写法与 1758000011000-AppTokens.ts 一致，幂等。
 */
export class SessionSandboxes1758000015000 implements MigrationInterface {
  name = "SessionSandboxes1758000015000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = "TEXT";
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const QUOTE = '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='session_sandboxes'")).length > 0
        : await q.hasTable("session_sandboxes");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("session_sandboxes")}(${[
      c("sessionId", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("provider", `${KEY} NOT NULL`),
      c("sandboxId", `${KEY} NOT NULL`),
      c("template", `${KEY} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ].join(",")})`);
    const on = `${Q("session_sandboxes")}(${Q("workspaceId")})`;
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_session_sandboxes_ws ON ${on}`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = '"';
    await q.query(`DROP TABLE ${QUOTE}session_sandboxes${QUOTE}`);
  }
}
