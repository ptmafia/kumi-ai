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
    // 早期版本的上架是「先查再插」，并发上架可能已经插出重复行：先去重再建唯一索引，否则迁移失败、服务起不来。
    // 保留「上架中且最早」的一条，其余把 sourceAppId 改成 <原值>#dup-<id>（行与线上脚本都保留，管理员仍能在商店管理里下架）。
    const dups = (await q.query(
      `SELECT ${Q("sourceAppId")} AS src FROM ${Q("store_listings")} GROUP BY ${Q("sourceAppId")} HAVING COUNT(*) > 1`,
    )) as { src: string }[];
    const P = (i: number) => (d === "postgres" ? `$${i}` : "?");
    for (const { src } of dups) {
      const rows = (await q.query(
        `SELECT ${Q("id")} AS id, ${Q("status")} AS status, ${Q("listedAt")} AS listedAt FROM ${Q("store_listings")} WHERE ${Q("sourceAppId")} = ${P(1)}`,
        [src],
      )) as { id: string; status: string; listedAt: number | string }[];
      rows.sort((a, b) => Number(b.status === "listed") - Number(a.status === "listed") || Number(a.listedAt ?? (a as any).listedat) - Number(b.listedAt ?? (b as any).listedat));
      for (const r of rows.slice(1)) {
        await q.query(`UPDATE ${Q("store_listings")} SET ${Q("sourceAppId")} = ${P(1)} WHERE ${Q("id")} = ${P(2)}`, [`${src}#dup-${r.id}`, r.id]);
        console.warn(`[migration] store_listings 去重：${r.id} 与另一条上架项指向同一个应用 ${src}，sourceAppId 改为 ${src}#dup-${r.id}`);
      }
    }
    // mysql 早期建表时 manifest 是 TEXT（64 KB）：改成 LONGTEXT（幂等）
    if (d === "mysql") await q.query("ALTER TABLE `store_listings` MODIFY `manifest` LONGTEXT NOT NULL");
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
