/**
 * 超阈值载荷转存（server/blobs/payload.ts，Task 3B ④ 评审修复）：
 * - 引用恒能被认出（摘要限长：20 个 250 字的顶层字符串、很多短键都不会把引用撑过上限）；
 * - 对象存储写失败、写入超时：这一条照旧整条存库，不报错；
 * - 会话提交被转存时，「结果不明」（落库后连接断开）按库里的引用核对，认作成功；重开从库回放内容一致；
 * - 「本进程刚写过」只在锁内重存（trustRecent）时用：别的节点已经删掉的内容（releaseBlob 立即删），普通写入会真正写回。
 * TEST_DB 选 sqlite / pg。
 */
process.env.BLOB_OFFLOAD_TIMEOUT_MS = "1500";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows } from "./helpers/db.ts";

await setupTestDb("payload-blobs");
after(async () => {
  await teardownTestDb();
});
const { offloadPayload, isPayloadRef, payloadSha, PAYLOAD_LIMIT } = await import("../server/blobs/payload.ts");
const { getBlobText, blobDriver, _setBlobDriverForTests, putBlob, hasBlob } = await import("../server/blobs/store.ts");
const { DurableDbStorage } = await import("../server/engine/durable/storage.ts");
const RC = await import("../server/engine/durable/replay-cache.ts");
const { id } = await import("../server/store");
const { BACKGROUND_CONTEXT: cc } = await import("@earendil-works/chord/context");

const { ctx } = await seedWorkspace({ workspaceId: "ws_payload", userId: "u_payload", name: "载荷" });
const ws = ctx.workspaceId;
const filler = "长内容".repeat(30_000);

test("引用恒能被认出：摘要限长", async () => {
  const shapes: Record<string, unknown>[] = [
    Object.fromEntries([...Array.from({ length: 20 }, (_, i) => [`k${i}`, "字".repeat(250)]), ["body", filler]]),
    Object.fromEntries([...Array.from({ length: 20 }, (_, i) => [`key_${i}`, "x".repeat(128)]), ["body", filler]]),
    Object.fromEntries([...Array.from({ length: 200 }, (_, i) => [`k${i}`, i]), ["body", filler]]),
    Object.fromEntries([...Array.from({ length: 30 }, (_, i) => ["k".repeat(60) + i, "y".repeat(120)]), ["body", filler]]),
    { id: 42, role: "toolResult", type: "message", body: filler },
  ];
  for (const v of shapes) {
    const text = JSON.stringify(v);
    assert.ok(Buffer.byteLength(text) > PAYLOAD_LIMIT);
    const ref = await offloadPayload(ws, text);
    assert.ok(isPayloadRef(ref), `认得出（长 ${ref.length}）`);
    assert.ok(ref.length < 2048);
    assert.equal(await getBlobText(ws, payloadSha(ref)!), text);
  }
  const ref = JSON.parse(await offloadPayload(ws, JSON.stringify({ id: 42, role: "toolResult", type: "message", body: filler })));
  assert.deepEqual([ref.id, ref.role, ref.type], [42, "toolResult", "message"], "按字段查库要用的短键还在");
});

test("对象存储写失败或超时：照旧整条存库", async () => {
  const real = await blobDriver();
  const text = JSON.stringify({ id: 1, body: filler + "写失败" });
  _setBlobDriverForTests({ ...real, name: real.name, stat: async () => null, put: async () => Promise.reject(new Error("存储不可用")) });
  try {
    assert.equal(await offloadPayload(ws, text), text);
  } finally {
    _setBlobDriverForTests(real);
  }
  const slow = JSON.stringify({ id: 2, body: filler + "写超时" });
  _setBlobDriverForTests({ ...real, name: real.name, stat: async () => null, put: () => new Promise<void>(() => undefined) });
  try {
    const t0 = Date.now();
    assert.equal(await offloadPayload(ws, slow), slow);
    assert.ok(Date.now() - t0 < 10_000);
  } finally {
    _setBlobDriverForTests(real);
  }
});

test("会话提交被转存：结果不明时按库里的引用核对、认作成功；重开回放一致", async () => {
  const address = { workspaceId: ws, sessionId: id("pls") };
  const a = await DurableDbStorage.create(address);
  const big = { type: "conversation", value: { id: 1, note: filler } } as never;
  let faults = 1;
  DurableDbStorage._setInsertFaultForTests(async (insert) => {
    if (faults-- <= 0) return insert();
    await insert();
    throw new Error("连接在提交确认前断开");
  });
  try {
    assert.equal(await a.commit([big], cc), 1);
  } finally {
    DurableDbStorage._setInsertFaultForTests(null);
  }
  const rows = await findRows<any>("session_commits", { sessionId: address.sessionId });
  assert.equal(rows.length, 1);
  assert.ok(isPayloadRef(rows[0].writes), "大提交在库里是引用");
  assert.equal(((await a.conversation(1 as never, cc)) as any)?.note, filler);
  // 再提交一条小的，回放缓存按引用核对日志没有被重置
  assert.equal(await a.commit([{ type: "conversation", value: { id: 2 } } as never], cc), 2);
  await a.close(cc);
  RC.forgetSessionState(address);
  const b = await DurableDbStorage.open(address);
  assert.equal(((await b.conversation(1 as never, cc)) as any)?.note, filler, "冷回放取回原文");
  assert.ok(await b.conversation(2 as never, cc));
  await b.close(cc);
});

test("别的节点删掉（releaseBlob 立即删）后同内容再存：普通写入真正写回，不靠本进程「刚写过」", async () => {
  const content = "导入转存的上传文件-" + Date.now();
  const ref = await putBlob(ws, content);
  // 模拟另一个节点上的 releaseBlob：直接删存储，本进程的「刚写过」记忆还在
  await (await blobDriver()).delete(`${ws}/${ref.sha}`);
  assert.equal(await hasBlob(ws, ref.sha), false);
  await putBlob(ws, content);
  assert.equal(await hasBlob(ws, ref.sha), true, "普通写入照常查存储、写回");
  // 本节点的 releaseBlob 删除后同样写得回
  const { releaseBlob } = await import("../server/engine/retention.ts");
  assert.equal(await releaseBlob(ws, ref.sha), true);
  await putBlob(ws, content);
  assert.equal(await hasBlob(ws, ref.sha), true);
});
