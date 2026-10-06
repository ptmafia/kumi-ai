import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用商店（docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md §7）：平台管理员上架的应用快照。
 * 平台级（不属于任何工作空间）；快照的构建产物另存在 DATA_DIR/artifacts/__store__/<bundleSha>。幂等。
 */
export class StoreListings1758000010000 implements MigrationInterface {
  name = "StoreListings1758000010000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='store_listings'")).length > 0
        : await q.hasTable("store_listings");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("store_listings")}(${[
      c("id", `${KEY} PRIMARY KEY`),
      c("sourceAppId", `${KEY} NOT NULL`),
      c("sourceWorkspaceId", `${KEY} NOT NULL`),
      c("sourceVersion", "INTEGER NOT NULL"),
      c("name", "TEXT NOT NULL"),
      c("description", "TEXT NOT NULL"),
      c("manifest", `${BIG} NOT NULL`),
      c("iconData", BIG),
      c("bundleSha", `${KEY} NOT NULL`),
      c("scriptName", `${KEY} NOT NULL`),
      c("url", "TEXT NOT NULL"),
      c("ownerId", `${KEY} NOT NULL`),
      c("ownerName", "TEXT NOT NULL"),
      c("status", `${KEY} NOT NULL`),
      c("listedBy", `${KEY} NOT NULL`),
      c("listedAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ].join(",")})`);
    const on = `${Q("store_listings")}(${Q("status")})`;
    await q.query(d === "mysql" ? `CREATE INDEX idx_store_listings_status ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_store_listings_status ON ${on}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}store_listings${QUOTE}`);
  }
}
