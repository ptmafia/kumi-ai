import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * plans.handoffs：企划做过的页面（「做成页面」，server/plans/handoff.ts）——[{ pageId, planRev, at, act }] 的小 JSON（最多 100 条）。
 * 以前记在草稿正文里：写一次就要给草稿加修订号，打开着的企划编辑器下一笔保存会撞 409。单独一列、按整格条件更新，不动 draftRev。
 * 可重复执行：列已在就跳过。只写 sqlite 与 pg。
 */
export class PlanHandoffs1758000081700 implements MigrationInterface {
  name = "PlanHandoffs1758000081700";

  private async has(q: QueryRunner): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable("plans"))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("plans")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes("handoffs");
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q))) await q.query(`ALTER TABLE "plans" ADD COLUMN "handoffs" TEXT NOT NULL DEFAULT '[]'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q)) await q.query(`ALTER TABLE "plans" DROP COLUMN "handoffs"`);
  }
}
