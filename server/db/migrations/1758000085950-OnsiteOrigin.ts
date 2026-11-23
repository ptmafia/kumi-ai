import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 站内触达从哪来（计划 2026-11-22-ptengine-native Task 31 评审 I3）：onsite_messages 加 origin——
 * JSON { kind: "today_proposal", signal: "stock" | "season", key, product?, handle?, ontologyId }：「今天」方案卡「生成草稿」建的草稿记下按哪张卡、哪件商品建的；
 * 投放后商品卖完时「今天」提醒停掉（server/onsite/proposals.ts）。别的起点为空；复制为新草稿不带。
 * 写法同 1758000085900：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class OnsiteOrigin1758000085950 implements MigrationInterface {
  name = "OnsiteOrigin1758000085950";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "onsite_messages", "origin"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "origin" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "onsite_messages", "origin")) await q.query(`ALTER TABLE "onsite_messages" DROP COLUMN "origin"`);
  }
}
