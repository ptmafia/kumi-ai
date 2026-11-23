import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 站内触达的发布、更新投放、停止（计划 2026-11-22-ptengine-native Task 29）：onsite_messages 加三列——
 * - publishedSpec：最近一次写进 Ptengine 并生效的投放内容（JSON：比对用的关键字段 + 人群 / 规则 / 创意修订号 / 文案 / 页面事件的页面）。
 *   「更新投放」卡只列相对它的改动、回读与「在 Ptengine 里被改过」都按它比；只有几 KB（信封只记哈希，信封本身不进库）。
 * - publishedInputSha：那一次写进 Ptengine 的完整内容（两端信封 + 投放字段）在对象存储里的哈希——放弃一次没做完的更新时把 Ptengine 原样恢复成它；保留期按这一列登记引用。
 * - drift：同步时发现 Ptengine 里被改过的字段（JSON { fields, at }；没有为 null）。
 * - syncedAt：最近一次与 Ptengine 同步状态的时间（毫秒）。
 * 写法同 1758000084300：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class OnsitePublish1758000085500 implements MigrationInterface {
  name = "OnsitePublish1758000085500";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    if (!(await this.has(q, "onsite_messages", "publishedSpec"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "publishedSpec" TEXT NULL`);
    if (!(await this.has(q, "onsite_messages", "publishedInputSha"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "publishedInputSha" VARCHAR(64) NULL`);
    if (!(await this.has(q, "onsite_messages", "drift"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "drift" TEXT NULL`);
    if (!(await this.has(q, "onsite_messages", "syncedAt"))) await q.query(`ALTER TABLE "onsite_messages" ADD COLUMN "syncedAt" BIGINT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const c of ["syncedAt", "drift", "publishedInputSha", "publishedSpec"]) if (await this.has(q, "onsite_messages", c)) await q.query(`ALTER TABLE "onsite_messages" DROP COLUMN "${c}"`);
  }
}
