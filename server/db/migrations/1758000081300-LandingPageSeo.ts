import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页的 SEO 与分享（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2）：
 * - landing_page_versions 加 settings（这一版的 SEO 与分享快照，JSON，几 KB 以内）与 icon32Sha / icon180Sha（网站图标两档，内容在对象存储里）。
 * - 已有页面的 settings.seo.title 补成页面名称（新建页面的默认；页面标题没填会阻止发布）。
 * 可重复执行（列存在就不加；已有标题的不改）。只写 sqlite 与 pg。
 * （settings 列随后由 1758000081400 搬进对象存储并删掉，换成 settingsSha / settingsSize。）
 */
export class LandingPageSeo1758000081300 implements MigrationInterface {
  name = "LandingPageSeo1758000081300";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const cols = d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("landing_page_versions")`)) as { name: string }[]).map((c) => c.name) : ((await q.getTable("landing_page_versions"))?.columns.map((c) => c.name) ?? []);
    // 已经搬过对象存储（1758000081400 跑过）就不再加回旧列
    if (!cols.includes("settings") && !cols.includes("settingsSha")) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "settings" TEXT NULL`);
    if (!cols.includes("icon32Sha")) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "icon32Sha" varchar(64) NULL`);
    if (!cols.includes("icon180Sha")) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "icon180Sha" varchar(64) NULL`);
    const rows = (await q.query(`SELECT p."id", p."settings", a."name" FROM "landing_pages" p JOIN "assets" a ON a."id" = p."id"`)) as { id: string; settings: string; name: string }[];
    for (const r of rows) {
      let s: Record<string, unknown>;
      try {
        s = JSON.parse(r.settings || "{}") as Record<string, unknown>;
      } catch {
        s = {};
      }
      const seo = (s.seo && typeof s.seo === "object" ? s.seo : {}) as Record<string, unknown>;
      if (typeof seo.title === "string" && seo.title.trim()) continue;
      const next = JSON.stringify({ ...s, seo: { ...seo, title: String(r.name ?? "").trim().slice(0, 80) } });
      await q.query(`UPDATE "landing_pages" SET "settings" = ${d === "postgres" ? "$1" : "?"} WHERE "id" = ${d === "postgres" ? "$2" : "?"}`, [next, r.id]);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "settings"`);
    await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "icon32Sha"`);
    await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "icon180Sha"`);
  }
}
