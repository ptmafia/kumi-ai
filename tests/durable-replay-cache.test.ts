/**
 * 性能修复（报告 2026-10-13 §3.1 / §3.2）：durable 会话的进程内回放缓存（server/engine/durable/replay-cache.ts）、
 * 读路径复用（read.ts withDurableReader / shareDurableReader）、最近用户消息只读尾部（recentUserTexts）、
 * 带 fencing 的提交合成一条语句（storage.ts insertFenced）。TEST_DB 选 sqlite / pg。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows } from "./helpers/db.ts";

await setupTestDb("durable-replay-cache");
after(async () => {
  await teardownTestDb();
});

const { id } = await import("../server/store");
const { repo } = await import("../server/db/data-source.ts");
const { SessionCommits } = await import("../server/db/entities.ts");
const { DurableDbStorage, SessionFencedError } = await import("../server/engine/durable/storage");
const RC = await import("../server/engine/durable/replay-cache");
const R = await import("../server/engine/durable/read");
const own = await import("../server/engine/durable/ownership");
const { deleteSessionStorage } = await import("../server/engine/sessions");
const { Harness, createRegistry } = await import("@earendil-works/pi-durable");
const piAi = await import("@earendil-works/pi-ai");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");

const workspaceId = "ws_replay_cache";
await seedWorkspace({ workspaceId, userId: "u_replay_cache", name: "Replay Cache" });

const conv = (n: number) => ({ type: "conversation", value: { id: n } }) as never;
const has = async (s: import("../server/engine/durable/read").DurableReader | null, n: number) => !!(await s?.conversation(n as never, cc));

test("重开只回放 lastSeq 之后的提交：早先的行坏了也不影响，新追加的行追得上", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  const a = await DurableDbStorage.create(address);
  for (const n of [1, 2, 3]) await a.commit([conv(n)], cc);
  await a.close(cc);
  // 早先的行改坏：整段重放会解析失败；只追平新提交时不会再读它
  await repo(SessionCommits).update({ sessionId: address.sessionId, seq: 1 }, { writes: "{坏" });
  // 别的实例追加了一条
  await insertRow("session_commits", { sessionId: address.sessionId, seq: 4, workspaceId, writes: JSON.stringify([conv(4)]), timestamp: Date.now() });
  const b = await DurableDbStorage.open(address);
  assert.equal(b.lastSeq, 4);
  for (const n of [1, 2, 3, 4]) assert.ok(await b.conversation(n as never, cc), `conversation ${n}`);
  await b.close(cc);
  // 读路径同样只追平
  assert.ok(await R.withDurableReader(address, (s) => has(s, 4)));
});

test("日志被换掉（lastSeq 那一行内容变了）时整段重放，不沿用旧缓存", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  const a = await DurableDbStorage.create(address);
  await a.commit([conv(1)], cc);
  await a.commit([conv(2)], cc);
  await a.close(cc);
  await repo(SessionCommits).delete({ sessionId: address.sessionId });
  await insertRow("session_commits", { sessionId: address.sessionId, seq: 1, workspaceId, writes: JSON.stringify([conv(7)]), timestamp: Date.now() });
  await insertRow("session_commits", { sessionId: address.sessionId, seq: 2, workspaceId, writes: JSON.stringify([conv(8)]), timestamp: Date.now() });
  await R.withDurableReader(address, async (s) => {
    assert.equal(await has(s, 1), false);
    assert.equal(await has(s, 7), true);
    assert.equal(await has(s, 8), true);
  });
});

test("删除会话后同号重建：读到的是新的空存储", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  await insertRow("sessions", { id: address.sessionId, workspaceId, agentId: "ag_x", name: "x", createdAt: Date.now(), updatedAt: Date.now() }).catch(() => undefined);
  const a = await DurableDbStorage.create(address);
  await a.commit([conv(1)], cc);
  await a.close(cc);
  assert.ok(await R.withDurableReader(address, (s) => has(s, 1)));
  await deleteSessionStorage({ workspaceId, userId: "u_replay_cache", role: "owner" } as never, address.sessionId);
  const b = await DurableDbStorage.create(address);
  assert.equal(b.lastSeq, 0);
  assert.equal(await b.conversation(1 as never, cc), undefined);
  await b.close(cc);
  assert.equal(await R.withDurableReader(address, (s) => has(s, 1)), false);
});

test("宿主（写者）开着时读路径直接读它的内存态，不查库；同一会话第二个写者用私有回放，读路径也退回私有回放", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  const a = await DurableDbStorage.create(address);
  await a.commit([conv(1)], cc);
  // 库里多出一行（不是写者写的）：读路径读写者的内存态，看不到它——证明没有查库回放
  await insertRow("session_commits", { sessionId: address.sessionId, seq: 2, workspaceId, writes: JSON.stringify([conv(2)]), timestamp: Date.now() });
  assert.equal(await R.withDurableReader(address, (s) => has(s, 2)), false);
  // 第二个写者：私有回放（看得到库里的全部），读路径这时也按库读
  const b = await DurableDbStorage.open(address);
  assert.ok(await b.conversation(2 as never, cc));
  assert.equal(await R.withDurableReader(address, (s) => has(s, 2)), true);
  await b.close(cc);
  await a.close(cc);
  await repo(SessionCommits).delete({ sessionId: address.sessionId, seq: 2 });
});

test("shareDurableReader：同一会话的嵌套读取共用一次打开", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  const a = await DurableDbStorage.create(address);
  await a.commit([conv(1)], cc);
  await a.close(cc);
  RC._resetSessionStatesForTests();
  const seen: unknown[] = [];
  await R.shareDurableReader(address, async () => {
    await R.withDurableReader(address, async (s) => void seen.push(s));
    await R.withDurableReader(address, async (s) => void seen.push(s));
  });
  assert.equal(seen.length, 2);
  assert.ok(seen[0] && seen[0] === seen[1]);
  assert.equal(RC._sessionStateStats().sessions, 1);
});

/** 一条约 5 KB 的提交（回放缓存按 writes 字节数计，1 个预算单位 ≈ 4 KB） */
const bigConv = (n: number) => ({ type: "conversation", value: { id: n, metadata: { pad: "x".repeat(5000) } } }) as never;

