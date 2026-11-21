import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 其余资产的大字段搬进对象存储（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §11、§12 ③，server/blobs/store.ts）：
 *   - asset_pages.content → contentSha / contentSize，另加 searchText（正文转成的文字，截到 32k 字，库里按词搜索用）；
 *   - asset_versions.snapshot → snapshotSha / snapshotSize，另加 refs（快照里出现的 sha，保留期回收按它算引用）；
 *   - asset_skills.config 里的 body（SKILL.md 正文）→ config.bodySha / bodySize；asset_mcps.config 里的 tools（工具清单）→ config.toolsSha / toolsSize；
 *   - eval_results.data 单条超过 64 KB 的 → 引用 {"$blob":…}（server/blobs/payload.ts）。
 * 明细表没有 workspaceId 的（页面、技能、MCP）按 assets.locatorId 找工作空间；找不到资产的孤儿明细归到 "__orphan__"（回收不管）。
 * 可重复执行：列已加就跳过；旧列已删就不再搬；config 已换成 …Sha 的跳过；载荷已是引用的跳过。中途失败重跑时 putBlob 幂等。只写 sqlite 与 pg。
 */
const BATCH = 200;
const SEARCH_TEXT_MAX = 32_000;
const ORPHAN_WS = "__orphan__";
const CONFIG_FIELDS: { table: string; key: string; json: boolean }[] = [
  { table: "asset_skills", key: "body", json: false },
  { table: "asset_mcps", key: "tools", json: true },
];

export async function columnsOf(q: QueryRunner, table: string): Promise<string[]> {
  return q.connection.options.type === "postgres"
    ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
    : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
}

export async function addColumn(q: QueryRunner, table: string, col: string, def: string): Promise<void> {
  if (!(await columnsOf(q, table)).includes(col)) await q.query(`ALTER TABLE "${table}" ADD COLUMN "${col}" ${def}`);
}

const shaRefs = (text: string) => [...new Set(text.match(/[a-f0-9]{64}/g) ?? [])].join(" ");

