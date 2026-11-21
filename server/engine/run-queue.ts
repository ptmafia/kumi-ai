// 运行排队（稳定性走查 P1-3）：名额满了时，会话页发的消息与自动化不再 429 直接失败，而是排进队列，有空位时自动开始。
//
// ## 名额规则（server/engine/concurrency.ts）
//   - 实例上限 MAX_CONCURRENT_RUNS：本实例同时在途的运行，顶层运行 + call_agent 子 Agent + 临时子任务合计。
//   - 工作空间上限 MAX_RUNS_PER_WORKSPACE：每个工作空间在本实例同时在途的**顶层**运行（会话消息、自动化、自动规则的分析、
//     评估、应用里调 Agent 等）。子 Agent 与临时子任务不算工作空间名额，只算实例名额；实例名额不够时临时子任务改成一件一件做
//     或跳过（server/engine/durable/subtasks-run.ts），子 Agent 回 429，都不排队（它们属于已经在跑的运行）。
//   - 排队中的运行不占任何名额。
//
// ## 谁排队
//   runWithHarness(..., { queue: true }) 的调用方：会话页发消息（POST /sessions/:id/runs）与按时间的自动化。
//   其余调用方（外部 API、评估、应用调 Agent、分支重答等）名额满时照旧 429，由调用方自己重试。
//   排队数达到 MAX_QUEUED_PER_WORKSPACE（默认 20）是真正的硬上限：429，code = queue_full。
//
// ## 怎么排
//   排队 = 一行 runs（status = queued，queued 列存开始时要用的请求与发起人），会话的 activeRun 同时被它占住（与正在跑的运行一样，
//   会话里不会并发再发一条）。消息原文随 run_queued 事件落库：刷新页面、换设备打开都能看到这条消息和「排队中，前面还有 N 个」。
//   队列在数据库里，不属于哪个实例：任意实例有空位就按 createdAt 先后认领（条件更新 queued → running，抢到的才开始），
//   所以多实例下同一条只开始一次；同一工作空间先来先开始（工作空间里最早的那条开始不了时，后面的不插队），
//   被堵住的工作空间不挡别的工作空间。新消息在这个工作空间已经有人排队时也排到后面（不插队）。
//   重启不丢：排队中的运行不在启动收尾的范围里（只看 running / awaiting_approval），启动后队列照常开始。
//
// ## 什么时候开始
//   顶层运行结束释放名额时立即泵一次，另有定时泵（startRunQueue，默认每 2 秒）兜住子运行释放名额、别的实例的运行结束等情况。
//   排空中（服务升级）不开始新的，留给新实例。
//
// ## 按角色部署（server/cluster/roles.ts）
//   只有 worker 角色的节点开始运行：没有 worker 角色的节点（web）把所有运行排进队列（wiring.ts runWithHarness），
//   并经跨节点失效通道（通道 run-queue）叫醒 worker 节点马上泵一次；默认 all 时和原来一样。
import { repo } from "../db/data-source.ts";
import { Runs } from "../db/entities.ts";
import { emit } from "../runtime";
import { isDraining } from "../lifecycle";
import { ApiError, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { envNonNegativeInt } from "../env-number.ts";
import { MAX_CONCURRENT_RUNS, MAX_RUNS_PER_WORKSPACE, totalRunCount, workspaceRunCount } from "./concurrency";
import { hasRole } from "../cluster/roles.ts";
import { invalidate, onInvalidate } from "../cluster/invalidate.ts";

/** 排队的运行没能开始时落进 runs.error 的原因（前端 serverText 按语言翻译） */
export const QUEUE_LOST = msg("排队的请求已丢失，请重新发送");
export const QUEUE_MEMBER_GONE = msg("发起人已不在这个工作空间，排队的消息没有发出");
export const QUEUE_SESSION_GONE = msg("会话已经不在了，排队的消息没有发出");

/** 每个工作空间最多排几个（超过就是硬上限 429 queue_full） */
export const MAX_QUEUED_PER_WORKSPACE = Math.max(1, envNonNegativeInt("MAX_QUEUED_PER_WORKSPACE", 20));
export const QUEUED_STATUS = "queued";

/** runs.queued 列的内容：开始时要用的东西 */
export type QueuedPayload = {
  /** 这次的请求（RunRequest，已经过预检：附件已存盘、引用已解析） */
  request: unknown;
  /** 发起人（开始时按 memberships 现读角色重建权限上下文，同重启续跑） */
  startedBy: string;
  apiKeyId?: string;
  /** 会话的主 Agent（与运行的 Agent 不同 = 被 @ 点名） */
  mainAgentId: string;
};

export async function queuedCount(workspaceId: string): Promise<number> {
  return repo(Runs).count({ where: { workspaceId, status: QUEUED_STATUS } });
}

/** 排队数到上限：硬拒绝（调用方撤掉为这条消息新建的空会话、输入留在输入框） */
export async function assertQueueRoom(workspaceId: string): Promise<void> {
  if ((await queuedCount(workspaceId)) >= MAX_QUEUED_PER_WORKSPACE)
    throw new ApiError(429, msg("排队的任务已经有 {n} 个了，请等前面的完成后再发"), { retryAfter: 10, code: "queue_full", params: { n: MAX_QUEUED_PER_WORKSPACE } });
}

/** 名额满了的原因（没满时 null） */
export function limitReached(workspaceId: string): "instance" | "workspace" | null {
  if (totalRunCount() >= MAX_CONCURRENT_RUNS) return "instance";
  if (workspaceRunCount(workspaceId) >= MAX_RUNS_PER_WORKSPACE) return "workspace";
  return null;
}

/** 这条排队的运行前面还有几个（同一工作空间里更早排的） */
export async function queuePosition(workspaceId: string, runId: string): Promise<number> {
  const rows = await repo(Runs).find({ where: { workspaceId, status: QUEUED_STATUS }, order: { createdAt: "ASC", id: "ASC" }, select: { id: true } });
  const i = rows.findIndex((r) => r.id === runId);
  return i < 0 ? 0 : i;
}

/** 已经发给前端的位置（runId → 位置）：只在变了时再发 run_queued */
const announced = new Map<string, number>();

/** 排队时发第一条 run_queued（带消息原文，刷新后据此显示这条消息） */
export function announceQueued(ctx: Pick<Context, "workspaceId">, runId: string, data: { position: number; input: string; agentId?: string; agentName?: string; mentioned?: boolean }): void {
  announced.set(runId, data.position);
  emit(ctx as Context, runId, "run_queued", data);
}

/** 排队中的运行被停止 / 开始了：不再发位置 */
export function forgetQueued(runId: string): void {
  announced.delete(runId);
}

/** 按现在的队列重算每条的位置，变了的发一条 run_queued（只带位置） */
async function publishPositions(): Promise<void> {
  const rows = await repo(Runs).find({ where: { status: QUEUED_STATUS }, order: { createdAt: "ASC", id: "ASC" }, select: { id: true, workspaceId: true }, take: 5000 });
  const next = new Map<string, number>();
  const seen = new Set<string>();
  for (const r of rows) {
    const pos = next.get(r.workspaceId) ?? 0;
    next.set(r.workspaceId, pos + 1);
    seen.add(r.id);
    if (announced.get(r.id) === pos) continue;
    announced.set(r.id, pos);
    emit({ workspaceId: r.workspaceId } as Context, r.id, "run_queued", { position: pos });
  }
  for (const id of [...announced.keys()]) if (!seen.has(id)) announced.delete(id);
}

let pumping: Promise<void> | undefined;
let again = false;

/**
 * 泵一次队列：有空位就按先后开始排队中的运行，再更新还在排的位置。单飞：泵着的时候再被叫，泵完再来一轮。
 * 不抛错（出错只记日志，下一次定时泵再来）。
 */
export function pumpRunQueue(): Promise<void> {
  if (pumping) {
    again = true;
    return pumping;
  }
  pumping = (async () => {
    do {
      again = false;
      try {
        await pumpOnce();
      } catch (e) {
        console.warn("[run-queue] 排队的运行没能开始：" + (e instanceof Error ? e.message : String(e)));
      }
    } while (again);
  })().finally(() => {
    pumping = undefined;
  });
  return pumping;
}

async function pumpOnce(): Promise<void> {
  if (isDraining() || !hasRole("worker")) return;
  const rows = await repo(Runs).find({ where: { status: QUEUED_STATUS }, order: { createdAt: "ASC", id: "ASC" }, select: { id: true, workspaceId: true }, take: 200 });
  if (!rows.length) return;
  const { startQueuedRun } = await import("./wiring.ts");
  /** 这一轮里开始不了的工作空间：它后面的不插队 */
  const blocked = new Set<string>();
  for (const r of rows) {
    if (isDraining() || totalRunCount() >= MAX_CONCURRENT_RUNS) break;
    if (blocked.has(r.workspaceId)) continue;
    const out = await startQueuedRun(r.id, r.workspaceId);
    if (out === "full") blocked.add(r.workspaceId);
    if (out === "started" || out === "busy" || out === "gone") forgetQueued(r.id);
  }
  await publishPositions();
}

/** 泵一下但不等（运行结束释放名额时调用） */
let noWorkerWarnedAt = 0;
export function pumpRunQueueSoon(): void {
  // 本节点不跑运行：叫醒 worker 节点；最近没有 worker 心跳时记日志（readyz 也带 noWorker 提示）
  if (!hasRole("worker")) {
    void import("./instance.ts").then(({ workerAlive }) => {
      if (workerAlive() || Date.now() - noWorkerWarnedAt < 60_000) return;
      noWorkerWarnedAt = Date.now();
      console.warn("[run-queue] 运行已排进队列，但最近一分钟没有 worker 节点的心跳：检查 KUMI_ROLES 含 worker 的节点是否在运行");
    });
    return void invalidate("run-queue", null);
  }
  setImmediate(() => void pumpRunQueue());
}

/** 定时泵（server/index.ts 就绪后启动）：返回停止函数 */
export function startRunQueue(intervalMs = envNonNegativeInt("RUN_QUEUE_POLL_MS", 2000)): () => void {
  void pumpRunQueue();
  const timer = setInterval(() => void pumpRunQueue(), Math.max(20, intervalMs));
  timer.unref?.();
  // 别的节点（没有 worker 角色的 web 节点）排了运行：马上泵一次
  const off = onInvalidate("run-queue", () => void pumpRunQueue());
  return () => {
    clearInterval(timer);
    off();
  };
}

export function _resetRunQueueForTests(): void {
  announced.clear();
  again = false;
}
