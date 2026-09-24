import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

// 方言由 TEST_DB 选（tests/helpers/db.ts）：默认 sqlite 临时目录；TEST_DB=pg|mysql
// 连本项目自己的容器，并且必须显式 DB_SMOKE=1——共享库会被 dropSchema，缺了就拒绝
// 执行（失败模式是"拒绝"，不是"悄悄清空一个不确定是谁的库"）。sqlite 下夹具会删掉
// 开发者 shell 里可能导出的 DATABASE_URL，不会误连外部库。
// pg/mysql 的 studio 库是持久的，本文件会插入固定 id（ws_a/ws_ok/u1...），夹具在
// 非 sqlite 方言下先 dropSchema 再建表，第二次跑不会撞主键。
await setupTestDb("ds");
after(async () => { await teardownTestDb(); });

const { initDb, repo, tx, isUniqueViolation } = await import("../server/db/data-source.ts");

// 注意：Users/Workspaces 必须在 initDb() 之后才 import ——entities.ts 用模块级
// `let` 导出这些 EntitySchema，buildEntities()（initDb 内部调用）会重新赋值它们。
// dynamic import 的解构在赋值发生的那一刻取值：initDb() 之前解构会永远拿到
// undefined（不是活绑定），与是否已建表无关。
const { Users, Workspaces } = await import("../server/db/entities.ts");

test("initDb 幂等，重复调用返回同一实例", async () => {
  const a = await initDb();
  const b = await initDb();
  assert.equal(a, b);
});

test("Repository 立即写入，不需要 flush", async () => {
  await repo(Workspaces).insert({
    id: "ws_a", name: "A", createdAt: Date.now(), settings: "{}", secret: null,
  });
  assert.ok(await repo(Workspaces).findOneBy({ id: "ws_a" }));
});

test("tx 成功时提交", async () => {
  await tx(async (m) => {
    await m.getRepository(Workspaces).insert({
      id: "ws_ok", name: "OK", createdAt: Date.now(), settings: "{}", secret: null,
    });
  });
  assert.ok(await repo(Workspaces).findOneBy({ id: "ws_ok" }));
});

test("tx 抛错时整体回滚", async () => {
  await assert.rejects(
    tx(async (m) => {
      await m.getRepository(Workspaces).insert({
        id: "ws_bad", name: "BAD", createdAt: Date.now(), settings: "{}", secret: null,
      });
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await repo(Workspaces).findOneBy({ id: "ws_bad" }), null);
});

test("isUniqueViolation 能识别唯一键冲突", async () => {
  const row = { id: "u1", email: "a@b.c", name: "n", password: "p", createdAt: Date.now() };
  await repo(Users).insert(row);
  try {
    await repo(Users).insert({ ...row, id: "u2" });
    assert.fail("应当因 email 唯一约束而失败");
  } catch (e) {
    assert.equal(isUniqueViolation(e), true);
  }
});

test("普通错误不被误判成唯一键冲突", () => {
  assert.equal(isUniqueViolation(new Error("random")), false);
});