/** 搬内容（导出给测试）；返回搬了多少格 */
export async function moveAssetContent(q: QueryRunner): Promise<number> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const { putBlob, hasBlob } = await import("../../blobs/store.ts");
  const { offloadPayload, PAYLOAD_LIMIT } = await import("../../blobs/payload.ts");
  const { htmlToText } = await import("../../engine/references.ts");
  let moved = 0;

  // 页面正文
  await addColumn(q, "asset_pages", "contentSha", "TEXT NOT NULL DEFAULT ''");
  await addColumn(q, "asset_pages", "contentSize", "INTEGER NOT NULL DEFAULT 0");
  await addColumn(q, "asset_pages", "searchText", "TEXT NOT NULL DEFAULT ''");
  if ((await columnsOf(q, "asset_pages")).includes("content")) {
    for (;;) {
      const rows = (await q.query(
        `SELECT d."id", d."content", COALESCE(a."workspaceId", '${ORPHAN_WS}') AS "ws" FROM "asset_pages" d LEFT JOIN "assets" a ON a."locatorId" = d."id" WHERE d."content" IS NOT NULL AND d."contentSha" = '' LIMIT ${BATCH}`,
      )) as { id: string; content: string; ws: string }[];
      if (!rows.length) break;
      for (const r of rows) {
        const ref = await putBlob(r.ws, String(r.content));
        await q.query(`UPDATE "asset_pages" SET "contentSha" = ${p(1)}, "contentSize" = ${p(2)}, "searchText" = ${p(3)} WHERE "id" = ${p(4)}`, [ref.sha, ref.size, htmlToText(String(r.content)).slice(0, SEARCH_TEXT_MAX), r.id]);
        moved++;
      }
    }
  }

  // 版本快照
  await addColumn(q, "asset_versions", "snapshotSha", "TEXT NOT NULL DEFAULT ''");
  await addColumn(q, "asset_versions", "snapshotSize", "INTEGER NOT NULL DEFAULT 0");
  await addColumn(q, "asset_versions", "refs", "TEXT NOT NULL DEFAULT ''");
  if ((await columnsOf(q, "asset_versions")).includes("snapshot")) {
    for (;;) {
      const rows = (await q.query(`SELECT "id", "workspaceId", "snapshot" FROM "asset_versions" WHERE "snapshot" IS NOT NULL AND "snapshotSha" = '' LIMIT ${BATCH}`)) as { id: string; workspaceId: string; snapshot: string }[];
      if (!rows.length) break;
      for (const r of rows) {
        const ref = await putBlob(r.workspaceId, String(r.snapshot));
        await q.query(`UPDATE "asset_versions" SET "snapshotSha" = ${p(1)}, "snapshotSize" = ${p(2)}, "refs" = ${p(3)} WHERE "id" = ${p(4)}`, [ref.sha, ref.size, shaRefs(String(r.snapshot)), r.id]);
        moved++;
      }
    }
  }

  // 技能正文、MCP 工具清单（config 里的一个字段）：按 id 往后翻，已换成 …Sha 的跳过
  for (const f of CONFIG_FIELDS) {
    let after = "";
    for (;;) {
      const rows = (await q.query(
        `SELECT d."id", d."config", COALESCE(a."workspaceId", '${ORPHAN_WS}') AS "ws" FROM "${f.table}" d LEFT JOIN "assets" a ON a."locatorId" = d."id" WHERE d."id" > ${p(1)} ORDER BY d."id" LIMIT ${BATCH}`,
        [after],
      )) as { id: string; config: string; ws: string }[];
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      for (const r of rows) {
        let cfg: Record<string, unknown>;
        try {
          cfg = JSON.parse(r.config || "{}");
        } catch {
          continue;
        }
        if (!cfg || typeof cfg !== "object" || cfg[f.key] === undefined) continue;
        const ref = await putBlob(r.ws, f.json ? JSON.stringify(cfg[f.key]) : String(cfg[f.key] ?? ""));
        delete cfg[f.key];
        await q.query(`UPDATE "${f.table}" SET "config" = ${p(1)} WHERE "id" = ${p(2)}`, [JSON.stringify({ ...cfg, [`${f.key}Sha`]: ref.sha, [`${f.key}Size`]: ref.size }), r.id]);
        moved++;
      }
    }
  }

  // 评测结果：单条超过 64 KB 的转存（字符数超过 64 KB / 3 才可能超过，先按它粗筛）
  {
    let after = "";
    for (;;) {
      const rows = (await q.query(`SELECT "id", "workspaceId", "data" FROM "eval_results" WHERE "id" > ${p(1)} AND ${pg ? `octet_length("data") > ${PAYLOAD_LIMIT}` : `LENGTH("data") > ${Math.floor(PAYLOAD_LIMIT / 3)}`} ORDER BY "id" LIMIT ${BATCH}`, [after])) as {
        id: string;
        workspaceId: string;
        data: string;
      }[];
      if (!rows.length) break;
      after = rows[rows.length - 1].id;
      for (const r of rows) {
        const next = await offloadPayload(r.workspaceId, String(r.data));
        if (next === r.data) continue;
        await q.query(`UPDATE "eval_results" SET "data" = ${p(1)} WHERE "id" = ${p(2)}`, [next, r.id]);
        moved++;
      }
    }
  }

  // 核对：没有漏填的行，每个 sha 都真的在对象存储里；都对上才删旧列
  for (const [table, col, wsSql] of [
    ["asset_pages", "content", `COALESCE(a."workspaceId", '${ORPHAN_WS}')`],
    ["asset_versions", "snapshot", `d."workspaceId"`],
  ] as const) {
    if (!(await columnsOf(q, table)).includes(col)) continue;
    const sha = `${col}Sha`;
    const left = (await q.query(`SELECT COUNT(*) AS "n" FROM "${table}" WHERE "${col}" IS NOT NULL AND "${sha}" = ''`)) as { n: number | string }[];
    if (Number(left[0]?.n) > 0) throw new Error(`迁移 AssetContentBlobs：${table}.${col} 还有 ${left[0]!.n} 行没有搬进对象存储`);
    const join = table === "asset_pages" ? `LEFT JOIN "assets" a ON a."locatorId" = d."id"` : "";
    for (const r of (await q.query(`SELECT DISTINCT ${wsSql} AS "ws", d."${sha}" AS "sha" FROM "${table}" d ${join} WHERE d."${sha}" <> ''`)) as { ws: string; sha: string }[])
      if (!(await hasBlob(r.ws, r.sha))) throw new Error(`迁移 AssetContentBlobs：${table}.${col} 的内容 ${r.ws}/${r.sha} 不在对象存储里`);
  }
  return moved;
}

