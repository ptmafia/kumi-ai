import type { MigrationInterface, QueryRunner } from "typeorm";
import { addColumn, columnsOf } from "./1758000080800-AssetContentBlobs.ts";

/**
 * 核心路径的大内容搬进对象存储（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §11、§12 ④，server/blobs/*）：
 *   - 本体定义：asset_ontologies.draft / published → draftSha / draftSize、publishedSha / publishedSize（没发布过为 NULL）；
 *     onto_versions.definition → definitionSha / definitionSize（原有的 draftHash / publishedHash / definitionHash 不变）；
 *   - 对话引擎：events.data、session_commits.writes、actions.result、messages.content / data 单条超过 64 KB 的换成引用
 *     {"$blob":"<sha>","$size":…,…顶层短字段}（server/blobs/payload.ts）；不超的不动。
 * 可重复执行：列已加就跳过；旧列已删就不再搬；已是引用的不再处理。中途失败重跑时 putBlob 幂等。只写 sqlite 与 pg。
 */
const BATCH = 200;
/** 本体定义列（列清单在这里冻结） */
export const CORE_DEF_COLUMNS: { table: string; col: string; nullable?: boolean }[] = [
  { table: "asset_ontologies", col: "draft" },
  { table: "asset_ontologies", col: "published", nullable: true },
  { table: "onto_versions", col: "definition" },
];
/** 超阈值转存的载荷列；keys 是翻页用的主键（按顺序） */
export const CORE_PAYLOAD_COLUMNS: { table: string; cols: string[]; keys: string[] }[] = [
  { table: "events", cols: ["data"], keys: ["id"] },
  { table: "session_commits", cols: ["writes"], keys: ["sessionId", "seq"] },
  { table: "actions", cols: ["result"], keys: ["id"] },
  { table: "messages", cols: ["content", "data"], keys: ["seq"] },
];

/** 搬内容（导出给测试）；返回搬了多少格 */
export async function moveCoreContent(q: QueryRunner): Promise<number> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const { putBlob, hasBlob } = await import("../../blobs/store.ts");
  const { offloadPayload, PAYLOAD_LIMIT } = await import("../../blobs/payload.ts");
  let moved = 0;

  for (const c of CORE_DEF_COLUMNS) {
    const sha = `${c.col}Sha`;
    const size = `${c.col}Size`;
    await addColumn(q, c.table, sha, c.nullable ? "TEXT NULL" : "TEXT NOT NULL DEFAULT ''");
    await addColumn(q, c.table, size, c.nullable ? "INTEGER NULL" : "INTEGER NOT NULL DEFAULT 0");
    if (!(await columnsOf(q, c.table)).includes(c.col)) continue;
    for (;;) {
      const rows = (await q.query(`SELECT "id", "workspaceId", "${c.col}" AS "content" FROM "${c.table}" WHERE "${c.col}" IS NOT NULL AND ("${sha}" IS NULL OR "${sha}" = '') LIMIT ${BATCH}`)) as { id: string; workspaceId: string; content: string }[];
      if (!rows.length) break;
      for (const r of rows) {
        const ref = await putBlob(r.workspaceId, String(r.content));
        await q.query(`UPDATE "${c.table}" SET "${sha}" = ${p(1)}, "${size}" = ${p(2)} WHERE "id" = ${p(3)}`, [ref.sha, ref.size, r.id]);
        moved++;
      }
    }
  }

  // 对话引擎的载荷：pg 按字节数（octet_length）筛；sqlite 的 LENGTH 是字符数，超过 64 KB / 3 才可能超过 64 KB，先按它粗筛。按主键往后翻
  for (const t of CORE_PAYLOAD_COLUMNS) {
    const have = await columnsOf(q, t.table);
    if (!t.keys.every((k) => have.includes(k))) continue;
    const ws = have.includes("workspaceId") ? `"workspaceId"` : `''`;
    for (const col of t.cols) {
      if (!have.includes(col)) continue;
      let after: unknown[] | null = null;
      for (;;) {
        const keyCols = t.keys.map((k) => `"${k}"`).join(", ");
        // (k1, k2) > (a, b) 写成展开式 (k1 > a) OR (k1 = a AND k2 > b)；每个占位符各带一个参数（sqlite 的 ? 按出现顺序取）
        const params: unknown[] = [];
        const ph = (v: unknown) => (params.push(v), p(params.length));
        const cond = after ? `(${t.keys.map((k, i) => `(${t.keys.slice(0, i).map((kk, j) => `"${kk}" = ${ph(after![j])}`).concat(`"${k}" > ${ph(after![i])}`).join(" AND ")})`).join(" OR ")}) AND ` : "";
        const rows = (await q.query(
          `SELECT ${keyCols}, ${ws} AS "ws", "${col}" AS "v" FROM "${t.table}" WHERE ${cond}"${col}" IS NOT NULL AND ${pg ? `octet_length("${col}") > ${PAYLOAD_LIMIT}` : `LENGTH("${col}") > ${Math.floor(PAYLOAD_LIMIT / 3)}`} ORDER BY ${keyCols} LIMIT ${BATCH}`,
          params,
        )) as Record<string, unknown>[];
        if (!rows.length) break;
        const last = rows[rows.length - 1];
        after = t.keys.map((k) => last[k]);
        for (const r of rows) {
          const next = await offloadPayload(String(r.ws), String(r.v));
          if (next === r.v) continue;
          await q.query(`UPDATE "${t.table}" SET "${col}" = ${p(1)} WHERE ${t.keys.map((k, i) => `"${k}" = ${p(i + 2)}`).join(" AND ")}`, [next, ...t.keys.map((k) => r[k])]);
          moved++;
        }
      }
    }
  }

  // 核对：本体定义没有漏填的行，每个 sha 都在对象存储里；都对上才删旧列
  for (const c of CORE_DEF_COLUMNS) {
    if (!(await columnsOf(q, c.table)).includes(c.col)) continue;
    const sha = `${c.col}Sha`;
    const left = (await q.query(`SELECT COUNT(*) AS "n" FROM "${c.table}" WHERE "${c.col}" IS NOT NULL AND ("${sha}" IS NULL OR "${sha}" = '')`)) as { n: number | string }[];
    if (Number(left[0]?.n) > 0) throw new Error(`迁移 CoreContentBlobs：${c.table}.${c.col} 还有 ${left[0]!.n} 行没有搬进对象存储`);
    for (const r of (await q.query(`SELECT DISTINCT "workspaceId", "${sha}" AS "sha" FROM "${c.table}" WHERE "${sha}" IS NOT NULL AND "${sha}" <> ''`)) as { workspaceId: string; sha: string }[])
      if (!(await hasBlob(r.workspaceId, r.sha))) throw new Error(`迁移 CoreContentBlobs：${c.table}.${c.col} 的内容 ${r.workspaceId}/${r.sha} 不在对象存储里`);
  }
  return moved;
}

