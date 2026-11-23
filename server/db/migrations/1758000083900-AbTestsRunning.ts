import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * A/B 测试进行中（计划 2026-11-22-ptengine-native Task 23）：ab_tests 加四列——
 * - conclusion：测试结论 JSON（shared/abtests/report.ts AbConclusion：停止时可选记「未判出胜者」；Task 24 推全 / 保留原版记谁胜出），本体「A/B 测试」与结论回流读它；
 * - variantBlocksSha：版本 B 在 Ptengine 里的区块配置快照（对象存储；与 landing_page_block_configs.writtenConfigSha 同一种快照），区块成绩按版本切时把版本 B 的块名对回 data-pt-block；
 * - wonAt：第一次判出胜者的时间（毫秒；之后数据波动也不清掉）。本体「A/B 测试」的「判出胜者时间」读它，判出胜者的提醒按它对每个测试只发一次；
 * - rebases：测试期间原版发布过的新版本 JSON（[{ from, to, at }]，版本 B 跟着重放的那几次），报告与本体标注「测试期间原版发布过第 N 版」。
 * 写法同 1758000082800：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class AbTestsRunning1758000083900 implements MigrationInterface {
  name = "AbTestsRunning1758000083900";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "ab_tests", "conclusion"))) await q.query(`ALTER TABLE "ab_tests" ADD COLUMN "conclusion" TEXT NULL`);
    if (!(await this.has(q, "ab_tests", "variantBlocksSha"))) await q.query(`ALTER TABLE "ab_tests" ADD COLUMN "variantBlocksSha" VARCHAR(64) NULL`);
    if (!(await this.has(q, "ab_tests", "wonAt"))) await q.query(`ALTER TABLE "ab_tests" ADD COLUMN "wonAt" BIGINT NULL`);
    if (!(await this.has(q, "ab_tests", "rebases"))) await q.query(`ALTER TABLE "ab_tests" ADD COLUMN "rebases" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "ab_tests", "rebases")) await q.query(`ALTER TABLE "ab_tests" DROP COLUMN "rebases"`);
    if (await this.has(q, "ab_tests", "wonAt")) await q.query(`ALTER TABLE "ab_tests" DROP COLUMN "wonAt"`);
    if (await this.has(q, "ab_tests", "variantBlocksSha")) await q.query(`ALTER TABLE "ab_tests" DROP COLUMN "variantBlocksSha"`);
    if (await this.has(q, "ab_tests", "conclusion")) await q.query(`ALTER TABLE "ab_tests" DROP COLUMN "conclusion"`);
  }
}
