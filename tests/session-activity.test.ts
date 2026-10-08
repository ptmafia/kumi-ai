/**
 * 运行中轮询（规模化审查 S-82）：别的会话在跑时不再每 5 秒重拉整份 bootstrap，只拉 GET /sessions/active；
 * 运行中的会话有变化（开始、结束、等人确认）时才再取一次「最近」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pollActivity } from "../src/app/activity.ts";

const s = (id: string, extra: any = {}) => ({ id, agentId: "a", name: id, archived: 0, createdAt: 1, updatedAt: 1, activeRun: null, kind: "conversation", ...extra }) as any;

function harness(initial: any) {
  let data = initial;
  const calls: string[] = [];
  return {
    calls,
    get data() {
      return data;
    },
    deps: (active: any[], unread = 0, recent: any[] = []) => ({
      current: () => data,
      fetchActive: async () => (calls.push("active"), { active, unreadNotifications: unread }),
      fetchRecent: async () => (calls.push("recent"), { items: recent, nextCursor: null }),
      patch: (fn: (b: any) => any) => (data = fn(data)),
    }),
  };
}

test("没有变化：只取运行状态，不取「最近」", async () => {
  const run = s("x", { activeRun: "r1", activeRunStatus: "running" });
  const h = harness({ activeSessions: [run], recentSessions: [s("x")], unreadNotifications: 0 });
  await pollActivity(h.deps([{ ...run }], 3));
  assert.deepEqual(h.calls, ["active"]);
  assert.equal(h.data.unreadNotifications, 3);
  assert.equal(h.data.recentSessions[0].id, "x");
});

test("运行结束（或开始等人确认）：合并运行状态，再取一次「最近」", async () => {
  const run = s("x", { activeRun: "r1", activeRunStatus: "running" });
  const h = harness({ activeSessions: [run], recentSessions: [s("old")], unreadNotifications: 0 });
  await pollActivity(h.deps([], 0, [s("x", { name: "生成好的标题" }), s("old")]));
  assert.deepEqual(h.calls, ["active", "recent"]);
  assert.deepEqual(h.data.activeSessions, []);
  assert.equal(h.data.recentSessions[0].name, "生成好的标题");
});

test("还没进入应用（没有数据）：什么都不做", async () => {
  const h = harness(null);
  await pollActivity(h.deps([]));
  assert.deepEqual(h.calls, []);
});
