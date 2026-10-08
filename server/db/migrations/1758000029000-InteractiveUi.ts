import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 交互卡片 P0（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §8）：
 *   actions.kind        approval（工具确认）/ question（ask_user 提问），默认 approval，旧行由默认值回填；
 *   actions.preview     写操作的预览快照（PreviewView，含参数 schema，脱敏后存），可空；
 *   actions.editedArgs  修改后执行的参数（原参数仍在 args），可空；
 *   actions.answer      问题的回答，可空；
 *   asset_messages.card 存成资产的卡片（ResolvedCard + 核对结果的 JSON），可空——普通消息没有。
 * 新状态值 awaiting_input / answered / skipped 不改结构（status 是字符串列）。三方言写法，加列前先查存在，可重复执行。
 */
export class InteractiveUi1758000029000 implements MigrationInterface {
  name = "InteractiveUi1758000029000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    const add = async (t: string, c: string, def: string) => {
      if (!(await hasColumn(t, c))) await q.query(`ALTER TABLE ${Q(t)} ADD ${Q(c)} ${def}`);
    };
    await add("actions", "kind", "VARCHAR(16) NOT NULL DEFAULT 'approval'");
    await add("actions", "preview", `${BIG} NULL`);
    await add("actions", "editedArgs", `${BIG} NULL`);
    await add("actions", "answer", `${BIG} NULL`);
    await add("asset_messages", "card", `${BIG} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    for (const c of ["answer", "editedArgs", "preview", "kind"]) await q.query(`ALTER TABLE ${QUOTE}actions${QUOTE} DROP COLUMN ${QUOTE}${c}${QUOTE}`);
    await q.query(`ALTER TABLE ${QUOTE}asset_messages${QUOTE} DROP COLUMN ${QUOTE}card${QUOTE}`);
  }
}
