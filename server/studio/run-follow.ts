// 跟随一次运行的事件：按 id 递增轮询 events 表，直到运行进入终态且事件读完（或调用方中止）。
// 会话页的 SSE（server/api.ts 的 streamRunEvents）与应用的 agents.chat 能力共用这一份。
import { MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Events, Runs } from "../db/entities.ts";
import { workspaceRedactor } from "../redact";
import { authorize, type Context } from "../store";

export type FollowedEvent = { id: number; type: string; data: any; createdAt: number };

/** SSE 心跳间隔：长时间没有数据（例如等审批）时发注释行，防止代理断开空闲连接 */
export const sseHeartbeatMs = () => Math.max(10, Number(process.env.SSE_HEARTBEAT_MS) || 15_000);

const BATCH = 300;

export async function followRunEvents(
  ctx: Context,
  runId: string,
  onEvent: (e: FollowedEvent) => void,
  o: { after?: number; signal?: AbortSignal; intervalMs?: number } = {},
): Promise<void> {
  let cursor = Math.max(0, o.after ?? 0);
  const interval = o.intervalMs ?? 180;
  while (!o.signal?.aborted) {
    // API Key 的访问在解析 key 时已经确定；登录态每轮复核成员关系（被移出空间后断流）
    if (!ctx.apiKeyId) await authorize(ctx.userId, ctx.workspaceId);
    // 先读状态、再读事件：读到终态时，终态之前落库的事件（含 run_finished）都在这一批里，不会漏
    const run = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, status: true } });
    const events = await repo(Events).find({
      where: { runId, workspaceId: ctx.workspaceId, id: MoreThan(cursor) },
      select: { id: true, type: true, data: true, createdAt: true },
      order: { id: "ASC" },
      take: BATCH,
    });
    if (o.signal?.aborted) return;
    // 限制 F：事件写入时已脱敏；读出时再过一遍（幂等），把改动之前落库的历史事件也遮住
    const hide = await workspaceRedactor(ctx.workspaceId);
    for (const e of events) {
      cursor = e.id;
      onEvent({ id: e.id, type: e.type, data: hide(JSON.parse(e.data)), createdAt: e.createdAt });
    }
    if (!["running", "awaiting_approval"].includes(run?.status as string) && events.length < BATCH) return;
    if (events.length < BATCH)
      await new Promise<void>((resolve) => {
        // 正常到点时要把 abort 监听器摘掉，否则每 180ms 累积一个（长时间等审批时成千上万个）
        const onAbort = () => (clearTimeout(t), resolve());
        const t = setTimeout(() => (o.signal?.removeEventListener("abort", onAbort), resolve()), interval);
        o.signal?.addEventListener("abort", onAbort, { once: true });
      });
  }
}
