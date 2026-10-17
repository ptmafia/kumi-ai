import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 记忆的结构（语言无关设计 3.1「记忆」行，计划 WP4）：user_memories 加两列——
 *   kind       preference / definition / format_rule / fact（写入时由模型声明；用户在设置页写的、旧的为 NULL，后台整理会补）；
 *   structure  JSON：{ term?, aliases?, rule? }（定义的说法、别名、一句话的规则）。
 * 写法同 1758000056000-PersonalMemory：加列前查列，可重复执行。只写 sqlite 与 pg。
 */
const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class MemoryStructure1758000074400 implements MigrationInterface {
  name = "MemoryStructure1758000074400";

  public async up(q: QueryRunner): Promise<void> {
    if (!(await hasColumnOf(q, "user_memories", "kind"))) await q.query(`ALTER TABLE "user_memories" ADD "kind" VARCHAR(16) NULL`);
    if (!(await hasColumnOf(q, "user_memories", "structure"))) await q.query(`ALTER TABLE "user_memories" ADD "structure" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await hasColumnOf(q, "user_memories", "structure")) await q.query(`ALTER TABLE "user_memories" DROP COLUMN "structure"`);
    if (await hasColumnOf(q, "user_memories", "kind")) await q.query(`ALTER TABLE "user_memories" DROP COLUMN "kind"`);
  }
}
