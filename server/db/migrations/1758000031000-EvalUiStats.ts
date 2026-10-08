import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 交互界面的评估（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §7）：
 *   eval_results.uiStats  这次运行实际出的界面（卡片类型、提问、预览）与卡片数字核对计数的 JSON，可空（小文本）。
 * 评估结果里展示「实际界面」，质量页按天算「卡片数字有出处的比例」——不用读 data 这种大字段。
 * 旧行为空（不参与统计）。三方言写法，加列前先查存在，可重复执行。
 */
export class EvalUiStats1758000031000 implements MigrationInterface {
  name = "EvalUiStats1758000031000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const has =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info("eval_results")`)) as { name: string }[]).some((x) => x.name === "uiStats")
        : await q.hasColumn("eval_results", "uiStats");
    if (!has) await q.query(`ALTER TABLE ${QUOTE}eval_results${QUOTE} ADD ${QUOTE}uiStats${QUOTE} TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}eval_results${QUOTE} DROP COLUMN ${QUOTE}uiStats${QUOTE}`);
  }
}
