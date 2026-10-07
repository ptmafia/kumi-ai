/**
 * F6 流式渲染性能：
 * - text_delta 按动画帧合并后再派发（每个 token 不再各触发一次整页渲染），其他事件到达前先把攒着的 delta 派发掉，顺序不变；
 * - stabilizeTurns：重新归并出的轮次里，内容没变的条目 / 轮次沿用上一次的对象，React.memo 才能跳过它们。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createDeltaBatcher } from "../src/features/conversation/eventBatcher.ts";
import { stabilizeTurns } from "../src/features/conversation/model.ts";
import type { RunEvent } from "../src/features/conversation/runState.ts";
import type { Turn } from "../src/features/conversation/types.ts";

const ev = (id: number, type: string, data: any = {}): RunEvent => ({ id, type, data, createdAt: id * 10 });
const delta = (id: number, text: string) => ev(id, "text_delta", { delta: text });

function setup() {
  const out: RunEvent[] = [];
  let frame: (() => void) | null = null;
  let cancelled = 0;
  const b = createDeltaBatcher((e) => out.push(e), (cb) => {
    frame = cb;
    return () => {
      cancelled++;
      frame = null;
    };
  });
  return { b, out, runFrame: () => (frame ? (frame(), (frame = null)) : undefined), hasFrame: () => frame !== null, cancelled: () => cancelled };
}

test("deltaBatcher：同一帧里的多个 text_delta 合并成一个（文本按顺序拼接，id / createdAt 取最后一个）", () => {
  const s = setup();
  s.b.push(delta(1, "你"));
  s.b.push(delta(2, "好"));
  s.b.push(delta(3, "呀"));
  assert.equal(s.out.length, 0, "下一帧之前不派发");
  assert.ok(s.hasFrame());
  s.runFrame();
  assert.deepEqual(s.out, [{ id: 3, type: "text_delta", data: { delta: "你好呀" }, createdAt: 30 }]);
});

test("deltaBatcher：其他事件到达时先派发攒着的 delta，再派发它——顺序不变；run_finished 同理", () => {
  const s = setup();
  s.b.push(delta(1, "a"));
  s.b.push(delta(2, "b"));
  s.b.push(ev(3, "message_saved", { id: "m", role: "assistant" }));
  s.b.push(delta(4, "c"));
  s.b.push(ev(5, "run_finished", { status: "completed" }));
  assert.deepEqual(
    s.out.map((e) => [e.id, e.type, e.data.delta ?? ""]),
    [
      [2, "text_delta", "ab"],
      [3, "message_saved", ""],
      [4, "text_delta", "c"],
      [5, "run_finished", ""],
    ],
  );
  assert.ok(s.cancelled() >= 1, "已经提前派发，取消排着的那一帧");
  s.runFrame();
  assert.equal(s.out.length, 4, "帧到了也不重复派发");
});

test("deltaBatcher：dispose 丢弃攒着的 delta、取消排着的帧（订阅已经过期）", () => {
  const s = setup();
  s.b.push(delta(1, "a"));
  s.b.dispose();
  s.runFrame();
  assert.equal(s.out.length, 0);
});

// ---- stabilizeTurns ----
const textItem = (id: string, markdown: string, streaming = false) => ({ type: "text" as const, id, markdown, streaming, createdAt: 1 });
const stepsItem = (id: string, status: "running" | "done") => ({
  type: "steps" as const,
  id,
  steps: [{ id: "c1", kind: "tool" as const, kindLabel: "工具", name: "查数据", toolName: "q", args: { a: 1 }, argsSummary: "a: 1", status, children: [] }],
});
const turn = (id: string, items: any[], running = false): Turn => ({ id, user: { id, text: "问 " + id, createdAt: 1 }, items, running });

test("stabilizeTurns：内容没变的轮次与条目沿用上一次的对象；变了的换新", () => {
  const prev = [turn("t1", [textItem("a", "旧回答")]), turn("t2", [stepsItem("s", "running"), textItem("partial", "正在", true)], true)];
  const next = [turn("t1", [textItem("a", "旧回答")]), turn("t2", [stepsItem("s", "running"), textItem("partial", "正在写", true)], true)];
  const out = stabilizeTurns(prev, next);
  assert.equal(out[0], prev[0], "第一轮完全没变：整轮沿用");
  assert.notEqual(out[1], prev[1], "最后一轮的流式文本变了");
  assert.equal(out[1].items[0], prev[1].items[0], "同一轮里没变的步骤组沿用");
  assert.notEqual(out[1].items[1], prev[1].items[1]);
  assert.equal((out[1].items[1] as any).markdown, "正在写");
  assert.equal(out[1].user, prev[1].user, "用户消息没变也沿用");
});

test("stabilizeTurns：步骤状态变化、条目增减、running 变化都算变了；没有上一次时原样返回", () => {
  const prev = [turn("t1", [stepsItem("s", "running")], true)];
  const changed = stabilizeTurns(prev, [turn("t1", [stepsItem("s", "done")], true)]);
  assert.notEqual(changed[0].items[0], prev[0].items[0]);
  const more = stabilizeTurns(prev, [turn("t1", [stepsItem("s", "running"), textItem("x", "y")], true)]);
  assert.notEqual(more[0], prev[0]);
  assert.equal(more[0].items[0], prev[0].items[0]);
  const stopped = stabilizeTurns(prev, [turn("t1", [stepsItem("s", "running")], false)]);
  assert.notEqual(stopped[0], prev[0]);
  const fresh = [turn("t1", [])];
  assert.equal(stabilizeTurns(undefined, fresh), fresh);
});
