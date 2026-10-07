import type { MigrationInterface, QueryRunner } from "typeorm";

/** Agent 评估（docs/superpowers/specs/2026-10-07-agent-eval-design.md §3）：评估集明细、评估任务、逐条结果（兼作队列）、Agent 的自动评估策略。新增表，幂等。 */
export class AgentEval1758000025000 implements MigrationInterface {
  name = "AgentEval1758000025000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const BOOL = d === "postgres" ? "BOOLEAN" : d === "mysql" ? "TINYINT(1)" : "INTEGER";
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      try {
        await q.query(d === "mysql" ? `CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON ${on}` : `CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    await create("asset_evalsets", [c("id", `${VC(64)} PRIMARY KEY`), c("cases", `${BIG} NOT NULL`)]);
    await create("eval_runs", [
      c("id", `${VC(64)} PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("kind", `${VC(16)} NOT NULL`),
      c("agentId", `${VC(64)} NOT NULL`),
      c("setId", VC(64)),
      c("day", VC(10)),
      c("config", `${BIG} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("total", "INTEGER NOT NULL DEFAULT 0"),
      c("done", "INTEGER NOT NULL DEFAULT 0"),
      c("passed", "INTEGER NOT NULL DEFAULT 0"),
      c("failed", "INTEGER NOT NULL DEFAULT 0"),
      c("summary", `${BIG} NOT NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("finishedAt", MS),
      c("error", "TEXT"),
    ]);
    await index("idx_eval_runs_agent", "eval_runs", ["workspaceId", "agentId", "createdAt"]);
    await index("uq_eval_runs_auto_day", "eval_runs", ["agentId", "day"], true);
    await create("eval_results", [
      c("id", `${VC(64)} PRIMARY KEY`),
      c("evalRunId", `${VC(64)} NOT NULL`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("agentId", `${VC(64)} NOT NULL`),
      c("caseId", VC(64)),
      c("sourceRunId", VC(64)),
      c("sessionId", VC(64)),
      c("input", `${BIG} NOT NULL`),
      c("actualOutput", `${BIG} NOT NULL`),
      c("expectedOutput", `${BIG} NOT NULL`),
      c("data", `${BIG} NOT NULL`),
      c("scores", `${BIG} NOT NULL`),
      c("passed", BOOL),
      c("status", `${VC(16)} NOT NULL`),
      c("error", "TEXT"),
      c("attempts", "INTEGER NOT NULL DEFAULT 0"),
      c("heartbeatAt", MS),
      c("instanceId", VC(128)),
      c("createdAt", `${MS} NOT NULL`),
      c("finishedAt", MS),
    ]);
    await index("idx_eval_results_run", "eval_results", ["evalRunId", "createdAt"]);
    await index("idx_eval_results_queue", "eval_results", ["status", "heartbeatAt"]);
    await index("idx_eval_results_agent", "eval_results", ["workspaceId", "agentId", "createdAt"]);
    await index("idx_eval_results_source", "eval_results", ["sourceRunId"]);
    await create("eval_policies", [
      c("agentId", `${VC(64)} PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("enabled", `${BOOL} NOT NULL DEFAULT ${d === "postgres" ? "FALSE" : "0"}`),
      c("samplePercent", "INTEGER NOT NULL DEFAULT 20"),
      c("metrics", `${BIG} NOT NULL`),
      c("judge", "TEXT NOT NULL"),
      c("updatedBy", `${VC(64)} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    for (const t of ["eval_policies", "eval_results", "eval_runs", "asset_evalsets"]) await q.query(`DROP TABLE ${QUOTE}${t}${QUOTE}`);
  }
}
