/** followRunEvents（会话 SSE 与 agents.chat 共用）：长时间跟随不能在 AbortSignal 上累积监听器（审查 I4）。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("run-follow");
after(teardownTestDb);
const { now } = await import("../server/store");
const { followRunEvents } = await import("../server/studio/run-follow");
const { ctx } = await seedWorkspace({ workspaceId: "ws_follow", userId: "u_follow", name: "F" });

test("运行一直在途：轮询很多轮后 signal 上的 abort 监听器不超过 1 个；中止后立即结束", async () => {
  await insertRow("sessions", { id: "s_f", workspaceId: "ws_follow", agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: "run_f", workspaceId: "ws_follow", sessionId: "s_f", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const ac = new AbortController();
  const done = followRunEvents(ctx, "run_f", () => {}, { signal: ac.signal, intervalMs: 2 });
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(getEventListeners(ac.signal, "abort").length <= 1, `监听器累积到 ${getEventListeners(ac.signal, "abort").length} 个`);
  ac.abort();
  await done;
});
