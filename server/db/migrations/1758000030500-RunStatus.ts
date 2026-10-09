import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 运行状态（docs/superpowers/plans/2026-10-09-run-status.md §S1）：
 *   - session_reads：每人每个会话一个已读点（userId + sessionId 主键；workspaceId 用于按空间计数），readAt 毫秒；
 *   - sessions.lastFinishedAt：最近一次顶层运行结束的时间（可空）；结束在已读点之后 = 未读；
 *   - runs.reasoningMs：这次运行模型推理的累计时长（毫秒，默认 0）。
 * 不回填：没有已读记录的会话不算未读（从没打开过、分享来没看过的都不亮）。三方言写法，先查存在，可重复执行。
 */
export class RunStatus1758000030500 implements MigrationInterface {
  name = "RunStatus1758000030500";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await exists("session_reads")))
      await q.query(
        `CREATE TABLE ${Q("session_reads")}(${Q("userId")} ${VC(64)} NOT NULL, ${Q("sessionId")} ${VC(64)} NOT NULL, ${Q("workspaceId")} ${VC(64)} NOT NULL, ${Q("readAt")} ${MS} NOT NULL, PRIMARY KEY (${Q("userId")}, ${Q("sessionId")}))`,
      );
    try {
      const on = `${Q("session_reads")}(${Q("workspaceId")},${Q("userId")})`;
      await q.query(d === "mysql" ? `CREATE INDEX idx_session_reads_ws ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_session_reads_ws ON ${on}`);
    } catch (e: any) {
      if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
    }
    if (!(await hasColumn("sessions", "lastFinishedAt"))) await q.query(`ALTER TABLE ${Q("sessions")} ADD ${Q("lastFinishedAt")} ${MS} NULL`);
    if (!(await hasColumn("runs", "reasoningMs"))) await q.query(`ALTER TABLE ${Q("runs")} ADD ${Q("reasoningMs")} INTEGER NOT NULL DEFAULT 0`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}reasoningMs${QUOTE}`);
    await q.query(`ALTER TABLE ${QUOTE}sessions${QUOTE} DROP COLUMN ${QUOTE}lastFinishedAt${QUOTE}`);
    await q.query(`DROP TABLE ${QUOTE}session_reads${QUOTE}`);
  }
}
