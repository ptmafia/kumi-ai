import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 落地页版本的「关闭搜索引擎收录」（第 1 期整改 A2，docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md）：landing_page_versions 加 noIndex（0 / 1）。
 * SEO 快照本身在对象存储里（settingsSha）；客户域名的路径表（server/domains/routes.ts）每次同步要知道每一页是否 noindex，
 * 发布时从快照抄一份进版本行，同步时一条查询读出，不逐页读对象存储。版本不可变，这一列随版本写一次。
 * 写法同 1758000082200：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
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
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "landing_page_versions", "noIndex")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "noIndex"`);
  }
}
