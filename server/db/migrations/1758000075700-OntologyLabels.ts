import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 本体的多语言叫法（语言无关设计 3.1「本体」行，计划 WP17）：onto_versions 加一列 labels——
 *   JSON：{ langs, at, items: { <条目>: { <语言>: [叫法…] } }, src: { <条目>: <原文摘要> } }，
 *   指标、口径名、类型、维度选项、触发词、场景名在各语言里的叫法。发布后由模型生成，按版本存（server/ontology/name-labels.ts）；
 *   没生成过是 NULL（照用原文）。
 * 写法同 1758000074400-MemoryStructure：加列前查列，可重复执行。只写 sqlite 与 pg。
 */
const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class OntologyLabels1758000075700 implements MigrationInterface {
  name = "OntologyLabels1758000075700";

  public async up(q: QueryRunner): Promise<void> {
    if (!(await hasColumnOf(q, "onto_versions", "labels"))) await q.query(`ALTER TABLE "onto_versions" ADD "labels" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await hasColumnOf(q, "onto_versions", "labels")) await q.query(`ALTER TABLE "onto_versions" DROP COLUMN "labels"`);
  }
}
