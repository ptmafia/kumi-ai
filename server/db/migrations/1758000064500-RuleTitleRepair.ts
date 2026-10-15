import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 修好以前存下的自动规则标题（稳定性审查 C5 的存量数据）：7504743a 之前，create_rule 自动起的标题在「09:00」的冒号处截断，
 * 存成了「00 检查：当出现…」。新规则已经不会这样（shared/ontology/rules.ts 的 ruleConditionText）；这里把存量的去掉开头的「00 检查：」。
 * 只认这一种坏形状：开头一到两位数字 + 空白 +「检查」+ 冒号（全角 / 半角），后面还有内容。可重复执行。只写 sqlite 与 pg。
 */
export const BROKEN_RULE_TITLE = /^\d{1,2}\s*检查\s*[：:]\s*(?=\S)/;

export class RuleTitleRepair1758000064500 implements MigrationInterface {
  name = "RuleTitleRepair1758000064500";

  public async up(q: QueryRunner): Promise<void> {
    const pg = q.connection.options.type === "postgres";
    const exists = pg ? await q.hasTable("onto_rules") : (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='onto_rules'`)).length > 0;
    if (!exists) return;
    const rows: { id: string; title: string }[] = await q.query(`SELECT "id" AS "id", "title" AS "title" FROM "onto_rules" WHERE "title" LIKE '%检查%'`);
    for (const r of rows) {
      if (!BROKEN_RULE_TITLE.test(String(r.title))) continue;
      const fixed = String(r.title).replace(BROKEN_RULE_TITLE, "");
      await q.query(`UPDATE "onto_rules" SET "title" = ${pg ? "$1" : "?"} WHERE "id" = ${pg ? "$2" : "?"}`, [fixed, r.id]);
    }
  }

  public async down(): Promise<void> {
    // 只修数据，不可逆也不需要逆
  }
}
