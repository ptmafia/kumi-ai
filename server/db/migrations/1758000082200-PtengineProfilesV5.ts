import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Ptengine 档案的新版分析开通情况（计划 2026-11-22-ptengine-native Task 10、检查点 CP-5）：ptengine_profiles 加
 * v5Status（enabled / not_enabled；null = 还没探测过）与 v5CheckedAt（最近一次只读探测的时间）。导入后的初始化与「重新检查」写回。
 * 写法同 1758000082100：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class PtengineProfilesV51758000082200 implements MigrationInterface {
  name = "PtengineProfilesV51758000082200";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const MS = pg ? "BIGINT" : "INTEGER";
    const KEY = "VARCHAR(16)";
    if (!(await this.has(q, "ptengine_profiles", "v5Status"))) await q.query(`ALTER TABLE "ptengine_profiles" ADD COLUMN "v5Status" ${KEY} NULL`);
    if (!(await this.has(q, "ptengine_profiles", "v5CheckedAt"))) await q.query(`ALTER TABLE "ptengine_profiles" ADD COLUMN "v5CheckedAt" ${MS} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "ptengine_profiles", "v5CheckedAt")) await q.query(`ALTER TABLE "ptengine_profiles" DROP COLUMN "v5CheckedAt"`);
    if (await this.has(q, "ptengine_profiles", "v5Status")) await q.query(`ALTER TABLE "ptengine_profiles" DROP COLUMN "v5Status"`);
  }
}
