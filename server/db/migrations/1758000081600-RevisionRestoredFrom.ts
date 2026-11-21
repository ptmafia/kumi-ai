import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * module_revisions.restoredFrom：这一笔是「回到第 N 笔之前」写出来的（撤回 / 重做），记下 N。
 * 企划编辑器的撤回沿这条链跳过撤回本身与已经撤过的修订，⌘Z 连按不会撤了又恢复；重做 = 回到最近那笔撤回之前（src/features/plans/model.ts undoTargets）。
 * 可重复执行：列已在就跳过。只写 sqlite 与 pg。
 */
export class RevisionRestoredFrom1758000081600 implements MigrationInterface {
  name = "RevisionRestoredFrom1758000081600";

  private async has(q: QueryRunner): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable("module_revisions"))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("module_revisions")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes("restoredFrom");
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q))) await q.query(`ALTER TABLE "module_revisions" ADD COLUMN "restoredFrom" INTEGER NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q)) await q.query(`ALTER TABLE "module_revisions" DROP COLUMN "restoredFrom"`);
  }
}
