import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 站内触达的数据、结论与回流（计划 2026-11-22-ptengine-native Task 31）：onsite_messages 加四列——
 * - learnings：记下的结论（JSON 数组，server/onsite/learning.ts OnsiteLearning：停止时或手动「记一条结论」，那一刻的数冻结 + 一句话；
 *   人群 / 画像 / 页面一起记，find_context 按它们检索）。每条最多几百字节、一条触达最多 20 条，不进对象存储。
 * - quietAt：「24 小时没有曝光」第一次判出的时间（毫秒；条件写，多节点 / 重跑只记一次）。这一轮投放之前判出的（quietAt < publishedAt）不算，重新开始后会再判一次。
 * - recentStats：「近 7 天」三项（JSON { views, clicks, clickRate, submits, start, end, at }：日成绩同步时按数据页签「近 7 天」同一口径算好——曝光是 Ptengine 7 天去重人数、表单提交是同一段日子的 Kumi 答卷；资产库专用列读它，不在列表里调 Ptengine）。
 * - insights：AI 解读的最近一次结果（JSON：1–2 条建议、依据、每条的状态；server/onsite/insights.ts），采用时从这里取，不收客户端给的改动。
 * 写法同 1758000085500：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class OnsiteReport1758000085900 implements MigrationInterface {
  name = "OnsiteReport1758000085900";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "onsite_messages", "learnings"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "learnings" TEXT NULL`);
    if (!(await this.has(q, "onsite_messages", "quietAt"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "quietAt" BIGINT NULL`);
    if (!(await this.has(q, "onsite_messages", "recentStats"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "recentStats" TEXT NULL`);
    if (!(await this.has(q, "onsite_messages", "insights"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "insights" TEXT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const c of ["insights", "recentStats", "quietAt", "learnings"]) if (await this.has(q, "onsite_messages", c)) await q.query(`ALTER TABLE "onsite_messages" DROP COLUMN "${c}"`);
  }
}
