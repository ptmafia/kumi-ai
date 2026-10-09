import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 运行保护（server/engine/loop-guard.ts）：runs.guard——这次运行里平台做过的保护动作（重复调用、复用结果、提醒收尾、
 * 达到上限后的收尾轮），JSON 文本，可空。界面重新打开会话时据此显示「重复调用，已复用结果」「已提醒收尾」
 * 「已达到上限 · 已给出总结」。不回填。三方言写法，先查存在，可重复执行。
 */
export class RunGuard1758000034700 implements MigrationInterface {
  name = "RunGuard1758000034700";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("runs", "guard"))) await q.query(`ALTER TABLE ${Q("runs")} ADD ${Q("guard")} TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}guard${QUOTE}`);
  }
}
