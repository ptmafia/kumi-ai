import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 多节点就绪（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13，Task 3C）：
 *   - rate_windows：跨节点共享的限流计数窗口（server/cluster/ratelimit.ts）。一个键一行：n = 这个窗口里的次数，resetAt = 窗口结束（毫秒）；
 *     过期行由限流自己顺手清（按 resetAt 的索引）。
 *   - forms.ontoSweep：表单答卷补写进本体的进度（server/forms/ontology.ts，原来记在进程内，各节点各扫一遍）。JSON { sig, after, at }。
 * 可重复执行（IF NOT EXISTS / 先查列）。只写 sqlite 与 pg。
 */
export class ClusterState1758000081000 implements MigrationInterface {
  name = "ClusterState1758000081000";

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS "rate_windows" ("id" varchar(255) PRIMARY KEY NOT NULL, "n" integer NOT NULL DEFAULT 0, "resetAt" bigint NOT NULL)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_rate_windows_reset ON "rate_windows"("resetAt")`);
    const has =
      q.connection.options.type === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info(forms)`)) as { name: string }[]).some((c) => c.name === "ontoSweep")
        : await q.hasColumn("forms", "ontoSweep");
    if (!has) await q.query(`ALTER TABLE "forms" ADD COLUMN "ontoSweep" text`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "rate_windows"`);
    await q.query(`ALTER TABLE "forms" DROP COLUMN "ontoSweep"`);
  }
}
