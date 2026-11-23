import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * A/B 测试收尾（计划 2026-11-22-ptengine-native Task 24）：ab_tests 加两列——
 * - promotedVersion：推全时版本 B 写成的页面版本（推全编排第一步存下；去重样式只跟着这一版、撤回推全时核对线上仍是它）；
 * - undoneAt：撤回推全完成的时间（毫秒；页面回到原版，测试不会重新开始）。
 * 写法同 1758000083900：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class AbTestsPromote1758000084300 implements MigrationInterface {
  name = "AbTestsPromote1758000084300";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "ab_tests", "promotedVersion"))) await q.query(`ALTER TABLE "ab_tests" ADD COLUMN "promotedVersion" INTEGER NULL`);
    if (!(await this.has(q, "ab_tests", "undoneAt"))) await q.query(`ALTER TABLE "ab_tests" ADD COLUMN "undoneAt" BIGINT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "ab_tests", "undoneAt")) await q.query(`ALTER TABLE "ab_tests" DROP COLUMN "undoneAt"`);
    if (await this.has(q, "ab_tests", "promotedVersion")) await q.query(`ALTER TABLE "ab_tests" DROP COLUMN "promotedVersion"`);
  }
}
