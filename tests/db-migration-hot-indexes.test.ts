/** 热路径索引：心跳 / 回收 / 启动收尾 / 会话读取 / 会话锁释放 / 过期清理的查询不能全表扫描（mysql 下无索引的 UPDATE 还会锁住扫过的每一行）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("hot-indexes");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");

async function indexNames(table: string): Promise<string[]> {
  const ds = getDataSource();
  const d = ds.options.type;
  if (d === "better-sqlite3") return ((await ds.query(`PRAGMA index_list(${table})`)) as any[]).map((r) => r.name);
  if (d === "postgres") return ((await ds.query(`SELECT indexname FROM pg_indexes WHERE tablename = $1`, [table])) as any[]).map((r) => r.indexname);
  return ((await ds.query(`SHOW INDEX FROM \`${table}\``)) as any[]).map((r) => r.Key_name);
}

test("runs / sessions / auth_sessions / oauth_states 上的热路径索引都在", async () => {
  const runs = await indexNames("runs");
  for (const n of ["idx_runs_status_heartbeat", "idx_runs_instance_status", "idx_runs_session"]) assert.ok(runs.includes(n), `runs.${n}：${runs}`);
  assert.ok((await indexNames("sessions")).includes("idx_sessions_active_run"));
  assert.ok((await indexNames("auth_sessions")).includes("idx_auth_sessions_expires"));
  assert.ok((await indexNames("oauth_states")).includes("idx_oauth_states_expires"));
});

test("迁移幂等：再执行一次 up 不报错", async () => {
  const { HotIndexes1758000014000 } = await import("../server/db/migrations/1758000014000-HotIndexes.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new HotIndexes1758000014000().up(q);
  } finally {
    await q.release();
  }
});
