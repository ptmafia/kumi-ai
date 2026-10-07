import type { MigrationInterface, QueryRunner } from "typeorm";

/** 分享链接与站内通知（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.1、§9.5）。新增表，幂等。 */
export class LinksAndNotifications1758000022000 implements MigrationInterface {
  name = "LinksAndNotifications1758000022000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      try {
        await q.query(d === "mysql" ? `CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON ${on}` : `CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    if (!(await exists("asset_links")))
      await q.query(
        `CREATE TABLE ${Q("asset_links")}(${Q("id")} ${VC(64)} PRIMARY KEY, ${Q("tokenHash")} ${VC(64)} NOT NULL, ${Q("secret")} TEXT NOT NULL, ${Q("assetId")} ${VC(64)} NOT NULL, ${Q("workspaceId")} ${VC(64)} NOT NULL, ${Q("audience")} ${VC(16)} NOT NULL, ${Q("createdBy")} ${VC(64)} NOT NULL, ${Q("createdAt")} ${MS} NOT NULL, ${Q("expiresAt")} ${MS}, ${Q("revokedAt")} ${MS})`,
      );
    await index("uq_asset_links_token", "asset_links", ["tokenHash"], true);
    await index("idx_asset_links_asset", "asset_links", ["assetId"]);
    if (!(await exists("notifications")))
      await q.query(
        `CREATE TABLE ${Q("notifications")}(${Q("id")} ${VC(64)} PRIMARY KEY, ${Q("workspaceId")} ${VC(64)} NOT NULL, ${Q("userId")} ${VC(64)} NOT NULL, ${Q("kind")} ${VC(32)} NOT NULL, ${Q("actorId")} ${VC(64)} NOT NULL, ${Q("assetId")} ${VC(64)}, ${Q("data")} TEXT NOT NULL, ${Q("createdAt")} ${MS} NOT NULL, ${Q("readAt")} ${MS})`,
      );
    await index("idx_notifications_user", "notifications", ["userId", "workspaceId", "createdAt"]);
    await index("idx_notifications_unread", "notifications", ["userId", "workspaceId", "readAt"]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}notifications${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}asset_links${QUOTE}`);
  }
}
