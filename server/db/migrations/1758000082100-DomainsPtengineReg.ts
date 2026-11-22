import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Ptengine 采集登记的提醒（设计 docs/superpowers/specs/2026-11-22-domains.md §3.5；计划 2026-11-22-ptengine-native Task 6）：
 * domains 加 ptengineRegAt（ptengineReg 最近一次变化的时间：needs_action 的 24 小时提醒从这里计时）与
 * ptengineRemindedAt（24 小时提醒发过的时间：条件更新 WHERE ptengineRemindedAt IS NULL 抢到的那一路才发，多节点只发一次）。
 * 写法同 1758000082000：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class DomainsPtengineReg1758000082100 implements MigrationInterface {
  name = "DomainsPtengineReg1758000082100";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    const MS = q.connection.options.type === "postgres" ? "BIGINT" : "INTEGER";
    if (!(await this.has(q, "domains", "ptengineRegAt"))) await q.query(`ALTER TABLE "domains" ADD COLUMN "ptengineRegAt" ${MS} NULL`);
    if (!(await this.has(q, "domains", "ptengineRemindedAt"))) await q.query(`ALTER TABLE "domains" ADD COLUMN "ptengineRemindedAt" ${MS} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "domains", "ptengineRemindedAt")) await q.query(`ALTER TABLE "domains" DROP COLUMN "ptengineRemindedAt"`);
    if (await this.has(q, "domains", "ptengineRegAt")) await q.query(`ALTER TABLE "domains" DROP COLUMN "ptengineRegAt"`);
  }
}
