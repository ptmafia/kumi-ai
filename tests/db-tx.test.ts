// tests/db-tx.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 与 tests/db-data-source.test.ts 同一道闸：外部 DATABASE_URL 会被 dropSchema，
// 必须显式 DB_SMOKE=1 才跑，否则拒绝执行。
if (process.env.DATABASE_URL && process.env.DB_SMOKE !== "1")
  throw new Error("检测到 DATABASE_URL 但未显式传 DB_SMOKE=1：本文件会对该库执行 dropSchema，拒绝执行。");
// DATA_DIR 一律 mkdtemp：pg/mysql 下应用仍可能往 DATA_DIR 写 JSONL，不能落进真实 ./data
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-tx-"));

const { initDb, closeDb, repo, tx } = await import("../server/db/data-source.ts");
await initDb({ dropSchema: !!process.env.DATABASE_URL });
after(async () => { await closeDb(); });
// initDb() 之后才解构实体（Global Constraints 的 ESM 那条）
const { Workspaces } = await import("../server/db/entities.ts");

const ws = (id: string) => ({ id, name: id, createdAt: Date.now(), settings: "{}", secret: null });
const exists = async (id: string) => !!(await repo(Workspaces).findOneBy({ id }));
/** 可由测试手动放行的闸门。只用于在测试里制造交错；生产代码的事务体禁止这样 await
 * 非数据库操作（Global Constraints「事务体内只允许数据库调用」）。 */
function gate() { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }

test("并发两次 tx() 都成功，两行都读得回（F2）", async () => {
  const results = await Promise.allSettled([
    tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_c1")); }),
    tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_c2")); }),
  ]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled"],
    JSON.stringify(results.map((r) => r.status === "rejected" ? String(r.reason) : "ok")));
  assert.equal(await exists("ws_c1"), true);
  assert.equal(await exists("ws_c2"), true);
});

test("事务体里用全局 repo() 写入，抛错时同样回滚（F1）", async () => {
  await assert.rejects(tx(async () => {
    await repo(Workspaces).insert(ws("ws_f1"));   // 故意不用 m：Task 6 的 transaction() 就是这样用的
    throw new Error("boom");
  }), /boom/);
  assert.equal(await exists("ws_f1"), false, "块内的 repo() 必须落进事务");
});

test("事务回滚期间，另一请求的非事务写入必须留存", async () => {
  const g = gate(), order: string[] = [];
  const inTx = tx(async () => {
    await repo(Workspaces).insert(ws("ws_rb"));
    await g.p;                                    // 事务开着，停在这里
    throw new Error("rollback-me");
  }).catch((e) => { order.push("tx-rolled-back"); throw e; });
  await new Promise((r) => setImmediate(r));      // 让事务先 BEGIN 并写入
  // 另一个"请求"：不在任何 tx() 里。sqlite 下它必须排队到事务结束之后，
  // 而不是被并进这个即将回滚的事务。不能在放行闸门前 await 它——sqlite 下会互等。
  const outside = repo(Workspaces).insert(ws("ws_outside")).then(() => { order.push("outside-done"); });
  await new Promise((r) => setImmediate(r));
  g.open();
  await assert.rejects(inTx, /rollback-me/);
  await outside;
  assert.equal(await exists("ws_rb"), false);
  assert.equal(await exists("ws_outside"), true, "别人的非事务写入不能随这个事务一起回滚");
  if (!process.env.DATABASE_URL)
    assert.deepEqual(order, ["tx-rolled-back", "outside-done"], "sqlite 下事务外语句必须排在持锁事务之后");
});

test("嵌套 tx() 加入外层事务：内层写入随外层一起回滚", async () => {
  await assert.rejects(tx(async () => {
    await repo(Workspaces).insert(ws("ws_outer"));
    await tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_inner")); });
    throw new Error("outer-fails");
  }), /outer-fails/);
  assert.equal(await exists("ws_outer"), false);
  assert.equal(await exists("ws_inner"), false);
});

test("失败的事务不会卡死锁：之后的 tx() 与普通语句照常执行", async () => {
  await assert.rejects(tx(async () => { throw new Error("x"); }), /x/);
  await tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_after")); });
  assert.equal(await exists("ws_after"), true);
});

test("事务结束后，从事务体里漏出去的异步回调不再被视为事务内", async () => {
  let late!: Promise<unknown>;
  await tx(async () => {
    // 故意违反约束：在事务体里起一个事务结束后才执行的写入
    late = new Promise((r) => setTimeout(r, 20)).then(() => repo(Workspaces).insert(ws("ws_late")));
  });
  await late;   // 不应抛 "Transaction is not started" / QueryRunnerAlreadyReleased
  assert.equal(await exists("ws_late"), true);
});

// —— Ruling Y 第 1 条：TypeORM 隐式事务（save/remove 等）不能绕过 sqlite 锁 ——
test("sqlite：tx() 之外的 save() 隐式事务被拒绝，并发 tx() 的写入完好", { skip: !!process.env.DATABASE_URL }, async () => {
  const [saved, inTx] = await Promise.allSettled([
    repo(Workspaces).save(ws("ws_implicit")),
    tx(async () => { await repo(Workspaces).insert(ws("ws_tx_ok")); }),
  ]);
  assert.equal(saved.status, "rejected");
  assert.match(String((saved as PromiseRejectedResult).reason), /tx\(\).*transaction: false/);
  assert.equal(inTx.status, "fulfilled");
  assert.equal(await exists("ws_tx_ok"), true, "并发 tx() 的写入不能被别人的隐式事务回滚");
  assert.equal(await exists("ws_implicit"), false);
});

test("tx() 之外 save(row, { transaction: false }) 照常可用；tx() 里的 save() 也可用", async () => {
  await repo(Workspaces).save(ws("ws_notx"), { transaction: false });
  assert.equal(await exists("ws_notx"), true);
  await tx(async () => { await repo(Workspaces).save(ws("ws_save_in_tx")); });
  assert.equal(await exists("ws_save_in_tx"), true);
});

// —— Ruling Y 第 2 条：等锁看门狗 ——
test("sqlite：等锁超过阈值时 console.error 一次，带等待方与持有方调用栈，不抛错", { skip: !!process.env.DATABASE_URL }, async (t) => {
  const prev = process.env.DB_LOCK_WARN_MS;
  process.env.DB_LOCK_WARN_MS = "30";
  t.after(() => { if (prev === undefined) delete process.env.DB_LOCK_WARN_MS; else process.env.DB_LOCK_WARN_MS = prev; });
  const errors: string[] = [];
  t.mock.method(console, "error", (...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
  const g = gate();
  const holding = tx(async () => { await repo(Workspaces).insert(ws("ws_hold")); await g.p; });
  await new Promise((r) => setImmediate(r));
  const waiting = repo(Workspaces).insert(ws("ws_wait"));
  await new Promise((r) => setTimeout(r, 120));
  g.open();
  await holding; await waiting;
  assert.equal(errors.length, 1, errors.join("\n---\n"));
  assert.match(errors[0], /等待 sqlite 进程内锁已超过 30ms/);
  assert.match(errors[0], /等待方：INSERT/);
  assert.match(errors[0], /持有方（已持有 \d+ms）：tx\(\)/);
  assert.match(errors[0], /tx\(\) 入口调用栈[\s\S]*db-tx\.test\.ts/, "持有方调用栈应指向发起 tx() 的位置");
  assert.equal(await exists("ws_wait"), true);
});
