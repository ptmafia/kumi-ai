import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 表单答卷的「已走完几步」与设备大类单独成列（server/forms/analytics.ts）：漏斗各步计数、按设备分布在数据库里 GROUP BY，
 * 不必把答卷读进内存（原来在 meta JSON 里，只能读出来解析）。系统未上线，不回填。写法同 1758000079700-UserTheme，幂等。
 */
export class FormResponseStep1758000080100 implements MigrationInterface {
  name = "FormResponseStep1758000080100";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const has = async (c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("form_responses")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn("form_responses", c);
    if (!(await has("step"))) await q.query(`ALTER TABLE "form_responses" ADD "step" INTEGER NOT NULL DEFAULT 0`);
    if (!(await has("device"))) await q.query(`ALTER TABLE "form_responses" ADD "device" TEXT NOT NULL DEFAULT 'unknown'`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_form_responses_updated ON "form_responses"("formId", "updatedAt")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_form_responses_updated`);
    await q.query(`ALTER TABLE "form_responses" DROP COLUMN "device"`);
    await q.query(`ALTER TABLE "form_responses" DROP COLUMN "step"`);
  }
}
