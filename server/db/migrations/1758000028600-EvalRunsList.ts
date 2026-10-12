import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 评估任务列表分页（规模化审查 S-50）：不限定 Agent 时按 (workspaceId, createdAt) 倒序翻页，加这条索引
 * （原有的 idx_eval_runs_agent 以 agentId 为第二列，只适合按 Agent 查）。只加索引，幂等。
 */
export class EvalRunsList1758000028600 implements MigrationInterface {
  name = "EvalRunsList1758000028600";
  // pg 上建索引用 CONCURRENTLY（不锁写，docs/DEPLOY.md 第 5 节），不能放在事务里；各步都幂等，中途失败重跑即可
  transaction = false as const;

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = '"';
    const on = `${QUOTE}eval_runs${QUOTE}(${QUOTE}workspaceId${QUOTE},${QUOTE}createdAt${QUOTE})`;
    if (d === "postgres") {
      const bad = await q.query(`SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1 AND NOT i.indisvalid`, ["idx_eval_runs_ws_created"]);
      if (bad.length) await q.query("DROP INDEX CONCURRENTLY IF EXISTS idx_eval_runs_ws_created");
    }
    await q.query(
      d === "postgres"
        ? `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_eval_runs_ws_created ON ${on}`
        : `CREATE INDEX IF NOT EXISTS idx_eval_runs_ws_created ON ${on}`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    await q.query("DROP INDEX IF EXISTS idx_eval_runs_ws_created");
  }
}
