/**
 * 长会话（规模化审查 S-11）的前端纯逻辑：首屏只取最近 HISTORY_TURNS 轮；往上滚取更早的、拼到前面（去重）；
 * 运行结束 / 断线后从当前窗口第一条起重拉（不丢已加载的更早部分）；拼到前面后滚动位置不跳。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { initialLive, liveReducer } from "../src/features/conversation/runState.ts";
import { detailPath, HISTORY_TURNS, keepScrollAfterPrepend } from "../src/features/conversation/history.ts";

const m = (id: string, role = "user") => ({ id, role, content: id, data: {}, runId: "", createdAt: 1 }) as any;

test("detailPath：首次只取最近 N 轮；有窗口时从窗口第一条起重拉；往上取更早的", () => {
  assert.equal(HISTORY_TURNS, 100);
  assert.equal(detailPath("s1", null), "/sessions/s1?turns=100&limit=200");
  assert.equal(detailPath("s1", "m 5"), "/sessions/s1?turns=100&limit=200&from=m%205");
  assert.equal(detailPath("s1", "m5", "older"), "/sessions/s1?turns=100&limit=200&before=m5");
});

test("prepend：更早的消息拼到前面，已经有的不重复；实时状态不动", () => {
  const s = { ...initialLive([m("c"), m("d")], null), partial: "流式中" };
  const next = liveReducer(s, { type: "prepend", messages: [m("a"), m("b"), m("c")] });
  assert.deepEqual(next.messages.map((x) => x.id), ["a", "b", "c", "d"]);
  assert.equal(next.partial, "流式中");
});

test("keepScrollAfterPrepend：内容在上方变高多少，scrollTop 就加多少（看到的那一屏不动）", () => {
  assert.equal(keepScrollAfterPrepend({ top: 10, height: 1000 }, 3000), 2010);
  assert.equal(keepScrollAfterPrepend({ top: 0, height: 1000 }, 1000), 0);
});
