import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 区块配置冲突时「保留」（计划 2026-11-22-ptengine-native Task 14）：landing_page_block_configs 加 keptBy / keptAt——
 * 这个地址在 Ptengine 里已有不是 Kumi 写的区块配置时，有人选了保留它（谁、什么时候）。记在服务端：全团队、各设备看到同一个结论；
 * 保留期间发布不再测量、不写入（blocks.ts runBlockConfig），可以随时改为接管（接管、写成、换地址 / 档案时清掉）。
 * 写法同 1758000082700：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class LandingPageBlockKeep1758000082800 implements MigrationInterface {
  name = "LandingPageBlockKeep1758000082800";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    const MS = q.connection.options.type === "postgres" ? "BIGINT" : "INTEGER";
    if (!(await this.has(q, "landing_page_block_configs", "keptBy"))) await q.query(`ALTER TABLE "landing_page_block_configs" ADD COLUMN "keptBy" VARCHAR(64) NULL`);
    if (!(await this.has(q, "landing_page_block_configs", "keptAt"))) await q.query(`ALTER TABLE "landing_page_block_configs" ADD COLUMN "keptAt" ${MS} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "landing_page_block_configs", "keptAt")) await q.query(`ALTER TABLE "landing_page_block_configs" DROP COLUMN "keptAt"`);
    if (await this.has(q, "landing_page_block_configs", "keptBy")) await q.query(`ALTER TABLE "landing_page_block_configs" DROP COLUMN "keptBy"`);
  }
}
