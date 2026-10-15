import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 文件正文的持有人（产品稳定性审查 C1：知道 sha 就能借壳读到别人的文件）。
 *   blob_holders(workspaceId, sha, userId)  谁真的把这份内容存进过本空间的文件存储（server/engine/assets.ts storeAssetBytes 写入）。
 * 登记 / 改写文件资产时，新出现的 sha 必须是写入者持有的；读文件时，这一版的作者里要有持有人。
 * 回填：已有的文件资产（当前明细与历史版本快照）按资产创建人、最后修改人、版本记录人登记为持有人——
 * 系统未上线，已有数据只来自正常路径（Agent 保存、应用保存）；回填让它们照常可读。
 * 写法同 1758000060000-Automations：建表前查存在，可重复执行。只写 sqlite 与 pg。
 */
export class BlobHolders1758000064000 implements MigrationInterface {
  name = "BlobHolders1758000064000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const pg = d === "postgres";
    const Q = (name: string) => `"${name}"`;
    const MS = pg ? "BIGINT" : "INTEGER";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    if (!(await exists("blob_holders")))
      await q.query(
        `CREATE TABLE ${Q("blob_holders")}(${Q("workspaceId")} TEXT NOT NULL, ${Q("sha")} TEXT NOT NULL, ${Q("userId")} TEXT NOT NULL, ${Q("createdAt")} ${MS} NOT NULL, ` +
          `PRIMARY KEY (${Q("workspaceId")}, ${Q("sha")}, ${Q("userId")}))`,
      );

    const SHA = /^[a-f0-9]{64}$/;
    const rows = new Map<string, [string, string, string, number]>();
    const add = (ws: unknown, sha: unknown, user: unknown, at: unknown) => {
      if (typeof ws !== "string" || typeof sha !== "string" || !SHA.test(sha) || typeof user !== "string" || !user) return;
      const k = `${ws}\u0000${sha}\u0000${user}`;
      if (!rows.has(k)) rows.set(k, [ws, sha, user, Number(at) || Date.now()]);
    };
    // 当前明细
    const current: { workspaceId: string; sha: string; createdBy: string; updatedBy: string; createdAt: unknown }[] = await q.query(
      `SELECT a.${Q("workspaceId")} AS ${Q("workspaceId")}, f.${Q("sha")} AS ${Q("sha")}, a.${Q("createdBy")} AS ${Q("createdBy")}, a.${Q("updatedBy")} AS ${Q("updatedBy")}, a.${Q("createdAt")} AS ${Q("createdAt")} ` +
        `FROM ${Q("assets")} a JOIN ${Q("asset_files")} f ON f.${Q("id")} = a.${Q("locatorId")} WHERE a.${Q("kind")} = 'file'`,
    );
    for (const r of current) {
      add(r.workspaceId, r.sha, r.createdBy, r.createdAt);
      add(r.workspaceId, r.sha, r.updatedBy, r.createdAt);
    }
    // 历史版本：快照是 JSON 文本，在这里解析（pg 里直接转 json 遇到坏数据会让整个迁移失败）
    for (let offset = 0; ; offset += 500) {
      const versions: { workspaceId: string; snapshot: string; createdBy: string; createdAt: unknown; owner: string | null }[] = await q.query(
        `SELECT v.${Q("workspaceId")} AS ${Q("workspaceId")}, v.${Q("snapshot")} AS ${Q("snapshot")}, v.${Q("createdBy")} AS ${Q("createdBy")}, v.${Q("createdAt")} AS ${Q("createdAt")}, a.${Q("createdBy")} AS ${Q("owner")} ` +
          `FROM ${Q("asset_versions")} v LEFT JOIN ${Q("assets")} a ON a.${Q("id")} = v.${Q("assetId")} ORDER BY v.${Q("id")} LIMIT 500 OFFSET ${offset}`,
      );
      for (const v of versions) {
        let snap: { data?: { format?: unknown; sha?: unknown } } | null = null;
        try {
          snap = JSON.parse(String(v.snapshot));
        } catch {
          continue;
        }
        if (snap?.data?.format !== "file") continue;
        add(v.workspaceId, snap.data.sha, v.createdBy, v.createdAt);
        add(v.workspaceId, snap.data.sha, v.owner, v.createdAt);
      }
      if (versions.length < 500) break;
    }
    const list = [...rows.values()];
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      const values = chunk.map((_, j) => (pg ? `($${j * 4 + 1}, $${j * 4 + 2}, $${j * 4 + 3}, $${j * 4 + 4})` : "(?, ?, ?, ?)")).join(", ");
      await q.query(
        `INSERT INTO ${Q("blob_holders")}(${Q("workspaceId")}, ${Q("sha")}, ${Q("userId")}, ${Q("createdAt")}) VALUES ${values} ON CONFLICT DO NOTHING`,
        chunk.flat(),
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "blob_holders"`);
  }
}
