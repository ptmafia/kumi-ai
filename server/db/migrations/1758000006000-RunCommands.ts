import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * run_commands：跨实例的运行命令（spec §4 Phase 10）。steer / followUp / nextRun / cancelQueued / cancel
 * 由任一实例写入，驱动该运行的实例在运行期间轮询执行并写 handledAt / result。
 * 三方言写法与 1758000005000-Spans.ts 一致，幂等。
 */
export class RunCommands1758000006000 implements MigrationInterface {
  name = "RunCommands1758000006000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='run_commands'")).length > 0
        : await q.hasTable("run_commands");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("run_commands")}(${[
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("runId", `${KEY} NOT NULL`),
      c("kind", `${KEY} NOT NULL`),
      c("payload", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("handledAt", MS),
      c("result", "TEXT"),
    ].join(",")})`);
    const on = `${Q("run_commands")}(${Q("runId")}, ${Q("handledAt")})`;
    await q.query(
      d === "mysql" ? `CREATE INDEX idx_run_commands_run ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_run_commands_run ON ${on}`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`DROP TABLE ${QUOTE}run_commands${QUOTE}`);
  }
}
