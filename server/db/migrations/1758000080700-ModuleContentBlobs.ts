import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 官方模块的大内容搬进对象存储（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §11，server/blobs/store.ts）：
 *   landing_pages.draft、landing_page_versions.source / compiled、module_revisions.snapshot、forms.draft、form_versions.def、
 *   lp_components.html / css / js → 各自的 …Sha（+ …Size）列，内容按工作空间 + sha256 存进对象存储。
 * 步骤：加 …Sha / …Size 列（查列再加）→ 旧列还在就逐批把内容 putBlob 并回填 sha → 核对（没有漏填的行、每个 sha 都在存储里）→ 删旧列。
 * 可重复执行：列已加就跳过；旧列已删就什么都不做；中途失败重跑时，putBlob 幂等、已回填的行不再处理。只写 sqlite 与 pg。
 * 列清单在这里冻结（以后的迁移再搬别的列另写，不改这里）。
 */
export const MODULE_CONTENT_COLUMNS: { table: string; pk: string[]; col: string; nullable?: boolean }[] = [
  { table: "landing_pages", pk: ["id"], col: "draft" },
  { table: "landing_page_versions", pk: ["pageId", "version"], col: "source" },
  { table: "landing_page_versions", pk: ["pageId", "version"], col: "compiled", nullable: true },
  { table: "module_revisions", pk: ["assetId", "rev"], col: "snapshot" },
  { table: "forms", pk: ["id"], col: "draft" },
  { table: "form_versions", pk: ["formId", "version"], col: "def" },
  { table: "lp_components", pk: ["id"], col: "html" },
  { table: "lp_components", pk: ["id"], col: "css" },
  { table: "lp_components", pk: ["id"], col: "js" },
];

const BATCH = 200;

async function columnsOf(q: QueryRunner, table: string): Promise<string[]> {
  return q.connection.options.type === "postgres"
    ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
    : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
}

/** 把现有内容搬进对象存储并回填 sha（导出给测试）；返回搬了多少格 */
export async function moveModuleContent(q: QueryRunner): Promise<number> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const { putBlob, hasBlob } = await import("../../blobs/store.ts");
  let moved = 0;
  for (const c of MODULE_CONTENT_COLUMNS) {
    const sha = `${c.col}Sha`;
    const size = `${c.col}Size`;
    let cols = await columnsOf(q, c.table);
    if (!cols.includes(sha)) await q.query(`ALTER TABLE "${c.table}" ADD COLUMN "${sha}" TEXT ${c.nullable ? "NULL" : "NOT NULL DEFAULT ''"}`);
    if (!cols.includes(size)) await q.query(`ALTER TABLE "${c.table}" ADD COLUMN "${size}" INTEGER ${c.nullable ? "NULL" : "NOT NULL DEFAULT 0"}`);
    cols = await columnsOf(q, c.table);
    if (!cols.includes(c.col)) continue;
    const pending = `"${c.col}" IS NOT NULL AND ("${sha}" IS NULL OR "${sha}" = '')`;
    const pkWhere = c.pk.map((k, i) => `"${k}" = ${p(i + 3)}`).join(" AND ");
    for (;;) {
      const rows = (await q.query(`SELECT ${c.pk.map((k) => `"${k}"`).join(", ")}, "workspaceId", "${c.col}" AS "content" FROM "${c.table}" WHERE ${pending} LIMIT ${BATCH}`)) as Record<string, any>[];
      if (!rows.length) break;
      for (const r of rows) {
        const ref = await putBlob(String(r.workspaceId), String(r.content));
        await q.query(`UPDATE "${c.table}" SET "${sha}" = ${p(1)}, "${size}" = ${p(2)} WHERE ${pkWhere}`, [ref.sha, ref.size, ...c.pk.map((k) => r[k])]);
        moved++;
      }
    }
  }
  // 核对：没有漏填的行，每个 sha 都真的在对象存储里；都对上才删旧列
  for (const c of MODULE_CONTENT_COLUMNS) {
    if (!(await columnsOf(q, c.table)).includes(c.col)) continue;
    const sha = `${c.col}Sha`;
    const left = (await q.query(`SELECT COUNT(*) AS "n" FROM "${c.table}" WHERE "${c.col}" IS NOT NULL AND ("${sha}" IS NULL OR "${sha}" = '')`)) as { n: number | string }[];
    if (Number(left[0]?.n) > 0) throw new Error(`迁移 ModuleContentBlobs：${c.table}.${c.col} 还有 ${left[0]!.n} 行没有搬进对象存储`);
    for (const r of (await q.query(`SELECT DISTINCT "workspaceId", "${sha}" AS "sha" FROM "${c.table}" WHERE "${sha}" IS NOT NULL AND "${sha}" <> ''`)) as { workspaceId: string; sha: string }[])
      if (!(await hasBlob(r.workspaceId, r.sha))) throw new Error(`迁移 ModuleContentBlobs：${c.table}.${c.col} 的内容 ${r.workspaceId}/${r.sha} 不在对象存储里`);
  }
  return moved;
}

export class ModuleContentBlobs1758000080700 implements MigrationInterface {
  name = "ModuleContentBlobs1758000080700";

  public async up(q: QueryRunner): Promise<void> {
    await moveModuleContent(q);
    for (const c of MODULE_CONTENT_COLUMNS) if ((await columnsOf(q, c.table)).includes(c.col)) await q.query(`ALTER TABLE "${c.table}" DROP COLUMN "${c.col}"`);
  }

  /** 回退：旧列加回来、按 sha 从对象存储取回内容（对象存储里的内容不删） */
  public async down(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const p = (i: number) => (pg ? `$${i}` : "?");
    const { getBlobText } = await import("../../blobs/store.ts");
    for (const c of MODULE_CONTENT_COLUMNS) {
      const sha = `${c.col}Sha`;
      if (!(await columnsOf(q, c.table)).includes(c.col)) await q.query(`ALTER TABLE "${c.table}" ADD COLUMN "${c.col}" TEXT ${c.nullable ? "NULL" : "NOT NULL DEFAULT ''"}`);
      const pkWhere = c.pk.map((k, i) => `"${k}" = ${p(i + 2)}`).join(" AND ");
      for (const r of (await q.query(`SELECT ${c.pk.map((k) => `"${k}"`).join(", ")}, "workspaceId", "${sha}" AS "sha" FROM "${c.table}" WHERE "${sha}" IS NOT NULL AND "${sha}" <> ''`)) as Record<string, any>[])
        await q.query(`UPDATE "${c.table}" SET "${c.col}" = ${p(1)} WHERE ${pkWhere}`, [await getBlobText(r.workspaceId, r.sha), ...c.pk.map((k) => r[k])]);
      await q.query(`ALTER TABLE "${c.table}" DROP COLUMN "${sha}"`);
      await q.query(`ALTER TABLE "${c.table}" DROP COLUMN "${c.col}Size"`);
    }
  }
}
