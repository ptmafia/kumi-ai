import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 运行排队（server/engine/run-queue.ts）：工作空间 / 实例的并发名额满了时，会话页发的消息不再 429，而是建一行
 * status = "queued" 的运行，等有空位时由任意实例按先后认领开始。runs.queued 存开始时要用的东西（JSON 文本：
 * 这次的请求、发起人、会话主 Agent），开始时清空。只写 sqlite 与 pg；先查存在，可重复执行。不回填。
 */
export class RunQueue1758000062000 implements MigrationInterface {
  name = "RunQueue1758000062000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const Q = (name: string) => `"${name}"`;
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("runs", "queued"))) await q.query(`ALTER TABLE ${Q("runs")} ADD ${Q("queued")} TEXT NULL`);
    // 排队认领：按状态 + 先后找最早的那条
    await q.query(`CREATE INDEX IF NOT EXISTS idx_runs_status_created ON ${Q("runs")}(${Q("status")}, ${Q("createdAt")})`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS idx_runs_status_created`);
    await q.query(`ALTER TABLE "runs" DROP COLUMN "queued"`);
  }
}
