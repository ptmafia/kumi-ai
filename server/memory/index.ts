// 个人记忆的登记（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md）：加载即登记，server/api.ts 导入一次。
//   - 定时任务种类 "memory"（server/engine/scheduler.ts）：一段会话一个任务，键是会话 id；
//   - 顶层运行结束：本人的真实会话、开关开着 → 排一次整理（最后一条消息 + 30 分钟）；
//   - 彻底删除会话：摘要与整理任务一起删（它产生的记忆保留，来源显示为「已删除的对话」）。
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { registerJobKind, removeJob } from "../engine/scheduler";
import { onRunFinished } from "../engine/run-hooks";
import { onPurge } from "../assets/repo";
import { now } from "../store";
import { MEMORY_JOB, memoryJobHandler, scheduleConsolidation } from "./consolidate";
import { deleteSessionDigest, memoryActive } from "./store";

// 后台整理可以按环境变量关掉（KUMI_MEMORY_CONSOLIDATION=off）：不登记任务种类（不认领）、运行结束不排整理。发布门槛的数据副本用它
// （读所有者种子记忆的题不能被整理在「恢复」与「注入」之间改写记忆）；注入与「记住…」当场写入不受影响。
export const memoryConsolidationEnabled = process.env.KUMI_MEMORY_CONSOLIDATION !== "off";
if (memoryConsolidationEnabled) {
  registerJobKind(MEMORY_JOB, {
    // 一次模型调用（60 秒内）加读写库
    timeoutMs: 120_000,
    handler: (ctx, job, o) => memoryJobHandler(ctx, job.key, o),
  });

  onRunFinished(async (e) => {
    const s = await repo(Sessions).findOne({ where: { id: e.sessionId, workspaceId: e.workspaceId }, select: { id: true, kind: true, createdBy: true, appRef: true, lastFinishedAt: true } });
    if (!s || s.kind !== "conversation" || s.appRef || !s.createdBy || s.createdBy !== e.userId) return;
    const a = await memoryActive({ workspaceId: e.workspaceId, userId: e.userId });
    if (!a.memory && !a.chatHistory) return;
    await scheduleConsolidation(e.workspaceId, e.sessionId, Number(s.lastFinishedAt ?? 0) || now());
  });
}

onPurge("conversation", async (ctx, a) => {
  await deleteSessionDigest(ctx.workspaceId, a.id);
  await removeJob(ctx.workspaceId, MEMORY_JOB, a.id);
});
