import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 外部传入 DATABASE_URL 时尊重它（三方言冒烟用），否则临时目录跑 sqlite。
if (!process.env.DATABASE_URL) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-ds-"));
}

const { initDb, closeDb, repo, tx, isUniqueViolation } = await import("../server/db/data-source.ts");

// pg/mysql 的 studio 库是持久的，本文件会插入固定 id（ws_a/ws_ok/u1...），
// 外部传入 URL 时必须先清库，否则第二次跑会撞主键；sqlite 分支走的是全新
// 临时目录，本来就是空库，不需要也不传 dropSchema。
await initDb({ dropSchema: !!process.env.DATABASE_URL });
after(async () => { await closeDb(); });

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
