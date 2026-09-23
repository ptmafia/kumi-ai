import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 外部传入 DATABASE_URL 时尊重它（三方言冒烟用），否则临时目录跑 sqlite。
//
// 仅凭 DATABASE_URL 存在就 dropSchema 是个坑：开发者本地 shell 里如果导出过
// DATABASE_URL（哪怕指向的是别的项目的库），裸跑一次 `npm test` 就会在不知情
// 的情况下清空那个库的整个 schema。要求显式再传 DB_SMOKE=1 才当作冒烟跑；否则
// 直接拒绝执行——失败模式是"拒绝"，不是"悄悄清空一个不确定是谁的库"。
if (process.env.DATABASE_URL && process.env.DB_SMOKE !== "1") {
  throw new Error(
    "检测到 DATABASE_URL 但未显式传 DB_SMOKE=1：本文件会对该 URL 指向的库执行 " +
      "dropSchema。为避免误清库，要求显式确认。跑三方言冒烟请这样调用：\n" +
      '  DB_SMOKE=1 DATABASE_URL="..." npx tsx --test tests/db-data-source.test.ts\n' +
      "本地只想跑 sqlite，请不要设置 DATABASE_URL。",
  );
}
if (!process.env.DATABASE_URL) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-ds-"));
}

const { initDb, closeDb, repo, tx, isUniqueViolation } = await import("../server/db/data-source.ts");

// pg/mysql 的 studio 库是持久的，本文件会插入固定 id（ws_a/ws_ok/u1...），
// 外部传入 URL 时必须先清库，否则第二次跑会撞主键；sqlite 分支走的是全新
// 临时目录，本来就是空库，不需要也不传 dropSchema。DB_SMOKE=1 已在上面校验过。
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
