import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 热路径索引（生产加固 2026-10-07，审查 D1）：
 *   runs(status, heartbeatAt)     失联运行回收（每个实例每 HEARTBEAT_MS 一次）
 *   runs(instanceId, status)      启动收尾、心跳
 *   runs(sessionId, createdAt)    会话详情读运行；pg 的会话删除级联（pg 不会自动给外键建索引）
 *   sessions(activeRun)           回收 / 收尾按 activeRun 释放会话锁（mysql 无索引的 UPDATE 会锁住扫过的所有行）
 *   auth_sessions / oauth_states (expiresAt)  过期清理
 * 只加索引、不改表，滚动发布期间旧版本代码不受影响。pg 用 CONCURRENTLY（不锁表写入），所以本迁移不包事务。
 */
export class HotIndexes1758000014000 implements MigrationInterface {
  name = "HotIndexes1758000014000";
  transaction = false as const;

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const index = async (name: string, table: string, cols: string[]) => {
      // pg：上次 CONCURRENTLY 建到一半失败会留下 INVALID 索引，IF NOT EXISTS 会把它当成已建好——先删掉无效的再建
      if (d === "postgres") {
        const bad = await q.query(`SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1 AND NOT i.indisvalid`, [name]);
        if (bad.length) await q.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
      }
      const on = `${Q(table)}(${cols.map(Q).join(",")})`;
      const stmt =
        d === "mysql"
          ? `CREATE INDEX ${name} ON ${on}`
          : d === "postgres"
            ? `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON ${on}`
            : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`;
      try {
        await q.query(stmt);
      } catch (e: any) {
        // mysql 没有 IF NOT EXISTS，重复建索引报 1061，忽略即可
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    await index("idx_runs_status_heartbeat", "runs", ["status", "heartbeatAt"]);
    await index("idx_runs_instance_status", "runs", ["instanceId", "status"]);
    await index("idx_runs_session", "runs", ["sessionId", "createdAt"]);
    await index("idx_sessions_active_run", "sessions", ["activeRun"]);
    await index("idx_auth_sessions_expires", "auth_sessions", ["expiresAt"]);
    await index("idx_oauth_states_expires", "oauth_states", ["expiresAt"]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const drop = async (name: string, table: string) =>
      d === "mysql" ? q.query(`DROP INDEX ${name} ON \`${table}\``) : q.query(`DROP INDEX IF EXISTS ${name}`);
    await drop("idx_oauth_states_expires", "oauth_states");
    await drop("idx_auth_sessions_expires", "auth_sessions");
    await drop("idx_sessions_active_run", "sessions");
    await drop("idx_runs_session", "runs");
    await drop("idx_runs_instance_status", "runs");
    await drop("idx_runs_status_heartbeat", "runs");
  }
}
