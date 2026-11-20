import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页版本的 SEO 快照进对象存储（大内容放对象存储，设计 2026-11-19 §11；Task 4 评审 I3）：
 * landing_page_versions.settings（1758000081300 加的 JSON 列）→ settingsSha + settingsSize，正文 putBlob；搬完删旧列。
 * 同时给**发布过**但还没有快照的版本补一份，免得老页面一律显示「草稿里有还没发布的修改」：标题优先取这一版成品里原有的 <title>、描述取原有的
 * description meta，没有再用页面现在的标题；快照标 legacy——发布时不改这一版原来的 head（成品没有标题时只补标题，别的不注入）。
 * 可重复执行：列已加就跳过；已有 sha 的行不再处理；旧列不在了就不搬。只写 sqlite 与 pg。
 */
async function columnsOf(q: QueryRunner, table: string): Promise<string[]> {
  return q.connection.options.type === "postgres"
    ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
    : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
}

/** HTML 实体还原（成品里转义过的标题 / 描述） */
const decode = (t: string) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();

export async function moveVersionSettings(q: QueryRunner): Promise<{ moved: number; backfilled: number }> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const { putBlob } = await import("../../blobs/store.ts");
  const { normalizeSeo } = await import("../../../shared/landing-pages/seo.ts");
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
    `SELECT v."pageId", v."version", v."workspaceId", v."compiledSha", p."settings" FROM "landing_page_versions" v JOIN "landing_pages" p ON p."id" = v."pageId" WHERE v."published" = 1 AND v."settingsSha" IS NULL`,
  )) as { pageId: string; version: number; workspaceId: string; compiledSha: string | null; settings: string }[];
  const { getBlobText } = await import("../../blobs/store.ts");
  let backfilled = 0;
  for (const r of old) {
    let s: Record<string, unknown> = {};
    try {
      s = JSON.parse(r.settings || "{}") as Record<string, unknown>;
    } catch {
      /* 坏数据按空 */
    }
    const page = normalizeSeo(s.seo);
    const compiled = r.compiledSha ? await getBlobText(r.workspaceId, r.compiledSha).catch(() => "") : "";
    const head = compiled.slice(0, Math.max(0, compiled.search(/<\/head>/i)));
    // i18n-ignore：结构 · 成品 head 里原有的 <title> 与 description meta（与语言无关；没命中就用页面现在的标题、没有描述）
    const oldTitle = decode(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? "");
    // i18n-ignore：结构 · 同上
    const metaDesc = /<meta\b[^>]*\bname=["']?description["']?[^>]*>/i.exec(head)?.[0] ?? "";
    // i18n-ignore：结构 · meta 的 content 属性（与语言无关；没命中就没有描述）
    const oldDesc = decode(/\bcontent=["']([^"']*)["']/i.exec(metaDesc)?.[1] ?? "");
    const seo = normalizeSeo({ title: oldTitle || page.title, description: oldDesc });
    const snap = { seo, seoFixes: null, favicon: null, legacy: true };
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
