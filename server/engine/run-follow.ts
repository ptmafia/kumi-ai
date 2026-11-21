// 跟随一次运行的事件：按 id 递增轮询 events 表，直到运行进入终态且事件读完（或调用方中止）。
// 会话页的 SSE（server/api.ts 的 streamRunEvents）与应用的 agents.chat 能力共用这一份。
import { inflatePayload } from "../blobs/payload.ts";
import { MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Events, Runs } from "../db/entities.ts";
import { workspaceRedactor } from "../redact";
import { authorize, type Context } from "../store";
import { subscribeRun } from "./run-signal.ts";

export type FollowedEvent = { id: number; type: string; data: any; createdAt: number };

/** SSE 心跳间隔：长时间没有数据（例如等审批）时发注释行，防止代理断开空闲连接 */
export const sseHeartbeatMs = () => Math.max(10, Number(process.env.SSE_HEARTBEAT_MS) || 15_000);

const BATCH = 300;
/** 回看窗口：不同实例往同一个运行写事件时（例如别的实例处理了审批），自增 id 的提交顺序不等于 id 顺序——
 * 小 id 可能比已经发出去的大 id 晚提交。跟随者把最近这段时间内发出的 id 记下，从更早的游标再查一遍、补发漏掉的。 */
const LOOKBACK_MS = 3000;
/** 登录态的成员关系复核间隔（被移出空间后最多这么久断流），不必每一轮都查 */
const REAUTH_MS = 15_000;

let polls = 0;
export const _followStatsForTests = () => ({ polls });

export async function followRunEvents(
  ctx: Context,
  runId: string,
  onEvent: (e: FollowedEvent) => void,
  o: { after?: number; signal?: AbortSignal; intervalMs?: number; maxIntervalMs?: number } = {},
): Promise<void> {
  // stable：这个 id 及以前的都已经发过、且早于回看窗口；recent：回看窗口内已经发出的 id 与发出时间
  let stable = Math.max(0, o.after ?? 0);
  const recent = new Map<number, number>();
  const base = o.intervalMs ?? 150;
  const maxInterval = Math.max(base, o.maxIntervalMs ?? 1000);
  let interval = base;
  let authorizedAt = 0;
  // 本进程写事件时立即唤醒（run-signal.ts）；轮询只兜底别的实例写的事件
  const wake = subscribeRun(runId);
  try {
    while (!o.signal?.aborted) {
      polls++;
      wake.reset();
      // API Key 的访问在解析 key 时已经确定；登录态定期复核成员关系（被移出空间后断流）
      if (!ctx.apiKeyId && Date.now() - authorizedAt > REAUTH_MS) {
        await authorize(ctx.userId, ctx.workspaceId);
        authorizedAt = Date.now();
      }
      // 先读状态、再读事件：读到终态时，终态之前落库的事件（含 run_finished）都在这一批里，不会漏
      const run = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, status: true } });
      const events = await repo(Events).find({
        where: { runId, workspaceId: ctx.workspaceId, id: MoreThan(stable) },
        select: { id: true, type: true, data: true, createdAt: true },
        order: { id: "ASC" },
        take: BATCH + recent.size,
      });
      if (o.signal?.aborted) return;
      // 限制 F：事件写入时已脱敏；读出时再过一遍（幂等），把改动之前落库的历史事件也遮住
      const hide = await workspaceRedactor(ctx.workspaceId);
      let fresh = 0;
      const t = Date.now();
      for (const e of events) {
        if (recent.has(e.id)) continue;
        recent.set(e.id, t);
        fresh++;
        // 超过 64 KB 转存进对象存储的事件按引用取回原文（server/blobs/payload.ts）
        onEvent({ id: e.id, type: e.type, data: hide(JSON.parse(await inflatePayload(ctx.workspaceId, e.data))), createdAt: e.createdAt });
      }
      // 早于回看窗口的 id 移出 recent，游标推进到它们之中最大的那个
      for (const [id, at] of recent)
        if (t - at > LOOKBACK_MS) {
          if (id > stable) stable = id;
          recent.delete(id);
        }
      for (const id of recent.keys()) if (id <= stable) recent.delete(id);
      const full = events.length >= BATCH + recent.size;
      // 排队中（server/engine/run-queue.ts）也还没结束：跟着等它开始
      if (!["running", "awaiting_approval", "queued"].includes(run?.status as string) && !full) return;
      if (full) continue;
      // 有新事件时保持快速轮询；空闲时逐步放慢到 maxIntervalMs，减轻数据库压力
      interval = fresh ? base : Math.min(maxInterval, Math.round(interval * 1.5));
      // 查询期间已有新事件落库（fired）就不等；否则等到唤醒 / 到点 / 中止（等待里会摘掉 abort 监听器，不累积）
      await wake.wait(interval, o.signal);
    }
  } finally {
    wake.close();
  }
}
