import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * runs.cost：这次运行的模型费用（美元），由 harness 的 usage 事件按连接单价累计
 * （spec §4 Phase 6）。pi-ai 已经按 model.cost（每百万 token）算好每条 usage 行的
 * cost.total，Studio 只做累加。子运行的成本记在子 run 行，不重复计入父运行。
 *
 * 三方言：sqlite REAL / postgres DOUBLE PRECISION / mysql DOUBLE，默认 0。幂等。
 */
export class RunCost1758000004000 implements MigrationInterface {
  name = "RunCost1758000004000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const TYPE = d === "postgres" ? "DOUBLE PRECISION" : d === "mysql" ? "DOUBLE" : "REAL";
    const has =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info(runs)`)) as any[]).some((c) => c.name === "cost")
        : await q.hasColumn("runs", "cost");
    if (has) return;
    await q.query(`ALTER TABLE ${Q("runs")} ADD COLUMN ${Q("cost")} ${TYPE} NOT NULL DEFAULT 0`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}cost${QUOTE}`);
  }
}
