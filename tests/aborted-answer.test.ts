// 运行被接管后同一段回答显示两遍（稳定性审查 I3，runs-multi「同一 INSTANCE_ID 两进程告警（心跳 3 秒）」：回答消息 2 条——827 字 / aborted、4354 字 / stop）：
// 同一运行里后面已有重新生成的回答时，中断的半截收起；会话详情（session-read）与运行中（model.ts buildTurns）一致。
// 用户真正手动停止的回答（同一运行后面没有重新生成）照常显示。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("aborted-answer");
after(teardownTestDb);
const { buildTurns } = await import("../src/features/conversation/model.ts");
const { createLabeler } = await import("../src/features/conversation/labels.ts");
const SR = await import("../server/engine/session-read.ts");

const label = createLabeler([] as any, new Map());
const T0 = 1_700_000_000_000;
type M = any;
const user = (id: string, text: string, runId: string, ts: number): M => ({ id, role: "user", content: text, data: { role: "user", content: [{ type: "text", text }], timestamp: ts }, runId, createdAt: ts });
const asst = (id: string, text: string, runId: string, ts: number, stopReason = "stop", calls: string[] = []): M => ({
  id,
  role: "assistant",
  content: text,
  data: { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "toolCall", id: c, name: "web_search", arguments: {} }))], stopReason, timestamp: ts },
  runId,
  createdAt: ts,
});
const texts = (messages: M[], o: { running?: boolean } = {}) =>
  buildTurns({ messages, running: !!o.running, partial: "", tools: {}, approvals: [], notices: [], error: null, label } as any)
    .flatMap((t) => t.items)
    .filter((i: any) => i.type === "text")
    .map((i: any) => i.markdown);

const HALF = "灯塔立在海边，" + "半截".repeat(20);
const FULL = "灯塔立在海边，" + "完整的文章".repeat(40);

test("运行中 / 会话页：同一运行里中断的半截后面已有重新生成的回答 → 半截不显示", () => {
  const msgs = [user("u1", "写一篇文章", "r1", T0), asst("a1", HALF, "r1", T0 + 1000, "aborted"), asst("a2", FULL, "r1", T0 + 9000)];
  assert.deepEqual(texts(msgs), [FULL]);
  // 还在跑（重新生成的回答已经落了一条）也一样
  assert.deepEqual(texts(msgs, { running: true }), [FULL]);
});

test("中断的那条带调用：只去掉文字，步骤照旧", () => {
  const msgs = [user("u1", "查一下", "r1", T0), asst("a1", "我先搜一下", "r1", T0 + 1000, "aborted", ["c1"]), asst("a2", FULL, "r1", T0 + 9000)];
  const items = buildTurns({ messages: msgs, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label } as any).flatMap((t) => t.items);
  assert.deepEqual(items.filter((i: any) => i.type === "text").map((i: any) => i.markdown), [FULL]);
  assert.equal(items.filter((i: any) => i.type === "steps").length, 1, "调用步骤还在");
});

test("用户手动停止的回答（同一运行后面没有重新生成）照常显示；下一次运行的回答不算重新生成", () => {
  const msgs = [user("u1", "写一篇文章", "r1", T0), asst("a1", HALF, "r1", T0 + 1000, "aborted"), user("u2", "继续", "r2", T0 + 5000), asst("a2", FULL, "r2", T0 + 9000)];
  assert.deepEqual(texts(msgs), [HALF, FULL]);
  assert.deepEqual(texts([user("u1", "写", "r1", T0), asst("a1", HALF, "r1", T0 + 1000, "aborted")]), [HALF]);
});

test("会话详情（durableMessages）：同一运行里被重新生成取代的半截不返回；手动停止的照常返回", async () => {
  const entry = (id: number, kind: string, message: any) => ({ id, kind, model: [message] }) as any;
  const runs = [
    { id: "run_a", createdAt: T0, finishedAt: T0 + 20_000 },
    { id: "run_b", createdAt: T0 + 30_000, finishedAt: T0 + 40_000 },
  ];
  const from = [
    entry(1, "pi.user", { role: "user", content: [{ type: "text", text: "写一篇文章" }], timestamp: T0 + 10 }),
    entry(2, "pi.assistant", { role: "assistant", content: [{ type: "text", text: HALF }], stopReason: "aborted", timestamp: T0 + 1000 }),
    entry(3, "pi.assistant", { role: "assistant", content: [{ type: "text", text: FULL }], stopReason: "stop", timestamp: T0 + 9000 }),
    entry(4, "pi.user", { role: "user", content: [{ type: "text", text: "再写一篇" }], timestamp: T0 + 30_010 }),
    entry(5, "pi.assistant", { role: "assistant", content: [{ type: "text", text: HALF }], stopReason: "aborted", timestamp: T0 + 31_000 }),
  ];
  const out = await SR.durableMessages({ workspaceId: "ws_aborted", userId: "u", role: "owner" } as any, "s1", runs, from);
  assert.deepEqual(
    out.filter((m) => m.role === "assistant").map((m) => [m.id, m.runId, (m.data as any).stopReason]),
    [
      ["3", "run_a", "stop"],
      ["5", "run_b", "aborted"],
    ],
  );
});

test("中断后用户插话（同一运行里中间有用户消息）：半截是用户看过的上下文，不收起", () => {
  const msgs = [user("u1", "写一篇文章", "r1", T0), asst("a1", HALF, "r1", T0 + 1000, "aborted"), user("u2", "换个角度写", "r1", T0 + 2000), asst("a2", FULL, "r1", T0 + 9000)];
  assert.deepEqual(texts(msgs), [HALF, FULL]);
});
