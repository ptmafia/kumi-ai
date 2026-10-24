import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 计费幂等键（发布门槛表 L03，计划 docs/superpowers/plans/2026-10-13-reliability-coherence-share-trust.md G2）：
 *   usage_events.meterKey  运行里的模型响应的幂等键：生成请求「<runId>:<会话（含子 Agent 轨道）>:g:<已定上下文的哈希>」、
 *                          压缩请求「<runId>:<会话>:cmp:<被摘要正文的哈希>」（meterKeyFor，server/engine/durable/generation-params.ts）；
 *                          意图判断「intent:<题组>:<runId>[:<序号>]」（server/engine/decide/index.ts）；运行外的调用（标题、记忆整理、沙箱分钟）为空。
 *   唯一索引 uq_usage_events_meter_key：同一个键第二次写入撞唯一键 → server/billing/meter.ts 跳过、不扣费
 *   （崩溃恢复后重放同一轮、多实例同时写同一次响应时不重复扣）。NULL 不参与唯一（sqlite / pg 都允许多个 NULL）。
 * 信任阶梯的 1758000059100 推迟，所以单独占 1758000059050。可重复执行。
 */
export class UsageMeterKey1758000059050 implements MigrationInterface {
  name = "UsageMeterKey1758000059050";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const has =
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info("usage_events")`)) as { name: string }[]).some((x) => x.name === "meterKey")
        : await q.hasColumn("usage_events", "meterKey");
    if (!has) await q.query(`ALTER TABLE "usage_events" ADD "meterKey" VARCHAR(200) NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "uq_usage_events_meter_key" ON "usage_events" ("meterKey")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "uq_usage_events_meter_key"`);
    await q.query(`ALTER TABLE "usage_events" DROP COLUMN "meterKey"`);
  }
}
