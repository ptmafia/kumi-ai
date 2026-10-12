import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * spans：harness 与 AI 的 telemetry span（spec §4 Phase 7）。由 server/engine/telemetry.ts 的
 * TelemetryContext 实现在 span 结束时写入；按 runId 查询（GET /runs/:id/spans）。
 * 属性 JSON 已脱敏。两种方言写法与 1758000002000-InterruptedEffects.ts 一致，幂等。
 */
export class Spans1758000005000 implements MigrationInterface {
  name = "Spans1758000005000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = "TEXT";
    const BIG = "TEXT";
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const QUOTE = '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists =
      d === "better-sqlite3"
        ? (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name='spans'")).length > 0
        : await q.hasTable("spans");
    if (exists) return;
    await q.query(`CREATE TABLE ${Q("spans")}(${[
      c("id", `${KEY} PRIMARY KEY`),
      c("workspaceId", `${KEY} NOT NULL`),
      c("runId", `${KEY} NOT NULL`),
      c("parentId", KEY),
      c("name", `${KEY} NOT NULL`),
      c("attributes", `${BIG} NOT NULL`),
      c("startedAt", `${MS} NOT NULL`),
      c("endedAt", `${MS} NOT NULL`),
      c("status", `${KEY} NOT NULL`),
      c("error", "TEXT"),
    ].join(",")})`);
    const on = `${Q("spans")}(${Q("runId")}, ${Q("startedAt")})`;
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_spans_run ON ${on}`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = '"';
    await q.query(`DROP TABLE ${QUOTE}spans${QUOTE}`);
  }
}
