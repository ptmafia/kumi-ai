import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 目录闭包表与资产库翻页索引（docs/superpowers/specs/2026-10-07-asset-governance-design.md §1、§3）。
 * 按 parentId 为已有资产生成闭包行：自身 depth 0、每一级上级目录 depth n。幂等（表已存在且有数据则跳过生成）。
 */
export class AssetPaths1758000021000 implements MigrationInterface {
  name = "AssetPaths1758000021000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='asset_paths'")).length > 0
        : await q.hasTable("asset_paths");
    if (!exists)
      await q.query(
        `CREATE TABLE ${Q("asset_paths")}(${Q("ancestorId")} ${VC(64)} NOT NULL, ${Q("assetId")} ${VC(64)} NOT NULL, ${Q("depth")} INTEGER NOT NULL, PRIMARY KEY (${Q("ancestorId")}, ${Q("assetId")}))`,
      );
    const index = async (name: string, t: string, cols: string[]) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      try {
        await q.query(d === "mysql" ? `CREATE INDEX ${name} ON ${on}` : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    await index("idx_asset_paths_asset", "asset_paths", ["assetId"]);
    await index("idx_assets_browse", "assets", ["workspaceId", "deletedAt", "parentId", "updatedAt"]);

    const [{ n }] = await q.query(`SELECT COUNT(*) AS ${Q("n")} FROM ${Q("asset_paths")}`);
    if (Number(n) > 0) return;
    const rows: { id: string; parentId: string | null }[] = await q.query(`SELECT ${Q("id")}, ${Q("parentId")} FROM ${Q("assets")}`);
    const parent = new Map(rows.map((r) => [r.id, r.parentId]));
    const values: [string, string, number][] = [];
    for (const r of rows) {
      values.push([r.id, r.id, 0]);
      // 逐级向上（深度有上限，防止数据异常时成环）
      let cur = r.parentId;
      for (let depth = 1; cur && parent.has(cur) && depth < 64; depth++) {
        values.push([cur, r.id, depth]);
        cur = parent.get(cur) ?? null;
      }
    }
    const P = (i: number) => (d === "postgres" ? `$${i}` : "?");
    for (let i = 0; i < values.length; i += 300) {
      const chunk = values.slice(i, i + 300);
      const placeholders = chunk.map((_, j) => `(${P(j * 3 + 1)}, ${P(j * 3 + 2)}, ${P(j * 3 + 3)})`).join(",");
      await q.query(`INSERT INTO ${Q("asset_paths")}(${Q("ancestorId")}, ${Q("assetId")}, ${Q("depth")}) VALUES ${placeholders}`, chunk.flat());
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}asset_paths${QUOTE}`);
  }
}
