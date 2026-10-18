import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 场景候选的英文写法（语言无关设计 §3.4「候选用英文写说明，名称保留原文」，计划 WP16）：onto_versions 加一列 candidateEn——
 *   JSON：{ key, en: { name, description, covers }, at }，key 是名称 + 说明 + 叫法的摘要。场景发布后由模型生成，按版本存（server/ontology/candidate-en.ts）；
 *   没生成过是 NULL（照用原文）。
 * 写法同 1758000074400-MemoryStructure：加列前查列，可重复执行。只写 sqlite 与 pg。
 */
const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class CandidateEn1758000076100 implements MigrationInterface {
  name = "CandidateEn1758000076100";

  public async up(q: QueryRunner): Promise<void> {
    if (!(await hasColumnOf(q, "onto_versions", "candidateEn"))) await q.query(`ALTER TABLE "onto_versions" ADD "candidateEn" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await hasColumnOf(q, "onto_versions", "candidateEn")) await q.query(`ALTER TABLE "onto_versions" DROP COLUMN "candidateEn"`);
  }
}
