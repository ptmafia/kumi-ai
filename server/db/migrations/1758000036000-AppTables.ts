import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用的结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §3.1）：
 *   - asset_tables：name（manifest 里的表名；'' = 键值存储）、schema（当前生效的表结构 JSON）、schemaHash；
 *     唯一索引改为 (workspaceId, appRef, name, userId)。
 *   - table_rows：createdAt / createdBy / updatedBy；索引槽位 t1..t4（文本）、n1..n4（数值）、u1、u2（唯一），
 *     各配 (tableId, 槽位) 索引；文本槽位与 key 用二进制排序（pg COLLATE "C"、mysql utf8mb4_bin），三种数据库比较与排序一致。
 * 旧行的 createdAt 取 updatedAt。三方言写法，先查存在，可重复执行。
 */
export class AppTables1758000036000 implements MigrationInterface {
  name = "AppTables1758000036000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const DOUBLE = d === "postgres" ? "DOUBLE PRECISION" : d === "mysql" ? "DOUBLE" : "REAL";
    const BIN = d === "mysql" ? "VARCHAR(255) COLLATE utf8mb4_bin" : d === "postgres" ? 'TEXT COLLATE "C"' : "TEXT";
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    const add = async (t: string, c: string, type: string) => {
      if (!(await hasColumn(t, c))) await q.query(`ALTER TABLE ${Q(t)} ADD ${Q(c)} ${type}`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      try {
        await q.query(d === "mysql" ? `CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON ${on}` : `CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    const dropIndex = async (name: string, t: string) => {
      try {
        await q.query(d === "mysql" ? `DROP INDEX ${name} ON ${Q(t)}` : `DROP INDEX IF EXISTS ${name}`);
      } catch (e: any) {
        if (!/1091|check that .* exists/i.test(String(e?.message))) throw e;
      }
    };

    // ---- asset_tables ----
    await add("asset_tables", "name", `${VC(64)} NOT NULL DEFAULT ''`);
    await add("asset_tables", "schema", `${BIG} NULL`);
    await add("asset_tables", "schemaHash", `${VC(64)} NOT NULL DEFAULT ''`);
    await dropIndex("uq_asset_tables_app", "asset_tables");
    await index("uq_asset_tables_name", "asset_tables", ["workspaceId", "appRef", "name", "userId"], true);

    // ---- table_rows ----
    // key 改成二进制排序：主键区分大小写、翻页的兜底顺序三库一致（mysql 默认排序规则不区分大小写）
    if (d === "mysql") await q.query(`ALTER TABLE ${Q("table_rows")} MODIFY ${Q("key")} VARCHAR(200) COLLATE utf8mb4_bin NOT NULL`);
    if (d === "postgres") await q.query(`ALTER TABLE ${Q("table_rows")} ALTER COLUMN ${Q("key")} TYPE TEXT COLLATE "C"`);
    const hadCreatedAt = await hasColumn("table_rows", "createdAt");
    await add("table_rows", "createdAt", `${MS} NOT NULL DEFAULT 0`);
    await add("table_rows", "createdBy", `${VC(64)} NOT NULL DEFAULT ''`);
    await add("table_rows", "updatedBy", `${VC(64)} NOT NULL DEFAULT ''`);
    for (const s of ["t1", "t2", "t3", "t4", "u1", "u2"]) await add("table_rows", s, `${BIN} NULL`);
    for (const s of ["n1", "n2", "n3", "n4"]) await add("table_rows", s, `${DOUBLE} NULL`);
    if (!hadCreatedAt) await q.query(`UPDATE ${Q("table_rows")} SET ${Q("createdAt")} = ${Q("updatedAt")} WHERE ${Q("createdAt")} = 0`);
    for (const s of ["t1", "t2", "t3", "t4", "n1", "n2", "n3", "n4"]) await index(`idx_table_rows_${s}`, "table_rows", ["tableId", s]);
    await index("idx_table_rows_created", "table_rows", ["tableId", "createdAt"]);
    await index("uq_table_rows_u1", "table_rows", ["tableId", "u1"], true);
    await index("uq_table_rows_u2", "table_rows", ["tableId", "u2"], true);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const drop = (name: string) => q.query(d === "mysql" ? `DROP INDEX ${name} ON ${Q("table_rows")}` : `DROP INDEX IF EXISTS ${name}`);
    for (const s of ["t1", "t2", "t3", "t4", "n1", "n2", "n3", "n4"]) await drop(`idx_table_rows_${s}`);
    for (const n of ["idx_table_rows_created", "uq_table_rows_u1", "uq_table_rows_u2"]) await drop(n);
    for (const c of ["createdAt", "createdBy", "updatedBy", "t1", "t2", "t3", "t4", "n1", "n2", "n3", "n4", "u1", "u2"]) await q.query(`ALTER TABLE ${Q("table_rows")} DROP COLUMN ${Q(c)}`);
    await q.query(d === "mysql" ? `DROP INDEX uq_asset_tables_name ON ${Q("asset_tables")}` : `DROP INDEX IF EXISTS uq_asset_tables_name`);
    for (const c of ["name", "schema", "schemaHash"]) await q.query(`ALTER TABLE ${Q("asset_tables")} DROP COLUMN ${Q(c)}`);
    const on = `${Q("asset_tables")}(${["workspaceId", "appRef", "userId"].map(Q).join(",")})`;
    await q.query(`CREATE UNIQUE INDEX uq_asset_tables_app ON ${on}`);
  }
}
