import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §5.1）：runs.agentId = 这次运行实际回答的 Agent。
 * 被点名的运行 runs.agentId ≠ sessions.agentId；按 Agent 的统计（近 7 天运行、评估的运行记录）一律按这一列算。
 *   加列：NOT NULL DEFAULT ''（mysql VARCHAR(64)，sqlite / pg TEXT），索引 idx_runs_agent (workspaceId, agentId, createdAt)。
 *   回填：顶层运行（lane 为空）取 sessions.agentId；子运行（call_agent）逐行从 snapshot 的 id 取（JS 分批）；取不到的留 ''。
 * 三方言写法，先查存在，可重复执行。
 */
export class RunAgent1758000029100 implements MigrationInterface {
  name = "RunAgent1758000029100";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("runs", "agentId"))) await q.query(`ALTER TABLE ${Q("runs")} ADD ${Q("agentId")} ${d === "mysql" ? "VARCHAR(64)" : "TEXT"} NOT NULL DEFAULT ''`);
    const hasIndex =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA index_list("runs")`)) as { name: string }[]).some((x) => x.name === "idx_runs_agent")
        : d === "mysql"
          ? ((await q.query("SHOW INDEX FROM `runs` WHERE Key_name = 'idx_runs_agent'")) as unknown[]).length > 0
          : ((await q.query(`SELECT 1 FROM pg_indexes WHERE indexname = 'idx_runs_agent'`)) as unknown[]).length > 0;
    if (!hasIndex) await q.query(`CREATE INDEX ${Q("idx_runs_agent")} ON ${Q("runs")} (${Q("workspaceId")}, ${Q("agentId")}, ${Q("createdAt")})`);
    // 顶层运行：会话的主 Agent（迁移之前没有点名，顶层运行一律是它）
    await q.query(
      `UPDATE ${Q("runs")} SET ${Q("agentId")} = COALESCE((SELECT ${Q("s")}.${Q("agentId")} FROM ${Q("sessions")} ${Q("s")} WHERE ${Q("s")}.${Q("id")} = ${Q("runs")}.${Q("sessionId")}), '') ` +
        `WHERE ${Q("agentId")} = '' AND ${Q("lane")} IS NULL`,
    );
    // 子运行：snapshot 是子 Agent 的资源快照（JSON），取它的 id
    for (;;) {
      const rows = (await q.query(`SELECT ${Q("id")}, ${Q("snapshot")} FROM ${Q("runs")} WHERE ${Q("agentId")} = '' AND ${Q("lane")} IS NOT NULL ORDER BY ${Q("id")} LIMIT 200`)) as { id: string; snapshot: string }[];
      if (!rows.length) break;
      for (const r of rows) {
        let agentId = "";
        try {
          const v = JSON.parse(r.snapshot)?.id;
          if (typeof v === "string") agentId = v.slice(0, 64);
        } catch {
          /* 快照坏了：留空 */
        }
        // 取不到的写一个不会再被选中的占位（'-'），避免死循环；之后再改回 ''
        await q.query(`UPDATE ${Q("runs")} SET ${Q("agentId")} = ${d === "postgres" ? "$1" : "?"} WHERE ${Q("id")} = ${d === "postgres" ? "$2" : "?"}`, [agentId || "-", r.id]);
      }
    }
    await q.query(`UPDATE ${Q("runs")} SET ${Q("agentId")} = '' WHERE ${Q("agentId")} = '-'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    await q.query(d === "mysql" ? "DROP INDEX `idx_runs_agent` ON `runs`" : `DROP INDEX ${QUOTE}idx_runs_agent${QUOTE}`);
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}agentId${QUOTE}`);
  }
}
