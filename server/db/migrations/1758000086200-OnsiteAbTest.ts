import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 站内触达的可选 A/B（计划 2026-11-22-ptengine-native Task 32；设计 §9.12）：onsite_messages 加
 *   abStartedAt  这一轮 A/B 测试开始生效的时刻（开着 A/B 的发布 / 更新投放做完时条件写；结束测试、停止后清空）：报告与判胜按它算天数与日期范围；
 *   abWonAt      这一轮第一次判出胜者的时刻（条件写只记一次，与 ab_tests.wonAt 同一做法）：「判出胜者」提醒按它只发一次；
 *   abEnd        正在结束 A/B 时人确认的那一份（JSON { keep, learning }：留下哪一版、那一刻冻结的结论）——确认时与转「更新投放中」同一条条件写写进，
 *                后台步骤（含崩溃接手、重试）按它做，做完 / 放弃后清空（正确性状态进库，不靠任务 payload）。
 * 写法同 1758000085900：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class OnsiteAbTest1758000086200 implements MigrationInterface {
  name = "OnsiteAbTest1758000086200";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "onsite_messages", "abStartedAt"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "abStartedAt" BIGINT NULL`);
    if (!(await this.has(q, "onsite_messages", "abWonAt"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "abWonAt" BIGINT NULL`);
    if (!(await this.has(q, "onsite_messages", "abEnd"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "abEnd" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const c of ["abEnd", "abWonAt", "abStartedAt"]) if (await this.has(q, "onsite_messages", c)) await q.query(`ALTER TABLE "onsite_messages" DROP COLUMN "${c}"`);
  }
}
