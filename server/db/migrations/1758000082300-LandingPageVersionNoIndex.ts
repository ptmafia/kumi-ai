import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页版本的「关闭搜索引擎收录」（第 1 期整改 A2，docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md）：landing_page_versions 加 noIndex（0 / 1）。
 * SEO 快照本身在对象存储里（settingsSha）；客户域名的路径表（server/domains/routes.ts）每次同步要知道每一页是否 noindex，
 * 发布时从快照抄一份进版本行，同步时一条查询读出，不逐页读对象存储。版本不可变，这一列随版本写一次。
 * 已有版本按各自的 SEO 快照回填（快照 seo.noIndex 为 true 的写 1；读不到快照的按 0）。
 * 写法同 1758000082200：列已在就跳过，可重复执行（回填只看列还是 0 的行）。只写 sqlite 与 pg。
 */

/** 按版本行的 SEO 快照（对象存储，settingsSha）回填 noIndex；返回改了几行 */
export async function backfillNoIndex(q: QueryRunner): Promise<number> {
  const pg = q.connection.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const { getBlobText } = await import("../../blobs/store.ts");
  const rows = (await q.query(`SELECT "pageId", "version", "workspaceId", "settingsSha" FROM "landing_page_versions" WHERE "settingsSha" IS NOT NULL AND "noIndex" = 0`)) as { pageId: string; version: number; workspaceId: string; settingsSha: string }[];
  let changed = 0;
  for (const r of rows) {
    let noIndex = false;
    try {
      noIndex = (JSON.parse(await getBlobText(r.workspaceId, r.settingsSha)) as { seo?: { noIndex?: unknown } }).seo?.noIndex === true;
    } catch {
      noIndex = false; // 快照读不到或坏了：按允许收录
    }
    if (!noIndex) continue;
    await q.query(`UPDATE "landing_page_versions" SET "noIndex" = 1 WHERE "pageId" = ${p(1)} AND "version" = ${p(2)}`, [r.pageId, r.version]);
    changed++;
  }
  return changed;
}

export class LandingPageVersionNoIndex1758000082300 implements MigrationInterface {
  name = "LandingPageVersionNoIndex1758000082300";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "landing_page_versions", "noIndex"))) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "noIndex" INTEGER NOT NULL DEFAULT 0`);
    await backfillNoIndex(q);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "landing_page_versions", "noIndex")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "noIndex"`);
  }
}