test("回放缓存按提交内容字节数淘汰：提交条数少、内容大也淘汰（审查第 12 条）", async () => {
  RC._resetSessionStatesForTests();
  const prev = process.env.SESSION_REPLAY_CACHE_COMMITS;
  process.env.SESSION_REPLAY_CACHE_COMMITS = "1"; // ≈ 4 KB
  try {
    const addr = { workspaceId, sessionId: id("rc") };
    const s = await DurableDbStorage.create(addr);
    await s.commit([bigConv(1)], cc);
    await s.close(cc);
    assert.equal(RC.peekSessionState(addr), undefined, "1 条提交、约 5 KB：超过约 4 KB 的预算");
    assert.ok(RC._sessionStateStats().bytes >= 0);
  } finally {
    if (prev === undefined) delete process.env.SESSION_REPLAY_CACHE_COMMITS;
    else process.env.SESSION_REPLAY_CACHE_COMMITS = prev;
  }
});

test("回放缓存按提交内容字节数淘汰最久没用的（宿主开着的不淘汰）", async () => {
  RC._resetSessionStatesForTests();
  const prev = process.env.SESSION_REPLAY_CACHE_COMMITS;
  process.env.SESSION_REPLAY_CACHE_COMMITS = "3"; // ≈ 12 KB
  try {
    const addrs = [0, 1, 2].map(() => ({ workspaceId, sessionId: id("rc") }));
    for (const addr of addrs) {
      const s = await DurableDbStorage.create(addr);
      await s.commit([bigConv(1)], cc);
      await s.commit([bigConv(2)], cc);
      await s.close(cc);
    }
    // 每个约 10 KB，上限约 12 KB：只留最近的一个
    assert.equal(RC._sessionStateStats().sessions, 1);
    assert.ok(RC.peekSessionState(addrs[2]));
    // 写者开着的不计入、不淘汰
    const w = await DurableDbStorage.open(addrs[0]);
    await R.withDurableReader(addrs[1], async () => undefined);
    assert.ok(RC.peekSessionState(addrs[0])?.writer);
    await w.close(cc);
  } finally {
    if (prev === undefined) delete process.env.SESSION_REPLAY_CACHE_COMMITS;
    else process.env.SESSION_REPLAY_CACHE_COMMITS = prev;
  }
});

test("带 fencing 的提交：一条语句完成所有者校验与写入；被接管后拒绝、内存不变、毒化存储、不再还给缓存", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  const lease = await own.acquireSession(address.sessionId, { instance: "inst-a", leaseMs: 60_000 });
  assert.ok(lease.ok);
  const a = await DurableDbStorage.create(address, { fence: { ownerInstance: lease.lease.ownerInstance, epoch: lease.lease.epoch } });
  await a.commit([conv(1)], cc);
  assert.equal(await countRows("session_commits", { sessionId: address.sessionId }), 1);
  await own.takeoverSession(address.sessionId, { instance: "inst-b", leaseMs: 60_000 });
  await assert.rejects(a.commit([conv(2)], cc), (e: unknown) => e instanceof SessionFencedError);
  assert.equal(a.lastSeq, 1);
  assert.equal(await a.conversation(2 as never, cc), undefined, "被拒的提交不进内存");
  assert.equal(await countRows("session_commits", { sessionId: address.sessionId }), 1);
  await assert.rejects(a.commit([conv(3)], cc), (e: unknown) => e instanceof SessionFencedError);
  await a.close(cc);
  assert.equal(RC.peekSessionState(address), undefined, "被 fencing 拒绝过的内存态不留在缓存里");
});

test("recentUserTexts：倒序只取主分支最近 n 条用户消息，按先后返回", async () => {
  const address = { workspaceId, sessionId: id("rc") };
  const faux = piAi.fauxProvider();
  const models = piAi.createModels();
  models.setProvider(faux.provider);
  const storage = await DurableDbStorage.create(address);
  const harness = await Harness.open(storage, { models, registry: createRegistry() }, cc);
  const root = await harness.root(cc, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  for (let i = 1; i <= 5; i++) {
    faux.setResponses([piAi.fauxAssistantMessage([piAi.fauxText(`答${i}`)])]);
    assert.equal((await (await root.submit({ type: "input", content: `问${i}` }, cc)).wait(cc)).status, "done");
  }
  // 宿主开着（读写者内存）与关掉后（读缓存）结果一致
  assert.deepEqual(await R.recentUserTexts(address, 3), ["问3", "问4", "问5"]);
  await harness.close(cc);
  assert.deepEqual(await R.recentUserTexts(address, 3), ["问3", "问4", "问5"]);
  assert.deepEqual(await R.recentUserTexts(address, 10), ["问1", "问2", "问3", "问4", "问5"]);
  assert.deepEqual(await R.recentUserTexts({ workspaceId, sessionId: id("rc") }, 3), []);
});
