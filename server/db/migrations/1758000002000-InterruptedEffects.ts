import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 限制 A 的 A-2：崩溃中断、外部结果未知的工具调用记录表。
 *
 * 由 server/engine/recovery.ts 在落定陈旧操作时写入；server/engine/approval.ts 的
 * before_tool 钩子据此对"同一会话、同一工具、同样参数"的重调强制人工审批。
 *
 * 方言写法与基线（1758000000000-Baseline.ts）一致：标识符一律加引号（postgres 不加
 * 引号会折叠成小写）；键列在 mysql 上是 VARCHAR(255)；大 JSON 列在 mysql 上是
 * LONGTEXT；毫秒时间戳 pg/mysql 用 BIGINT；外键写成表级约束（mysql 不认列内联
 * REFERENCES）。列定义与 server/db/entities.ts 的 InterruptedEffects 必须一致。
 *
 * 幂等：表已存在就跳过（sqlite 存量库、重复启动都不会重建）。
 */
export class InterruptedEffects1758000002000 implements MigrationInterface {
  name = "InterruptedEffects1758000002000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const fk = (col: string, refTable: string) =>
      `FOREIGN KEY(${Q(col)}) REFERENCES ${Q(refTable)}(${Q("id")}) ON DELETE CASCADE`;

    const exists =
      d === "better-sqlite3"
        ? (await q.query(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='interrupted_effects'",
          )).length > 0
        : await q.hasTable("interrupted_effects");
    if (exists) return;

    await q.query(`CREATE TABLE ${Q("interrupted_effects")}(${[
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("sessionId", `${KEY} NOT NULL`),
      c("staleRunId", `${KEY} NOT NULL`),
      c("toolCallId", `${KEY} NOT NULL`),
      c("tool", `${KEY} NOT NULL`),
      c("label", "TEXT"),
      c("argsHash", `${KEY} NOT NULL`),
      c("args", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("announcedRunId", KEY),
      c("acknowledgedAt", MS),
      // 删会话（及删工作空间级联删会话）时一并清掉，与 runs/messages 同一口径。
      fk("workspaceId", "workspaces"),
      fk("sessionId", "sessions"),
    ].join(",")})`);
    const on = `${Q("interrupted_effects")}(${Q("sessionId")})`;
    await q.query(
      d === "mysql"
        ? `CREATE INDEX idx_interrupted_effects_session ON ${on}`
        : `CREATE INDEX IF NOT EXISTS idx_interrupted_effects_session ON ${on}`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    // 只是一张新表、不改存量数据，可以安全回滚。
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}interrupted_effects${QUOTE}`);
  }
}
