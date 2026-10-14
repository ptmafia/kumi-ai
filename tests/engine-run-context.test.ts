import test from "node:test";
import assert from "node:assert/strict";
const { registerRun, runOf } = await import("../server/engine/run-context");

test("registerRun 登记后可按 runId 取回，注销后取不到", () => {
  const off = registerRun({
    runId: "run_a",
    ctx: {} as any,
    agent: {} as any,
    tc: {} as any,
    sessionId: "s1",
    turns: 0,
  });
  assert.equal(runOf("run_a")?.sessionId, "s1");
  off();
  assert.equal(runOf("run_a"), undefined);
});

test("注销函数只注销自己那次登记，不误删后来同 runId 的新登记", () => {
  const first = registerRun({ runId: "run_c", ctx: {} as any, agent: {} as any, tc: {} as any, sessionId: "old", turns: 0 });
  registerRun({ runId: "run_c", ctx: {} as any, agent: {} as any, tc: {} as any, sessionId: "new", turns: 0 });
  first();
  assert.equal(runOf("run_c")?.sessionId, "new");
});
