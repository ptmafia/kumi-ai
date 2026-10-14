// 后台记忆整理可以按环境变量关掉（KUMI_MEMORY_CONSOLIDATION=off）：发布门槛的数据副本用它——读所有者种子记忆的题（A03 / H01 / H07）
// 不能让运行结束 30 分钟后的整理在「恢复种子记忆」与「注入」之间改写记忆；原来靠等整理空闲，整理失败重试时一直不空闲（2026-10-14 最终门槛复核 8）。
// 关掉的只是后台整理：不排整理任务、不认领；个人记忆的注入、「记住…」当场写入照常（personal-memory 用例覆盖）。
process.env.KUMI_MEMORY_CONSOLIDATION = "off";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("memory-consolidation-off");
after(teardownTestDb);
await import("../server/memory/index.ts");
const { jobKindRegistered } = await import("../server/engine/scheduler.ts");
const { fireRunFinished, runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { repo } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");

test("KUMI_MEMORY_CONSOLIDATION=off：不登记整理任务、运行结束不排整理", async () => {
  assert.equal(jobKindRegistered("memory"), false, "不认领整理任务");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_mem_off", userId: "u_mem_off", name: "MemOff" });
  const now = Date.now();
  await repo(E.Sessions).insert({ id: "s_mem_off", workspaceId: ctx.workspaceId, kind: "conversation", agentId: "a", createdBy: ctx.userId, name: "x", createdAt: now, updatedAt: now, lastFinishedAt: now } as never);
  fireRunFinished({ workspaceId: ctx.workspaceId, userId: ctx.userId, runId: "r_mem_off", sessionId: "s_mem_off", agentId: "a", status: "done", demo: false });
  await runHooksSettled();
  assert.equal(await repo(E.ScheduledJobs).count({ where: { workspaceId: ctx.workspaceId, kind: "memory" } }), 0);
});
