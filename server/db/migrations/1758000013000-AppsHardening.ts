import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用相关的收尾加固（幂等）：
 *   - store_listings.sourceAppId 唯一：同一个应用并发上架只成功一个；
 *   - 补齐 1758000009000 后来加上的列（app_installs.revokedScopes、sessions.appUserId）：
 *     跑过早期版本那个迁移的库不会再执行它，这里兜底。
 */
export class AppsHardening1758000013000 implements MigrationInterface {
  name = "AppsHardening1758000013000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const has = async (table: string, col: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info(${table})`)) as any[]).some((c) => c.name === col) : await q.hasColumn(table, col);
    if (!(await has("app_installs", "revokedScopes"))) await q.query(`ALTER TABLE ${Q("app_installs")} ADD COLUMN ${Q("revokedScopes")} TEXT`);
    if (!(await has("sessions", "appUserId"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD COLUMN ${Q("appUserId")} ${KEY}`);
    const on = `${Q("store_listings")}(${Q("sourceAppId")})`;
    if (d === "mysql") {
      const idx = (await q.query("SHOW INDEX FROM `store_listings` WHERE Key_name = 'uq_store_listings_source'")) as unknown[];
      if (!idx.length) await q.query(`CREATE UNIQUE INDEX uq_store_listings_source ON ${on}`);
    } else await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_store_listings_source ON ${on}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    await q.query(d === "mysql" ? "DROP INDEX uq_store_listings_source ON `store_listings`" : 'DROP INDEX IF EXISTS "uq_store_listings_source"');
  }
}
