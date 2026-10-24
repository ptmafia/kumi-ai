import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 不再有中国区：billing_subscriptions 删两列——
 *   - region：部署区域（cn / global），只剩一套后没有意义；
 *   - previous：中国区付款通知书「先开通、14 天没到账回到原套餐」时存的开通前状态（pending_payment 一并去掉）。
 * 写法同 1758000075700-OntologyLabels：删列前查列，可重复执行。只写 sqlite 与 pg。down 只把列建回来（空的），删掉的值不恢复。
 */
const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class BillingGlobalOnly1758000077500 implements MigrationInterface {
  name = "BillingGlobalOnly1758000077500";

  public async up(q: QueryRunner): Promise<void> {
    if (await hasColumnOf(q, "billing_subscriptions", "region")) await q.query(`ALTER TABLE "billing_subscriptions" DROP COLUMN "region"`);
    if (await hasColumnOf(q, "billing_subscriptions", "previous")) await q.query(`ALTER TABLE "billing_subscriptions" DROP COLUMN "previous"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (!(await hasColumnOf(q, "billing_subscriptions", "region"))) await q.query(`ALTER TABLE "billing_subscriptions" ADD "region" TEXT NOT NULL DEFAULT 'global'`);
    if (!(await hasColumnOf(q, "billing_subscriptions", "previous"))) await q.query(`ALTER TABLE "billing_subscriptions" ADD "previous" TEXT NULL`);
  }
}
