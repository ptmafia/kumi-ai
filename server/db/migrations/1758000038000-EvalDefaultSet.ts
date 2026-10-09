import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Agent 的默认评估集（2026-10-10，起草按意图初始化）：eval_policies.defaultSetId。新建 Agent 时起草生成的评估用例写进一份评估集，
 * 记在这里；编辑页「质量」页签显示它、一键去评估。只加一列可空列，存量策略保持 NULL。幂等：列已存在时跳过。
 */
export class EvalDefaultSet1758000038000 implements MigrationInterface {
  name = "EvalDefaultSet1758000038000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("eval_policies", "defaultSetId"))) await q.query(`ALTER TABLE ${Q("eval_policies")} ADD ${Q("defaultSetId")} VARCHAR(64) NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}eval_policies${QUOTE} DROP COLUMN ${QUOTE}defaultSetId${QUOTE}`);
  }
}
