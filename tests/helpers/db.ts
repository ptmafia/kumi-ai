import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "../../server/store.ts";

/**
 * 三方言共用的测试夹具。TEST_DB 选方言，默认 sqlite（本地与 CI 零依赖）。
 * pg / mysql 下所有测试文件共用同一个库、每个文件 dropSchema 重建，因此
 * test:pg / test:mysql 必须 --test-concurrency=1 串行跑（Task 12 Step 2）。
 * 夹具一律用 repo()：在调用方的 tx() 里自动落进那个事务（Task 4B）。
 */
export function testDialect(): "sqlite" | "pg" | "mysql" {
  const kind = process.env.TEST_DB || "sqlite";
  if (kind === "sqlite" || kind === "pg" || kind === "mysql") return kind;
  throw new Error(`TEST_DB 只支持 sqlite | pg | mysql，收到 ${kind}`);
}

export function testDbUrl(): string | undefined {
  const kind = testDialect();
  if (kind === "sqlite") return undefined;
  // 与 tests/db-data-source.test.ts 同一道闸：共享库会被 dropSchema，必须显式确认
  if (process.env.DB_SMOKE !== "1")
    throw new Error(`TEST_DB=${kind} 会对目标库执行 dropSchema，请显式传 DB_SMOKE=1`);
  if (kind === "pg")
    // 5433 是本项目自己的 pi-studio-pg 容器（Task 4B Step 5）；5432 属于别的项目，禁止连接
    return process.env.TEST_PG_URL || "postgres://postgres:postgres@127.0.0.1:5433/studio";
  return process.env.TEST_MYSQL_URL || "mysql://root:studio@127.0.0.1:3307/studio";
}

export async function setupTestDb(label: string): Promise<void> {
  // DATA_DIR 一律 mkdtemp：pg/mysql 下 JSONL 会话文件等仍写 DATA_DIR，不能落进真实 ./data
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), `pi-studio-${label}-`));
  const url = testDbUrl();
  if (url) process.env.DATABASE_URL = url;
  else delete process.env.DATABASE_URL;
  const { initDb } = await import("../../server/db/data-source.ts");
  // initDb 内部已 runMigrations()，不再重复调用。共享库每次跑前清空，sqlite 用新临时目录
  await initDb({ dropSchema: !!url });
}

export async function teardownTestDb(): Promise<void> {
  const { closeDb } = await import("../../server/db/data-source.ts");
  await closeDb();
}

export async function seedUser(id: string, email = `${id}@example.com`): Promise<void> {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Users } = await import("../../server/db/entities.ts");
  await repo(Users).insert({ id, email, name: id, password: "x", createdAt: Date.now() });
}

export async function seedWorkspace(
  opts: { workspaceId?: string; userId?: string; name?: string } = {},
): Promise<{ ctx: Context; workspaceId: string; userId: string }> {
  const workspaceId = opts.workspaceId ?? "ws_fixture";
  const userId = opts.userId ?? "u_fixture";
  const { repo, tx } = await import("../../server/db/data-source.ts");
  const { Workspaces, Memberships } = await import("../../server/db/entities.ts");
  // 调用方已在 tx() 里时，这个 tx() 直接加入外层事务（Task 4B 的嵌套语义）
  await tx(async () => {
    await seedUser(userId);
    await repo(Workspaces).insert({
      id: workspaceId, name: opts.name ?? "Fixture",
      createdAt: Date.now(), settings: "{}", secret: null,
    });
    await repo(Memberships).insert({ workspaceId, userId, role: "owner" });
  });
  return { ctx: { workspaceId, userId, role: "owner" }, workspaceId, userId };
}

export async function countRows(table: string): Promise<number> {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Users } = await import("../../server/db/entities.ts");
  // 经 repo().manager 取当前上下文的 manager：在调用方的 tx() 里时能看到未提交的行
  const r: any[] = await repo(Users).manager.query(`SELECT COUNT(*) AS c FROM ${table}`);
  return Number(r[0].c ?? r[0].count);
}

export async function messagesOfSession(sessionId: string) {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Messages } = await import("../../server/db/entities.ts");
  // 按 seq 排序，取代原先的 ORDER BY rowid
  return repo(Messages).find({ where: { sessionId }, order: { seq: "ASC" } });
}

export async function lastEventOfType(runId: string, type: string) {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Events } = await import("../../server/db/entities.ts");
  return repo(Events).findOne({ where: { runId, type }, order: { id: "DESC" } });
}

/**
 * 过渡期适配（ORM 迁移 Task 8 / Ruling M）：store.ts 不再导出同步的裸连接 `db`，
 * 旧测试里大量 `db.prepare(sql).get/all/run(...)` 先换成这个异步等价物、补上 await，
 * 只求回归网恢复可跑。SQL 原样透传给当前连接（`?` 占位符，只保证 sqlite），
 * 方言参数化与 rowid 断言的清理留给 Task 12。
 * run() 返回 { changes }，与 node:sqlite 的 StatementResultingChanges 对齐。
 */
export const legacyDb = {
  prepare(sql: string) {
    const exec = async (params: unknown[]) => {
      // emit() 与 actions 终态更新改为按 runId 异步排队落库（ORM 迁移 Task 8）；旧测试
      // 普遍"驱动完立刻查表"，这里先等所有已排队的写入落库，保持原先同步写入时的可见性。
      const { allEventsFlushed } = await import("../../server/runtime.ts");
      await allEventsFlushed();
      const { getDataSource } = await import("../../server/db/data-source.ts");
      const ds = getDataSource();
      const qr = ds.createQueryRunner();
      try {
        return await qr.query(sql, params, true);
      } finally {
        // better-sqlite3 驱动全进程共用一个 queryRunner，不能 release；其他方言要还回池
        if (ds.options.type !== "better-sqlite3") await qr.release();
      }
    };
    const rows = (r: any): any[] => (Array.isArray(r.records) ? r.records : Array.isArray(r.raw) ? r.raw : []);
    return {
      get: async (...params: unknown[]): Promise<any> => rows(await exec(params))[0],
      all: async (...params: unknown[]): Promise<any[]> => rows(await exec(params)),
      run: async (...params: unknown[]): Promise<{ changes: number }> => ({
        changes: Number((await exec(params)).affected ?? 0),
      }),
    };
  },
};
