import test, { after } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows, testDbUrl } from "./helpers/db.ts";

await setupTestDb("helpers");
after(async () => { await teardownTestDb(); });

test("DATA_DIR 一律落在系统临时目录，任何方言都不碰 ./data", () => {
  assert.ok(process.env.DATA_DIR?.startsWith(tmpdir()), process.env.DATA_DIR);
});

test("seedWorkspace 建出用户、工作空间与 owner 成员关系", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_h1", userId: "u_h1" });
  assert.deepEqual(ctx, { workspaceId: "ws_h1", userId: "u_h1", role: "owner" });
  assert.equal(await countRows("memberships"), 1);
});

test("在测试自己的 tx() 里调用夹具，随事务一起回滚（Task 4B 语义）", async () => {
  const { tx } = await import("../server/db/data-source.ts");
  const before = await countRows("workspaces");
  await assert.rejects(tx(async () => {
    await seedWorkspace({ workspaceId: "ws_h2", userId: "u_h2" });
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(await countRows("workspaces"), before);
});

/** 临时改环境变量跑 fn，结束后原样恢复（本文件自己的库已按真实方言建好，不受影响）。 */
function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

test("旧冒烟写法（只设 DATABASE_URL、不设 TEST_DB）被拒绝，不静默回退 sqlite", () => {
  for (const url of ["postgres://postgres:postgres@127.0.0.1:5433/studio", "mysql://root:studio@127.0.0.1:3307/studio"])
    withEnv({ TEST_DB: undefined, DB_SMOKE: "1", DATABASE_URL: url }, () => {
      assert.throws(() => testDbUrl(), /拒绝执行[\s\S]*TEST_DB=pg DB_SMOKE=1/);
    });
});

test("TEST_DB 与 DATABASE_URL 的 scheme 不一致时拒绝执行", () => {
  withEnv({ TEST_DB: "pg", DB_SMOKE: "1", DATABASE_URL: "mysql://root:studio@127.0.0.1:3307/studio" }, () => {
    assert.throws(() => testDbUrl(), /拒绝执行/);
  });
  withEnv({ TEST_DB: "mysql", DB_SMOKE: "1", DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5433/studio" }, () => {
    assert.throws(() => testDbUrl(), /拒绝执行/);
  });
});

test("TEST_DB=pg|mysql 且未设 DATABASE_URL 时照常放行（新写法）", () => {
  withEnv({ TEST_DB: "pg", DB_SMOKE: "1", DATABASE_URL: undefined, TEST_PG_URL: undefined }, () =>
    assert.equal(testDbUrl(), "postgres://postgres:postgres@127.0.0.1:5433/studio"));
  withEnv({ TEST_DB: "mysql", DB_SMOKE: "1", DATABASE_URL: undefined, TEST_MYSQL_URL: undefined }, () =>
    assert.equal(testDbUrl(), "mysql://root:studio@127.0.0.1:3307/studio"));
});

test("sqlite：DATABASE_URL 未设置或是 file: 时照常放行", () => {
  withEnv({ TEST_DB: undefined, DATABASE_URL: undefined }, () => assert.equal(testDbUrl(), undefined));
  withEnv({ TEST_DB: undefined, DATABASE_URL: "file:/tmp/x.sqlite" }, () => assert.equal(testDbUrl(), undefined));
});
