import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * B2 计费自助（docs/superpowers/specs/2026-10-26-b2-design.md）：billing_subscriptions 加 seatsNext——
 * 下个周期起的编辑者席位数（所有者自助减少额外席位后有值，下个周期生效；null = 没有安排）。seats 仍是本期能用的席位。
 * 写法同 1758000077500-BillingGlobalOnly：加列前查列，可重复执行。只写 sqlite 与 pg。
 */
const hasColumnOf = async (q: QueryRunner, t: string, c: string) =>
  q.connection.options.type === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === c) : await q.hasColumn(t, c);

export class SeatsNext1758000079650 implements MigrationInterface {
  name = "SeatsNext1758000079650";

  public async up(q: QueryRunner): Promise<void> {
    if (!(await hasColumnOf(q, "billing_subscriptions", "seatsNext"))) await q.query(`ALTER TABLE "billing_subscriptions" ADD "seatsNext" INTEGER NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    if (await hasColumnOf(q, "billing_subscriptions", "seatsNext")) await q.query(`ALTER TABLE "billing_subscriptions" DROP COLUMN "seatsNext"`);
  }
}
