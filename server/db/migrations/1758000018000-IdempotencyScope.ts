import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 幂等键按工作空间隔离（生产加固 2026-10-07，审查 D3）：主键改成 (workspaceId, key)——原来只按 key，
 * 别的空间用过同一个键时本空间的重试不会被去重。key 区分大小写（mysql 用 utf8mb4_bin）。
 * runId / sessionId 可为空：先插一行占位、起完运行再填（并发重试只有一个能占到）。
 * 幂等记录是短期数据（保留期清理会删），直接重建表，不迁移旧行。
 */
export class IdempotencyScope1758000018000 implements MigrationInterface {
  name = "IdempotencyScope1758000018000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const ID = d === "mysql" ? "VARCHAR(64)" : "TEXT";
    const KEYCOL = d === "mysql" ? "VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin" : "TEXT";
    await q.query(`DROP TABLE IF EXISTS ${Q("idempotency")}`);
    await q.query(
      `CREATE TABLE ${Q("idempotency")}(${Q("workspaceId")} ${ID} NOT NULL, ${Q("key")} ${KEYCOL} NOT NULL, ${Q("runId")} ${ID}, ${Q("sessionId")} ${ID}, ${Q("createdAt")} ${MS} NOT NULL, PRIMARY KEY (${Q("workspaceId")}, ${Q("key")}))`,
    );
    const on = `${Q("idempotency")}(${Q("runId")})`;
    await q.query(d === "mysql" ? `CREATE INDEX idx_idempotency_run ON ${on}` : `CREATE INDEX IF NOT EXISTS idx_idempotency_run ON ${on}`);
  }

  public async down(): Promise<void> {
    throw new Error("IdempotencyScope 不支持回滚");
  }
}
