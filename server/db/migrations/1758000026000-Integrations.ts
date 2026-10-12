import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 系统集成（docs/superpowers/specs/2026-10-07-integrations-design.md §2）：集成明细 asset_integrations（与其他配置类同形：config + 加密密钥列 = 全空间凭据）、
 * 每个人的凭据 integration_credentials（integrationId + userId 一人一份，加密信封）、oauth_states.data（通用 OAuth 存 PKCE verifier 与发起类型）。幂等。
 * 两张表的凭据列加密后可能超过 64 KB：pg / sqlite 的 TEXT 不限长。
 */
export class Integrations1758000026000 implements MigrationInterface {
  name = "Integrations1758000026000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (_n: number) => "TEXT";
    const BIG = "TEXT";
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const SECRET = "TEXT";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const index = async (name: string, t: string, cols: string[]) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      await q.query(`CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
    };
    await create("asset_integrations", [c("id", `${VC(64)} PRIMARY KEY`), c("config", `${BIG} NOT NULL`), c("secret", SECRET)]);
    await create("integration_credentials", [
      c("integrationId", `${VC(64)} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("secret", `${SECRET} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      `PRIMARY KEY (${Q("integrationId")}, ${Q("userId")})`,
    ]);
    await index("idx_integration_credentials_ws", "integration_credentials", ["workspaceId"]);
    const hasData =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info("oauth_states")`)) as { name: string }[]).some((x) => x.name === "data")
        : await q.hasColumn("oauth_states", "data");
    if (!hasData) await q.query(`ALTER TABLE ${Q("oauth_states")} ADD ${Q("data")} TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = '"';
    await q.query(`ALTER TABLE ${QUOTE}oauth_states${QUOTE} DROP COLUMN ${QUOTE}data${QUOTE}`);
    for (const t of ["integration_credentials", "asset_integrations"]) await q.query(`DROP TABLE ${QUOTE}${t}${QUOTE}`);
  }
}
