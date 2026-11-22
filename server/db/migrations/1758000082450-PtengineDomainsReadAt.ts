import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 档案采集域名的读取时间（整改 A6，docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md）：ptengine_profiles 加 domainsReadAt——
 * 库里这份采集域名是什么时候开始从 Ptengine 读的。唯一写口 setProfileDomains（server/integrations/ptengine/profiles.ts）只收读得更晚的一份，
 * 两次并发读时后返回的旧列表写不进，按它重算的域名登记状态也不会回退。写法同 1758000082200：列已在就跳过，可重复执行。只写 sqlite 与 pg。
 */
export class PtengineDomainsReadAt1758000082450 implements MigrationInterface {
  name = "PtengineDomainsReadAt1758000082450";

  private async has(q: QueryRunner, table: string, col: string): Promise<boolean> {
    const cols =
      q.connection.options.type === "postgres"
        ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
        : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
    return cols.includes(col);
  }

  public async up(q: QueryRunner): Promise<void> {
    const MS = q.connection.options.type === "postgres" ? "BIGINT" : "INTEGER";
    if (!(await this.has(q, "ptengine_profiles", "domainsReadAt"))) await q.query(`ALTER TABLE "ptengine_profiles" ADD COLUMN "domainsReadAt" ${MS} NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await this.has(q, "ptengine_profiles", "domainsReadAt")) await q.query(`ALTER TABLE "ptengine_profiles" DROP COLUMN "domainsReadAt"`);
  }
}
