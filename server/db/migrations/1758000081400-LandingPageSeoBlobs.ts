import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页版本的 SEO 快照进对象存储（大内容放对象存储，设计 2026-11-19 §11；Task 4 评审 I3）：
 * landing_page_versions.settings（1758000081300 加的 JSON 列）→ settingsSha + settingsSize，正文 putBlob；搬完删旧列。
 * 同时给**发布过**但还没有快照的版本补一份（按页面现在的 SEO 设置），免得老页面一律显示「草稿里有还没发布的修改」。
 * 可重复执行：列已加就跳过；已有 sha 的行不再处理；旧列不在了就不搬。只写 sqlite 与 pg。
 */
async function columnsOf(q: QueryRunner, table: string): Promise<string[]> {
  return q.connection.options.type === "postgres"
    ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
    : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
}

export async function moveVersionSettings(q: QueryRunner): Promise<{ moved: number; backfilled: number }> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const { putBlob } = await import("../../blobs/store.ts");
  const { normalizeSeo, normalizeFixes } = await import("../../../shared/landing-pages/seo.ts");
  let cols = await columnsOf(q, "landing_page_versions");
  if (!cols.includes("settingsSha")) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "settingsSha" varchar(64) NULL`);
  if (!cols.includes("settingsSize")) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "settingsSize" INTEGER NULL`);
  cols = await columnsOf(q, "landing_page_versions");
  let moved = 0;
  if (cols.includes("settings")) {
    const rows = (await q.query(`SELECT "pageId", "version", "workspaceId", "settings" FROM "landing_page_versions" WHERE "settings" IS NOT NULL AND "settingsSha" IS NULL`)) as { pageId: string; version: number; workspaceId: string; settings: string }[];
    for (const r of rows) {
      const ref = await putBlob(r.workspaceId, r.settings);
      await q.query(`UPDATE "landing_page_versions" SET "settingsSha" = ${p(1)}, "settingsSize" = ${p(2)} WHERE "pageId" = ${p(3)} AND "version" = ${p(4)}`, [ref.sha, ref.size, r.pageId, r.version]);
      moved++;
    }
  }
  // 发布过、没有快照的版本：按页面现在的 SEO 设置补（老页面的标题已在 1758000081300 补成页面名称）
  const old = (await q.query(
    `SELECT v."pageId", v."version", v."workspaceId", p."settings" FROM "landing_page_versions" v JOIN "landing_pages" p ON p."id" = v."pageId" WHERE v."published" = 1 AND v."settingsSha" IS NULL`,
  )) as { pageId: string; version: number; workspaceId: string; settings: string }[];
  let backfilled = 0;
  for (const r of old) {
    let s: Record<string, unknown> = {};
    try {
      s = JSON.parse(r.settings || "{}") as Record<string, unknown>;
    } catch {
      /* 坏数据按空 */
    }
    const seo = normalizeSeo(s.seo);
    const snap = { seo, seoFixes: normalizeFixes(s.seoFixes), favicon: seo.faviconUrl || null };
    const ref = await putBlob(r.workspaceId, JSON.stringify(snap));
    await q.query(`UPDATE "landing_page_versions" SET "settingsSha" = ${p(1)}, "settingsSize" = ${p(2)} WHERE "pageId" = ${p(3)} AND "version" = ${p(4)}`, [ref.sha, ref.size, r.pageId, r.version]);
    backfilled++;
  }
  return { moved, backfilled };
}

export class LandingPageSeoBlobs1758000081400 implements MigrationInterface {
  name = "LandingPageSeoBlobs1758000081400";

  public async up(q: QueryRunner): Promise<void> {
    await moveVersionSettings(q);
    if ((await columnsOf(q, "landing_page_versions")).includes("settings")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "settings"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "settingsSha"`);
    await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "settingsSize"`);
  }
}
