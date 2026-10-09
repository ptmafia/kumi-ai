import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 运行用时不算等你的时间（第四轮真实模型走查后裁定，docs/ui-patterns.md「运行中与等待」）：
 *   - runs.waitedMs：这次运行里「等人确认 / 回答」的累计时长（毫秒，默认 0；多个等待重叠只算一次）。
 *     server/engine/human-wait.ts 每次等待结束时写；用时 = finishedAt − createdAt − waitedMs。
 * 不回填：旧运行按 0 算（用时与以前一样）。三方言写法，先查存在，可重复执行。
 */
export class RunWait1758000034500 implements MigrationInterface {
  name = "RunWait1758000034500";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const hasColumn = async (t: string, c: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);
    if (!(await hasColumn("runs", "waitedMs"))) await q.query(`ALTER TABLE ${Q("runs")} ADD ${Q("waitedMs")} INTEGER NOT NULL DEFAULT 0`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}waitedMs${QUOTE}`);
  }
}