export class CoreContentBlobs1758000080900 implements MigrationInterface {
  name = "CoreContentBlobs1758000080900";

  public async up(q: QueryRunner): Promise<void> {
    await moveCoreContent(q);
    for (const c of CORE_DEF_COLUMNS) if ((await columnsOf(q, c.table)).includes(c.col)) await q.query(`ALTER TABLE "${c.table}" DROP COLUMN "${c.col}"`);
  }

  /** 回退：本体定义列加回来、按 sha 写回；引擎载荷的引用还原成原文（对象存储里的内容不删） */
  public async down(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const p = (i: number) => (pg ? `$${i}` : "?");
    const { getBlobText } = await import("../../blobs/store.ts");
    const { inflatePayload, PAYLOAD_PREFIX } = await import("../../blobs/payload.ts");
    for (const c of CORE_DEF_COLUMNS) {
      const sha = `${c.col}Sha`;
      await addColumn(q, c.table, c.col, c.nullable ? "TEXT NULL" : "TEXT NOT NULL DEFAULT ''");
      for (const r of (await q.query(`SELECT "id", "workspaceId", "${sha}" AS "sha" FROM "${c.table}" WHERE "${sha}" IS NOT NULL AND "${sha}" <> ''`)) as { id: string; workspaceId: string; sha: string }[])
        await q.query(`UPDATE "${c.table}" SET "${c.col}" = ${p(1)} WHERE "id" = ${p(2)}`, [await getBlobText(r.workspaceId, r.sha), r.id]);
    }
    for (const c of CORE_DEF_COLUMNS) {
      if ((await columnsOf(q, c.table)).includes(`${c.col}Sha`)) await q.query(`ALTER TABLE "${c.table}" DROP COLUMN "${c.col}Sha"`);
      if ((await columnsOf(q, c.table)).includes(`${c.col}Size`)) await q.query(`ALTER TABLE "${c.table}" DROP COLUMN "${c.col}Size"`);
    }
    for (const t of CORE_PAYLOAD_COLUMNS) {
      const have = await columnsOf(q, t.table);
      const ws = have.includes("workspaceId") ? `"workspaceId"` : `''`;
      for (const col of t.cols) {
        if (!have.includes(col)) continue;
        for (const r of (await q.query(`SELECT ${t.keys.map((k) => `"${k}"`).join(", ")}, ${ws} AS "ws", "${col}" AS "v" FROM "${t.table}" WHERE "${col}" LIKE ${p(1)}`, [PAYLOAD_PREFIX + "%"])) as Record<string, unknown>[])
          await q.query(`UPDATE "${t.table}" SET "${col}" = ${p(1)} WHERE ${t.keys.map((k, i) => `"${k}" = ${p(i + 2)}`).join(" AND ")}`, [await inflatePayload(String(r.ws), String(r.v)), ...t.keys.map((k) => r[k])]);
      }
    }
  }
}
