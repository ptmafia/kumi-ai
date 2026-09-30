import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 子 Agent 走父会话 harness 的 lane（spec §4 Phase 4）之后，子运行不再有自己的会话行，
 * 靠 runs 上的三列标识：
 *   lane             这次运行跑在会话的哪条 lane（顶层运行为 NULL，即 main）
 *   parentRunId      发起它的父运行
 *   parentToolCallId 父运行里那次 call_agent 调用的 toolCallId，前端据此把子步骤挂回去
 *
 * 三方言写法与 1758000002000-InterruptedEffects.ts 一致。幂等：列已存在则跳过
 * （sqlite 用 PRAGMA table_info，pg/mysql 用 hasColumn）。
 */
export class RunLanes1758000003000 implements MigrationInterface {
  name = "RunLanes1758000003000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const hasColumn = async (column: string) => {
      if (d === "better-sqlite3") {
        const cols: any[] = await q.query(`PRAGMA table_info(runs)`);
        return cols.some((c) => c.name === column);
      }
      return q.hasColumn("runs", column);
    };
    for (const column of ["lane", "parentRunId", "parentToolCallId"]) {
      if (await hasColumn(column)) continue;
      await q.query(`ALTER TABLE ${Q("runs")} ADD COLUMN ${Q(column)} ${KEY}`);
    }
    const on = `${Q("runs")}(${Q("parentRunId")})`;
    await q.query(
      d === "mysql"
        ? `CREATE INDEX idx_runs_parent ON ${on}`
        : `CREATE INDEX IF NOT EXISTS idx_runs_parent ON ${on}`,
    ).catch((e: unknown) => {
      // mysql 没有 IF NOT EXISTS：索引已存在（重复执行）时忽略
      if (d !== "mysql" || !/Duplicate key name/i.test(String((e as Error)?.message))) throw e;
    });
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    for (const column of ["parentToolCallId", "parentRunId", "lane"])
      await q.query(`ALTER TABLE ${Q("runs")} DROP COLUMN ${Q(column)}`);
  }
}
