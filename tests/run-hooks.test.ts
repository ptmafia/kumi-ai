import { test } from "node:test";
import assert from "node:assert/strict";
import { onRunFinished, fireRunFinished, runHooksSettled } from "../server/engine/run-hooks.ts";

test("runHooksSettled：等所有已触发的运行结束钩子跑完（关库前调用，钩子不会在关库后再写库）", async () => {
  let done = false;
  onRunFinished(async (e) => {
    if (e.runId !== "r-settle") return;
    await new Promise((r) => setTimeout(r, 30));
    done = true;
  });
  fireRunFinished({ workspaceId: "w", userId: "u", runId: "r-settle", sessionId: "s", agentId: "a", status: "completed", demo: false });
  assert.equal(done, false);
  await runHooksSettled();
  assert.equal(done, true);
});

test("runHooksSettled：钩子出错也不会让等待抛错", async () => {
  onRunFinished(async (e) => {
    if (e.runId === "r-throw") throw new Error("boom");
  });
  fireRunFinished({ workspaceId: "w", userId: "u", runId: "r-throw", sessionId: "s", agentId: "a", status: "completed", demo: false });
  await runHooksSettled();
});
