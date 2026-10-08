/**
 * Phase 10：会话正文入库——DbStorage implements Storage（server/engine/db-session/storage.ts），
 * 用 pi-agent-core 的一致性套件逐条验证，再验证重开会话回放一致，以及 SESSION_STORE=db 时
 * openSessionStore / deleteSessionStorage 的行为。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows, findRow } from "./helpers/db.ts";

await setupTestDb("db-storage");
after(async () => {
  await teardownTestDb();
});
const { id, now } = await import("../server/store");
const { DbStorage } = await import("../server/engine/db-session/storage");
const { DbSessionRepo } = await import("../server/engine/db-session/repo");
const { createStorageConformance } = await import("@earendil-works/pi-agent-core/harness/session/testing");
const { BACKGROUND_CONTEXT, insertEntry, insertUsage, setValue, appendList, value, list } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";

const workspaceId = "ws_db_storage";
await seedWorkspace({ workspaceId, userId: "u_dbs", name: "Db Storage" });
const ctx: Context = { workspaceId, userId: "u_dbs", role: "owner" };
const cc = BACKGROUND_CONTEXT;

// ---- 一致性套件：每个用例一个全新的 sessionId ----
for (const c of createStorageConformance(async () => {
  const storage = await DbStorage.create({ workspaceId, sessionId: id("sess"), createdAt: now() }, cc);
  return {
    storage,
    async [Symbol.asyncDispose]() {
      await storage.close(cc);
    },
  };
})) {
  test(`Storage 一致性 · ${c.group} · ${c.name}`, () => c.run());
}

test("DbStorage：提交写穿 session_commits；关闭后重开回放出同样的条目 / 值 / 列表 / 统计，seq 接着分配", async () => {
  const sessionId = id("sess");
  const s1 = await DbStorage.create({ workspaceId, sessionId, createdAt: now() }, cc);
  const r1 = await s1.commit(
    [
      insertEntry({ id: "e1", parentId: null, type: "message", message: { role: "user", content: "你好", timestamp: 1 } as any }),
      insertEntry({ id: "e2", parentId: "e1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "在" }], timestamp: 2 } as any }),
      setValue(value<string>("test", "k"), "v1"),
      appendList(list<number>("test", "l"), 1),
    ],
    cc,
  );
  assert.deepEqual(r1.seqs, [1, 2, 3, 4]);
  const r2 = await s1.commit([appendList(list<number>("test", "l"), 2), insertUsage({ id: "u1", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } as any, adjustment: false })], cc);
  assert.deepEqual(r2.seqs, [5, 6]);
  assert.equal(await countRows("session_commits", { sessionId }), 2, "两次 commit 两行");
  const statsBefore = await s1.getStats(cc);
  await s1.close(cc);

  const s2 = await DbStorage.open({ workspaceId, sessionId }, cc);
  const entries = await s2.scanEntries({ order: "asc" }, cc);
  assert.deepEqual(entries.map((e) => [e.id, e.seq, e.parentId]), [["e1", 1, null], ["e2", 2, "e1"]]);
  assert.equal(entries[0].timestamp, r1.timestamp, "回放后的条目时间戳与提交时一致");
  const v = await s2.getValue(value<string>("test", "k"), cc);
  assert.deepEqual([v?.value, v?.seq], ["v1", 3]);
  const l = await s2.readList(list<number>("test", "l"), undefined, cc);
  assert.deepEqual(l.map((x) => [x.seq, x.value]), [[4, 1], [5, 2]]);
  assert.deepEqual(await s2.getStats(cc), statsBefore);
  const branch = await s2.scanBranch({ start: "e2" }, cc);
  assert.deepEqual(branch.map((e) => e.id).sort(), ["e1", "e2"], "从 e2 上溯到根应包含两条");
  const r3 = await s2.commit([setValue(value<string>("test", "k"), "v2")], cc);
  assert.deepEqual(r3.seqs, [7], "重开后 seq 从 7 继续");
  await s2.close(cc);
});

test("DbSessionRepo：create / open 给出可用的 Session（主分支追加消息、重开可读），delete 清空两张表", async () => {
  const repo = new DbSessionRepo();
  const sessionId = id("sess");
  const session = await repo.create({ workspaceId, id: sessionId }, cc);
  const main = await session.createBranch("main", null, cc);
  const eid = await main.appendMessage({ role: "user", content: "第一句", timestamp: now() } as any, cc);
  assert.ok(eid);
  await session.close(cc);
  assert.equal(await countRows("session_meta", { sessionId }), 1);
  const reopened = await repo.open({ id: sessionId, workspaceId }, cc);
  const again = (await reopened.branch("main", cc))!;
  const found = await again.findEntries({ type: "message", order: "oldestFirst" }, cc);
  assert.equal(found.length, 1);
  assert.equal((found[0] as any).message.content, "第一句");
  await reopened.close(cc);
  await repo.delete({ id: sessionId, workspaceId }, cc);
  assert.equal(await countRows("session_meta", { sessionId }), 0);
  assert.equal(await countRows("session_commits", { sessionId }), 0);
});

test("SESSION_STORE=db：openSessionStore 走数据库仓库，sessions.storagePath 记为 db://；deleteSessionStorage 清掉正文", async () => {
  process.env.SESSION_STORE = "db";
  try {
    const { openSessionStore, deleteSessionStorage } = await import("../server/engine/sessions");
    const sessionId = id("sess");
    const session = await openSessionStore(ctx, sessionId);
    const main = await session.createBranch("main", null, cc);
    await main.appendMessage({ role: "user", content: "入库的消息", timestamp: now() } as any, cc);
    const row = await findRow("sessions", { id: sessionId });
    assert.equal(row.storagePath, `db://${sessionId}`);
    assert.ok((await countRows("session_commits", { sessionId })) >= 1);
    // 同一进程再打开拿到缓存的同一个 Session；关掉后重开走回放
    assert.equal(await openSessionStore(ctx, sessionId), session);
    await session.close(cc);
    const reopened = await openSessionStore(ctx, sessionId);
    const entries = await (await reopened.branch("main", cc))!.findEntries({ type: "message" }, cc);
    assert.equal(entries.length, 1);
    await deleteSessionStorage(ctx, sessionId);
    assert.equal(await countRows("session_commits", { sessionId }), 0);
    assert.equal(await countRows("session_meta", { sessionId }), 0);
  } finally {
    delete process.env.SESSION_STORE;
  }
});

test("终审 C3：SESSION_STORE=db 下，别的实例写过提交后再打开同一会话，缓存的内存态被刷新，后续提交不撞 seq", async () => {
  process.env.SESSION_STORE = "db";
  try {
    const { openSessionStore, closeSessionStore } = await import("../server/engine/sessions");
    const sessionId = id("sess");
    const session = await openSessionStore(ctx, sessionId);
    const main = await session.createBranch("main", null, cc);
    await main.appendMessage({ role: "user", content: "本实例写的", timestamp: now() } as any, cc);
    // 模拟另一个实例：直接用另一份 DbStorage 追加一条提交
    const foreign = await DbStorage.open({ workspaceId, sessionId }, cc);
    const tip = (await foreign.scanEntries({ order: "desc", limit: 1 }, cc))[0];
    await foreign.commit([insertEntry({ id: "foreign_entry", parentId: tip.id, type: "message", message: { role: "user", content: "别的实例写的", timestamp: now() } as any })], cc);
    await foreign.close(cc);
    const again = await openSessionStore(ctx, sessionId);
    const entries = await again.findEntries({ order: "asc" }, cc);
    assert.equal(entries.length, 2, "应看到别的实例写的条目");
    // 之后本实例继续写不能撞主键
    const branch = (await again.branch("main", cc))!;
    await branch.appendMessage({ role: "assistant", content: [{ type: "text", text: "继续" }], timestamp: now() } as any, cc);
    assert.equal((await again.findEntries({}, cc)).length, 3);
    // closeSessionStore：关掉缓存，下一次打开是新对象
    await closeSessionStore(ctx, sessionId);
    const fresh = await openSessionStore(ctx, sessionId);
    assert.notEqual(fresh, again);
    await deleteSessionStorageQuiet(sessionId);
  } finally {
    delete process.env.SESSION_STORE;
  }
});

async function deleteSessionStorageQuiet(sessionId: string) {
  const { deleteSessionStorage } = await import("../server/engine/sessions");
  await deleteSessionStorage(ctx, sessionId).catch(() => undefined);
}

test("终审 I5：已有 JSONL 正文的会话在切到 SESSION_STORE=db 后继续用 JSONL，历史不丢、storagePath 不被改写", async () => {
  const { openSessionStore } = await import("../server/engine/sessions");
  const sessionId = id("sess");
  delete process.env.SESSION_STORE;
  const jsonl = await openSessionStore(ctx, sessionId);
  const main = await jsonl.createBranch("main", null, cc);
  await main.appendMessage({ role: "user", content: "JSONL 时代的消息", timestamp: now() } as any, cc);
  await jsonl.close(cc);
  const before = (await findRow("sessions", { id: sessionId })).storagePath;
  assert.ok(before && !before.startsWith("db://"));
  process.env.SESSION_STORE = "db";
  try {
    const again = await openSessionStore(ctx, sessionId);
    const entries = await again.findEntries({}, cc);
    assert.equal(entries.length, 1, "历史应还在");
    assert.equal((await findRow("sessions", { id: sessionId })).storagePath, before, "storagePath 不该被改成 db://");
    assert.equal(await countRows("session_meta", { sessionId }), 0, "不该另建空的 DB 会话");
    await again.close(cc);
  } finally {
    delete process.env.SESSION_STORE;
  }
});
