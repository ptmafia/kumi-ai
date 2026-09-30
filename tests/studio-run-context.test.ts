import test from "node:test";
import assert from "node:assert/strict";
const { registerRun, runOf, runContext, runIdOf } = await import("../server/studio/run-context");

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

test("runContext 把 runId 放进 Context，runIdOf 能读回；普通 Context 读不到", async () => {
  const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
  const c = runContext("run_b");
  assert.equal(runIdOf(c), "run_b");
  assert.equal(runIdOf(BACKGROUND_CONTEXT), undefined);
});

test("runContext 保留父 Context 的 abortSignal", async () => {
  const { BACKGROUND_CONTEXT, withAbortSignal } = await import("@earendil-works/pi-agent-core");
  const ac = new AbortController();
  const c = runContext("run_d", withAbortSignal(ac.signal, BACKGROUND_CONTEXT));
  ac.abort();
  assert.equal(c.abortSignal?.aborted, true);
  assert.equal(runIdOf(c), "run_d");
});
