import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * runs.instanceId / runs.heartbeatAt（spec §4 Phase 10 实例识别）：记录驱动这次运行的实例与最近心跳。
 * 启动收尾只处理本实例的运行、遗留无 instanceId 的运行，或心跳超过 INSTANCE_STALE_MS 的运行——
 * 别的实例正在驱动的运行不能被误判为 interrupted。两列都可为空，幂等。
 */
export class RunInstance1758000008000 implements MigrationInterface {
  name = "RunInstance1758000008000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const has = async (col: string) =>
      d === "better-sqlite3"
        ? ((await q.query(`PRAGMA table_info(runs)`)) as any[]).some((c) => c.name === col)
        : await q.hasColumn("runs", col);
    if (!(await has("instanceId"))) await q.query(`ALTER TABLE ${Q("runs")} ADD COLUMN ${Q("instanceId")} ${KEY}`);
    if (!(await has("heartbeatAt"))) await q.query(`ALTER TABLE ${Q("runs")} ADD COLUMN ${Q("heartbeatAt")} ${MS}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}heartbeatAt${QUOTE}`);
    await q.query(`ALTER TABLE ${QUOTE}runs${QUOTE} DROP COLUMN ${QUOTE}instanceId${QUOTE}`);
  }
}
