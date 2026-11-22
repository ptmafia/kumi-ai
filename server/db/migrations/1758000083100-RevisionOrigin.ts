import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 修订的来源对象（计划 2026-11-22-ptengine-native Task 16）：module_revisions 加 origin（可空）——这一笔是从哪条建议来的
 * （区块数据建议：`lpbs:<调用号>:<建议编号>`，shared/landing-pages/block-suggestions.ts suggestionOrigin）。采用与撤回那两笔都记同一个 origin，
 * 对话里的建议卡据此显示「已采用 · 撤回」/「已撤回 · 可以再采用」，刷新、换设备都一样。按 (assetId, origin) 查，每个资产最多 50 行，不另建索引。
 * 写法同 1758000082800：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class RevisionOrigin1758000083100 implements MigrationInterface {
  name = "RevisionOrigin1758000083100";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "module_revisions", "origin"))) await q.query(`ALTER TABLE "module_revisions" ADD COLUMN "origin" VARCHAR(160) NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "module_revisions", "origin")) await q.query(`ALTER TABLE "module_revisions" DROP COLUMN "origin"`);
  }
}