export class AssetContentBlobs1758000080800 implements MigrationInterface {
  name = "AssetContentBlobs1758000080800";

  public async up(q: QueryRunner): Promise<void> {
    await moveAssetContent(q);
    for (const [table, col] of [["asset_pages", "content"], ["asset_versions", "snapshot"]] as const) if ((await columnsOf(q, table)).includes(col)) await q.query(`ALTER TABLE "${table}" DROP COLUMN "${col}"`);
  }

  /** 回退：旧列加回来、按 sha 从对象存储取回内容（对象存储里的内容不删） */
  public async down(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const p = (i: number) => (pg ? `$${i}` : "?");
    const { getBlobText } = await import("../../blobs/store.ts");
    const { inflatePayload, PAYLOAD_PREFIX } = await import("../../blobs/payload.ts");
    await addColumn(q, "asset_pages", "content", "TEXT NOT NULL DEFAULT ''");
    for (const r of (await q.query(`SELECT d."id", d."contentSha" AS "sha", COALESCE(a."workspaceId", '${ORPHAN_WS}') AS "ws" FROM "asset_pages" d LEFT JOIN "assets" a ON a."locatorId" = d."id" WHERE d."contentSha" <> ''`)) as { id: string; sha: string; ws: string }[])
      await q.query(`UPDATE "asset_pages" SET "content" = ${p(1)} WHERE "id" = ${p(2)}`, [await getBlobText(r.ws, r.sha), r.id]);
    for (const c of ["contentSha", "contentSize", "searchText"]) await q.query(`ALTER TABLE "asset_pages" DROP COLUMN "${c}"`);
    await addColumn(q, "asset_versions", "snapshot", "TEXT NOT NULL DEFAULT ''");
    for (const r of (await q.query(`SELECT "id", "workspaceId", "snapshotSha" AS "sha" FROM "asset_versions" WHERE "snapshotSha" <> ''`)) as { id: string; workspaceId: string; sha: string }[])
      await q.query(`UPDATE "asset_versions" SET "snapshot" = ${p(1)} WHERE "id" = ${p(2)}`, [await getBlobText(r.workspaceId, r.sha), r.id]);
    for (const c of ["snapshotSha", "snapshotSize", "refs"]) await q.query(`ALTER TABLE "asset_versions" DROP COLUMN "${c}"`);
    for (const f of CONFIG_FIELDS)
      for (const r of (await q.query(`SELECT d."id", d."config", COALESCE(a."workspaceId", '${ORPHAN_WS}') AS "ws" FROM "${f.table}" d LEFT JOIN "assets" a ON a."locatorId" = d."id" WHERE d."config" LIKE ${p(1)}`, [`%"${f.key}Sha"%`])) as { id: string; config: string; ws: string }[]) {
        const cfg = JSON.parse(r.config);
        const sha = cfg[`${f.key}Sha`];
        if (typeof sha !== "string" || !sha) continue;
        const text = await getBlobText(r.ws, sha);
        delete cfg[`${f.key}Sha`];
        delete cfg[`${f.key}Size`];
        await q.query(`UPDATE "${f.table}" SET "config" = ${p(1)} WHERE "id" = ${p(2)}`, [JSON.stringify({ ...cfg, [f.key]: f.json ? JSON.parse(text) : text }), r.id]);
      }
    for (const r of (await q.query(`SELECT "id", "workspaceId", "data" FROM "eval_results" WHERE "data" LIKE ${p(1)}`, [PAYLOAD_PREFIX + "%"])) as { id: string; workspaceId: string; data: string }[])
      await q.query(`UPDATE "eval_results" SET "data" = ${p(1)} WHERE "id" = ${p(2)}`, [await inflatePayload(r.workspaceId, r.data), r.id]);
  }
}
