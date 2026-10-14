/**
 * 运行时审查（fix/runtime-review）：进程内宿主 kumiHost 周边的修复。TEST_DB 选 sqlite / pg。
 *   - 第 2 条：一次性写入（appendDurableNote / withOneShotSession）用完即交出所有权（多实例）；会话被别的实例占着时排队重试不丢。
 *   - 第 4 条：kumi-run.ts 的进程内表（装着的工具、钉住的工具、工具任务号、工作空间）随会话关闭清空。
 *   - 第 5 条：删除会话正文时所有者行不删，租约清零、epoch + 1（旧写者之后的提交被 fencing 拒绝）。
 *   - 第 6 条：恢复路径只关自己新建的会话（abortDurableLeftover 不碰本进程正在用的会话）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRow, insertRow } from "./helpers/db.ts";

await setupTestDb("durable-runtime-review");
after(async () => {
  await (await import("../server/engine/durable/kumi-run.ts")).closeKumiHost();
  await teardownTestDb();
});

const { id } = await import("../server/store");
const KR = await import("../server/engine/durable/kumi-run.ts");
const W = await import("../server/engine/durable/write.ts");
const own = await import("../server/engine/durable/ownership.ts");
const { durableRootEntries } = await import("../server/engine/durable/read.ts");
const { DurableDbStorage, SessionFencedError } = await import("../server/engine/durable/storage.ts");
const { deleteSessionStorage } = await import("../server/engine/sessions.ts");
const { abortDurableLeftover } = await import("../server/engine/recovery.ts");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_rt_review", userId: "u_rt_review" });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`等待超时：${what}`);
    await sleep(20);
  }
}
const note = (text: string) => ({ role: "custom" as const, customType: "test_note", content: text, display: true });
const noteTexts = async (sessionId: string) =>
  (await durableRootEntries({ workspaceId, sessionId }))
    .filter((e) => e.kind === "kumi.note")
    .map((e) => String(((e.data as { message?: { content?: unknown } })?.message?.content as string) ?? ""));

async function withInstanceEnv<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.INSTANCE_ID;
  process.env.INSTANCE_ID = "rt-review-inst";
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.INSTANCE_ID;
    else process.env.INSTANCE_ID = prev;
  }
}

// ---------- 第 2 条 ----------
test("多实例：一次性写入说明后立即交出所有权（会话关掉、租约清零），说明已落进记录（审查第 2 条）", async () => {
  const sessionId = id("rtw");
  await withInstanceEnv(async () => {
    await W.appendDurableNote(workspaceId, sessionId, note("评审结论：通过"));
  });
  assert.equal(KR.kumiHost().get(sessionId), undefined, "写完就关");
  assert.equal((await own.sessionOwner(sessionId))?.leaseUntil, 0, "租约已释放");
  assert.deepEqual(await noteTexts(sessionId), ["评审结论：通过"]);
});

test("多实例：withOneShotSession 用完即关；会话被本进程别人持有（运行中）时不关（审查第 2 条）", async () => {
  const sessionId = id("rtw");
  const address = { workspaceId, sessionId };
  await withInstanceEnv(async () => {
    const created = await W.withOneShotSession(workspaceId, sessionId, async (_s, c) => c);
    assert.equal(created, true);
    assert.equal(KR.kumiHost().get(sessionId), undefined, "一次性用完就关");
    const run = await KR.kumiHost().use(address); // 模拟本进程正在跑的运行
    await W.withOneShotSession(workspaceId, sessionId, async (_s, c) => assert.equal(c, false));
    assert.ok(KR.kumiHost().get(sessionId), "被运行持有：不关");
    run.release();
    await KR.closeDurableSession(sessionId);
  });
});

test("会话被别的实例占着：appendDurableNote 不抛错，排进待写队列，对方释放后按顺序写进去（审查第 2 条）", async () => {
  W._setNoteRetryMsForTests(30);
  const sessionId = id("rtw");
  const other = await own.acquireSession(sessionId, { instance: "other-instance", leaseMs: 60_000 });
  assert.ok(other.ok);
  assert.equal(await W.appendDurableNote(workspaceId, sessionId, note("第一条")), "");
  assert.equal(await W.appendDurableNote(workspaceId, sessionId, note("第二条")), "");
  assert.equal(W._pendingNoteCount(), 2);
  await sleep(100);
  assert.equal(W._pendingNoteCount(), 2, "对方还占着：继续排队");
  await own.releaseSession(other.lease);
  await until(() => W._pendingNoteCount() === 0, "待写队列写完");
  assert.deepEqual(await noteTexts(sessionId), ["第一条", "第二条"]);
  await KR.closeDurableSession(sessionId);
});

// ---------- 第 4 条 ----------
test("kumi-run 进程内表：开关 N 个会话后回到 0；deliver 提前返回也取走工具任务号（审查第 4 条）", async () => {
  const tc = { labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), readOnly: new Map(), skills: [] } as never;
  const base = KR._durableRunTableSizes();
  assert.deepEqual(base, { workspaceOf: 0, sessionTools: 0, pinned: 0, toolTasks: 0 });
  const sids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const sessionId = id("rtt");
    const s = await KR.kumiHost().open({ workspaceId, sessionId });
    KR.installKumiTools(s, [], tc);
    KR.pinSessionTools(s, "bg_" + i, [], tc);
    KR.noteToolTask(sessionId, "call_" + i, ("task_" + i) as never);
    sids.push(sessionId);
  }
  assert.deepEqual(KR._durableRunTableSizes(), { workspaceOf: 5, sessionTools: 5, pinned: 5, toolTasks: 5 });
  for (const sid of sids) await KR.closeDurableSession(sid);
  assert.deepEqual(KR._durableRunTableSizes(), { workspaceOf: 0, sessionTools: 0, pinned: 0, toolTasks: 0 });

  // 会话已不在（没有工作空间登记）/ 没有运行号：事件不发，但 tool_finished 的任务号照样取走
  KR.noteToolTask("gone_session", "c1", "t1" as never);
  await KR._deliverForTests("gone_session", "run_x", [{ type: "tool_finished", data: { callId: "c1" } } as never]);
  KR.noteToolTask("gone_session", "c2", "t2" as never);
  await KR._deliverForTests("gone_session", "", [{ type: "tool_finished", data: { callId: "c2" } } as never]);
  assert.equal(KR._durableRunTableSizes().toolTasks, 0);
});

// ---------- 第 5 条 ----------
test("删除会话正文：所有者行不删，租约清零、epoch + 1；旧写者之后的提交被 fencing 拒绝（审查第 5 条）", async () => {
  const sessionId = id("rtd");
  const address = { workspaceId, sessionId };
  const r = await own.acquireSession(sessionId, { instance: "old-writer", leaseMs: 60_000 });
  assert.ok(r.ok);
  const fence = { ownerInstance: r.lease.ownerInstance, epoch: r.lease.epoch };
  const storage = await DurableDbStorage.create(address, { fence });
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: "ag_x", name: "x", archived: false, activeRun: null, createdAt: Date.now(), updatedAt: Date.now(), storagePath: null, activeBranch: null, lastPreview: null, needsResume: false, kind: "conversation" });
  await deleteSessionStorage(ctx, sessionId);
  const row = await findRow("session_owners", { sessionId });
  assert.ok(row, "所有者行保留");
  assert.equal(Number(row.leaseUntil), 0);
  assert.equal(Number(row.epoch), r.lease.epoch + 1, "epoch 前进一代，旧 fence 失效");
  assert.ok(!(await findRow("session_meta", { sessionId })), "session_meta 已删");
  // 同号重建后旧写者（还开着）的提交被拒，不会写进新会话
  await DurableDbStorage.create(address, {});
  await assert.rejects(storage.commit([{ type: "conversation", value: { id: 7 } } as never], cc), (e: unknown) => e instanceof SessionFencedError);
});

// ---------- 第 6 条 ----------
test("恢复路径：abortDurableLeftover 不中止 / 不关闭本进程正在用的会话，只关自己新建的（审查第 6 条）", async () => {
  const sessionId = id("rtr");
  const address = { workspaceId, sessionId };
  const run = await KR.kumiHost().use(address);
  await abortDurableLeftover(workspaceId, sessionId);
  assert.equal(run.session.closed, null, "别人正在用：不关");
  run.release();
  await KR.closeDurableSession(sessionId);

  // 没开着：自己打开、中止剩下的、关掉
  await abortDurableLeftover(workspaceId, sessionId);
  assert.equal(KR.kumiHost().get(sessionId), undefined);
  assert.equal((await own.sessionOwner(sessionId))?.leaseUntil, 0);
});
