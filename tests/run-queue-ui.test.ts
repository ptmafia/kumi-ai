/**
 * 运行排队的前端部分（server/engine/run-queue.ts，稳定性走查 P1-3）：
 * - 发出时服务端说排进了队列：立刻显示「排队中，前面还有 N 个」；位置随 run_queued 更新；run_started 后回到正常的运行状态；
 * - 刷新后从头回放：排队中的消息还没提交进会话，按 run_queued 事件里的原文显示，不丢；
 * - 排队已满（硬上限 queue_full）：不出错误卡片，输入还回输入框并提示；首页带来的第一条被拒时撤掉为它新建的空会话。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { initialLive, liveReducer, type RunEvent } from "../src/features/conversation/runState.ts";
import { queueHint, queueText, runActivity } from "../src/features/conversation/runActivity.ts";
import { openConversation, rejectedForGood, sendWithResync } from "../src/features/conversation/flows.ts";

let id = 0;
const ev = (type: string, data: any = {}, createdAt = 1000): { type: "event"; event: RunEvent; epoch: number } => ({ type: "event", event: { id: ++id, type, data, createdAt }, epoch: 1 });

test("发出时排进队列：立刻是「排队中」；位置随 run_queued 前移；run_started 后不再排队", () => {
  let s = liveReducer(initialLive([], null), { type: "sending", input: "看下昨天的花费" });
  s = liveReducer(s, { type: "sent", runId: "r1", input: "看下昨天的花费", queued: 2 });
  assert.equal(s.queued?.position, 2);
  assert.equal(s.pendingUser, "看下昨天的花费", "消息照样显示在会话里");
  const since = s.queued!.since;
  s = liveReducer(s, ev("run_queued", { position: 1 }));
  assert.equal(s.queued?.position, 1);
  assert.equal(s.queued?.since, since, "位置变了不重新计时");
  const a = runActivity({ running: s.running, approvals: 0, questions: 0, phase: null, reasoning: null, steps: [], streaming: false, queued: s.queued });
  assert.equal(a?.kind, "queue");
  assert.match(a!.text, /排队中，前面还有 1 个/);
  s = liveReducer(s, ev("run_started", { agentId: "k", agentName: "Kumi" }));
  assert.equal(s.queued, null);
  const b = runActivity({ running: s.running, approvals: 0, questions: 0, phase: null, reasoning: null, steps: [], streaming: false, queued: s.queued });
  assert.equal(b?.kind, "think");
});

test("没排队（直接开始）时 queued 为空", () => {
  let s = liveReducer(initialLive([], null), { type: "sending", input: "你好" });
  s = liveReducer(s, { type: "sent", runId: "r1", input: "你好" });
  assert.equal(s.queued, null);
});

test("刷新后回放：按 run_queued 的原文显示排队中的消息（含点名）；开始后 message_saved 替换它", () => {
  let s = { ...initialLive([], "r9"), epoch: 1 };
  s = liveReducer(s, ev("run_queued", { position: 0, input: "排队时发的那句", agentId: "ag1", agentName: "投放助手", mentioned: true }, 5000));
  assert.equal(s.pendingUser, "排队时发的那句");
  assert.deepEqual(s.pendingMention, { id: "ag1", name: "投放助手" });
  assert.equal(s.queued?.position, 0);
  assert.equal(s.queued?.since, 5000, "计时从服务端开始排的时刻算");
  assert.equal(queueText(0), "排队中，有空位就开始");
  s = liveReducer(s, ev("run_started", {}));
  s = liveReducer(s, ev("message_saved", { id: "m1", role: "user", content: "排队时发的那句", data: {}, runId: "r9", createdAt: 6000 }));
  assert.equal(s.pendingUser, null);
  assert.equal(s.messages.length, 1);
});

test("排队中被停止：run_finished 后不再排队、不再显示那条消息", () => {
  let s = liveReducer(initialLive([], null), { type: "sending", input: "算了" });
  s = liveReducer(s, { type: "sent", runId: "r1", input: "算了", queued: 0 });
  s = liveReducer(s, ev("run_finished", { status: "cancelled" }));
  assert.equal(s.queued, null);
  assert.equal(s.running, false);
});

test("排队 15 秒以上给一句说明", () => {
  assert.equal(queueHint(3000), null);
  assert.match(queueHint(16_000)!, /自动开始/);
});

const queueFull = { ok: false as const, status: 429, code: "queue_full", message: "排队的任务已经有 20 个了，请等前面的完成后再发" };

test("排队已满：不重新同步、输入还回输入框并提示", async () => {
  assert.equal(rejectedForGood(queueFull), true);
  assert.equal(rejectedForGood({ ok: false, status: 429, message: "x" }), false, "别的 429 照旧");
  let draft = "";
  const toasts: string[] = [];
  let loads = 0;
  const r = await sendWithResync(
    {
      send: async () => queueFull,
      load: async () => {
        loads++;
        return {} as any;
      },
      setSending: () => {},
      setDraft: (f) => (draft = f(draft)),
      onResynced: () => {},
      refreshQuietly: () => {},
      toastError: (m) => toasts.push(m),
    },
    "要发的话",
  );
  assert.equal(r.ok, false);
  assert.equal(draft, "要发的话");
  assert.deepEqual(toasts, [queueFull.message]);
  assert.equal(loads, 0);
});

test("首页带来的第一条被排队已满拒绝：撤掉空会话；别的失败不撤", async () => {
  const detail = { session: { id: "s", agentId: "a", name: "新会话", activeRun: null }, messages: [], runs: [] } as any;
  const open = async (result: any) => {
    const discarded: string[] = [];
    await openConversation({
      load: async () => detail,
      takeOutbox: () => "首页那句",
      send: async () => result,
      discardEmpty: (input) => void discarded.push(input),
      onLoaded: () => {},
      onNotFound: () => {},
      onForbidden: () => {},
      onError: () => {},
      isStale: () => false,
    });
    return discarded;
  };
  assert.deepEqual(await open(queueFull), ["首页那句"]);
  assert.deepEqual(await open({ ok: false, status: 400, message: "坏请求" }), []);
  assert.deepEqual(await open({ ok: true }), []);
});

test("排队中的运行不算已经结束：不挂到最后一轮的结果上、不补刷新标题", async () => {
  const { lastSettledRun } = await import("../src/features/conversation/model.ts");
  const { needsTitleRefresh } = await import("../src/features/conversation/flows.ts");
  assert.equal(lastSettledRun([{ id: "r1", status: "queued" }], null), undefined);
  const detail = { session: { id: "s", agentId: "a", name: "看下昨天的花费", activeRun: "r1" }, messages: [{ id: "m", role: "user", content: "看下昨天的花费", data: {}, runId: "r1", createdAt: 1 }], runs: [{ id: "r1", status: "queued", mode: "live" }] } as any;
  assert.equal(needsTitleRefresh(detail), false);
});
