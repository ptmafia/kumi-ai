import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 字体（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「字体」）：
 * - asset_files.font：字体资产（file，mime 为字体）的元信息小 JSON { family, weight, style, glyphs, kind }（上传时解析，资产库与字体选择器读它）；
 * - landing_page_versions.fonts：这一版发布产物带的字体清单小 JSON [{ src, file, subset, bytes }]（发布时子集化的结果；
 *   src 是源里的字体字节 sha、file 是发出的文件名，子集在对象存储里按 sha 存，保留期按这一列认引用）。
 * 可重复执行：列已在就跳过。只写 sqlite 与 pg。
 */
export class FontAssets1758000081800 implements MigrationInterface {
  name = "FontAssets1758000081800";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "asset_files", "font"))) await q.query(`ALTER TABLE "asset_files" ADD COLUMN "font" TEXT`);
    if (!(await this.has(q, "landing_page_versions", "fonts"))) await q.query(`ALTER TABLE "landing_page_versions" ADD COLUMN "fonts" TEXT`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "landing_page_versions", "fonts")) await q.query(`ALTER TABLE "landing_page_versions" DROP COLUMN "fonts"`);
    if (await this.has(q, "asset_files", "font")) await q.query(`ALTER TABLE "asset_files" DROP COLUMN "font"`);
  }
}
