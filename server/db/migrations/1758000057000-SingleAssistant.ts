import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 单一主助手 Kumi（设计 docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.7 / §7；计划 §0.2-4）。只做结构：
 *   sessions.build           TEXT NULL：搭建模式标记（JSON，shared/assistant.ts parseSessionBuild）
 *   eval_runs.targetVersion  INT NULL：评估对象是 Kumi 时记 settings.assistant.version
 * 数据（建 Kumi 行、删示例 Agent 与构建助手、改会话归属）放启动时幂等的 ensureKumiAgents()（server/engine/kumi-migrate.ts），
 * 迁移里拿不到资产层。加列前查列，可重复执行。
 */
export const SINGLE_ASSISTANT_COLUMNS = [
  ["sessions", "build", "TEXT NULL"],
  ["eval_runs", "targetVersion", "INTEGER NULL"],
] as const;

const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

const quote = (q: QueryRunner) => (q.connection.options.type === "mysql" ? "`" : '"');

export class SingleAssistant1758000057000 implements MigrationInterface {
  name = "SingleAssistant1758000057000";

  public async up(q: QueryRunner): Promise<void> {
    const Q = (n: string) => `${quote(q)}${n}${quote(q)}`;
    for (const [t, c, type] of SINGLE_ASSISTANT_COLUMNS) if (!(await hasColumnOf(q, t, c))) await q.query(`ALTER TABLE ${Q(t)} ADD ${Q(c)} ${type}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const Q = (n: string) => `${quote(q)}${n}${quote(q)}`;
    for (const [t, c] of [...SINGLE_ASSISTANT_COLUMNS].reverse()) if (await hasColumnOf(q, t, c)) await q.query(`ALTER TABLE ${Q(t)} DROP COLUMN ${Q(c)}`);
  }
}
