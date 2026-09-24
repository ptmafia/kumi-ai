// 崩溃后的陈旧操作收尾（docs/harness-switch-known-limitations.md 限制 A）。
//
// 场景：进程在工具执行中途（或等审批时）退出，lane 的 operation 停在 JSONL 里，
// 此后该会话每次 accept 都得到 LaneBusy。
//
// 为什么用 lane.abort() 而不是 lane.resume()（均已对照 pi-agent-core 源码核实，
// 路径相对 node_modules/@earendil-works/pi-agent-core/dist/harness/runtime/）：
//
//   - resume()（lane.js:1014-1048）调用 drive() **继续驱动**这个操作。Core 对
//     replay 不是 "safe" 的工具不会重跑（drive/tools.js:345-359 合成
//     INTERRUPTION_MARKER 结果，:7），但合成结果之后循环会**再发一轮模型请求**，
//     模型可能再次调用同一个工具——非幂等工具就这样被执行了第二次。
//   - abort()（lane.js:1050-1085）先 requestAbort 把 control 标成
//     cancel_requested，再 drive()。drive.js:35-36 对 cancel_requested 一律走
//     reconcileOperation（drive/reconcile.js:102-139）：tools 状态进 runTools 的
//     不执行分支（drive/tools.js:437-438 → runSequential(..., undefined) 的
//     :372-381），effect_pending 的调用得到中断结果、planned（还在等审批）的调用
//     得到 "cancelled before completion" 结果，其余状态 publishAbortedTerminal。
//     不需要工具定义、不需要 toolContext、不联系 provider——所以这里可以用空工具
//     列表建 harness。
//
// 在途工具的信息来自 lane.watch().snapshot.operation.runningTools（lane.js:
// 1383-1425）：effect_pending 的调用以 status:"running" 列出，带 toolName/args/
// toolCallId。planned 的调用不在这个列表里（:1390 跳过）——它们还没开始执行，
// 结果是确定的"没执行"，不属于"结果未知"。
import { BACKGROUND_CONTEXT, type AgentLane } from "@earendil-works/pi-agent-core";
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Events, Runs, Sessions } from "../db/entities.ts";
import { resource, transaction, now, type Context } from "../store";
import { emit, eventsFlushed } from "../runtime";
import { createHarness } from "./harness";
import type { AgentConfig, Resource } from "../../shared/types";

export type InterruptedTool = {
  toolName: string;
  label?: string;
  args: unknown;
  toolCallId: string;
  staleRunId: string;
};
export type SettleResult = {
  /** 这次调用确实落定了一个陈旧操作（lane 原本忙）。 */
  settled: boolean;
  staleRunId: string | null;
  /** 执行中被打断、外部结果未知的调用。 */
  interrupted: InterruptedTool[];
};

const RUNNING_STATUSES = ["running", "awaiting_approval"];

/** 启动收尾与懒收尾共用同一次落定：同一个会话同时只跑一个 settle。 */
const inflight = new Map<string, Promise<SettleResult>>();

/**
 * 把某个会话 lane 上的陈旧操作用 abort 落定，并把结果写回数据库。
 *
 * `lane` 可选：driveStudioRun 已经建好了带真实工具的 lane，直接复用（abort 路径
 * 用不到工具，复用只是省一次 createHarness）；启动收尾没有 lane，这里用空工具
 * 列表自建。
 */
export function settleStaleOperation(
  ctx: Context,
  sessionId: string,
  agent: Resource<AgentConfig>,
  lane?: AgentLane,
): Promise<SettleResult> {
  const key = `${ctx.workspaceId}:${sessionId}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = doSettle(ctx, sessionId, agent, lane).finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
}

async function doSettle(
  ctx: Context,
  sessionId: string,
  agent: Resource<AgentConfig>,
  given?: AgentLane,
): Promise<SettleResult> {
  const lane =
    given ??
    (await (await createHarness(ctx, agent, sessionId, [])).lane("main", BACKGROUND_CONTEXT));
  const info = await lane.inspectExecution(BACKGROUND_CONTEXT);
  const staleRunId = info.current?.id ?? null;
  const interrupted: InterruptedTool[] = [];
  let settled = false;

  if (staleRunId) {
    const watch = await lane.watch(BACKGROUND_CONTEXT);
    try {
      for (const t of watch.snapshot.operation?.runningTools ?? []) {
        if (t.status !== "running") continue;
        interrupted.push({ toolName: t.toolName, args: t.args, toolCallId: t.toolCallId, staleRunId });
      }
    } finally {
      watch.unsubscribe();
    }
    const aborted = await lane.abort(BACKGROUND_CONTEXT);
    // NoActiveOperation：inspect 与 abort 之间别人已经落定了它，结果一样。
    if (!aborted.ok && aborted.error._tag !== "NoActiveOperation")
      throw new Error(`落定陈旧操作失败：${aborted.error._tag}`);
    settled = true;
  }

  const runRow = staleRunId
    ? await repo(Runs).findOne({
        where: { id: staleRunId, workspaceId: ctx.workspaceId },
        select: { id: true, status: true },
      })
    : null;

  if (runRow) {
    // 标签来自陈旧运行自己的 tool_started 事件（events.ts 记的是人类可读名）；
    // 同进程内这些事件可能还在排队，先等它们落库。
    await eventsFlushed(runRow.id);
    const started = await repo(Events).find({
      where: { runId: runRow.id, type: "tool_started" },
      select: { data: true },
    });
    const labels = new Map<string, string>();
    for (const e of started) {
      try {
        const d = JSON.parse(e.data);
        if (d?.callId && d?.name) labels.set(d.callId, d.name);
      } catch {
        /* 坏事件不影响收尾 */
      }
    }
    for (const t of interrupted) {
      const label = labels.get(t.toolCallId);
      if (label) t.label = label;
    }
    const cancelledApprovals = await repo(Actions).find({
      where: { runId: runRow.id, status: In(["awaiting_approval", "approved", "executing"]) },
      select: { name: true },
    });
    const error = describeInterruption(
      interrupted,
      cancelledApprovals.map((a) => a.name),
    );
    // 与启动清理同一套语义：运行 → interrupted，未决动作 → unknown。
    await transaction(async () => {
      await repo(Runs).update(
        { id: runRow.id, status: In(RUNNING_STATUSES) },
        { status: "interrupted", finishedAt: now() },
      );
      // 只改写仍处于 interrupted 的行：陈旧运行若已被别处写成终态，不覆盖它。
      await repo(Runs).update({ id: runRow.id, status: "interrupted" }, { error });
      await repo(Actions).update(
        { runId: runRow.id, status: In(["awaiting_approval", "approved", "executing"]) },
        { status: "unknown", updatedAt: now() },
      );
      await repo(Sessions).update(
        { id: sessionId, workspaceId: ctx.workspaceId },
        { needsResume: false },
      );
    });
    // 事件挂在陈旧 runId 上：这些调用属于那次运行；启动收尾时根本没有"新运行"
    // 可挂，两条路径统一用陈旧 runId，前端按运行历史回看即可看到。
    emit(ctx, runRow.id, "interrupted_effects", {
      staleRunId: runRow.id,
      interrupted: interrupted.map(({ toolName, label, toolCallId }) => ({
        toolName,
        label: label ?? toolName,
        toolCallId,
      })),
      message: error,
    });
    await eventsFlushed(runRow.id);
  } else {
    await repo(Sessions).update(
      { id: sessionId, workspaceId: ctx.workspaceId },
      { needsResume: false },
    );
  }

  return { settled, staleRunId, interrupted };
}

function describeInterruption(interrupted: InterruptedTool[], pendingApprovals: string[]): string {
  const names = (xs: string[]) => [...new Set(xs)].map((x) => `「${x}」`).join("、");
  if (interrupted.length) {
    return (
      `服务在上次运行执行工具${names(interrupted.map((t) => t.label ?? t.toolName))}期间退出，` +
      "这些调用的结果未知，系统不会自动重试；请先核实它们是否已经生效。"
    );
  }
  if (pendingApprovals.length) {
    return `服务在上次运行等待审批${names(pendingApprovals)}时退出；这些调用尚未执行，已取消。`;
  }
  return "服务在上次运行期间退出；运行已中止，外部动作不会自动重试，请核实执行记录。";
}

/** 启动收尾的时间预算，可用环境变量覆盖。 */
export const STARTUP_SETTLE_BUDGET_MS = Number(process.env.STARTUP_SETTLE_BUDGET_MS) || 10_000;

/**
 * 服务启动时调用（server/index.ts，在 server.listen 之前）：
 *   1. 先**查出**处于 running / awaiting_approval 的运行所在的会话，标 needsResume；
 *   2. 保持原有语义：这些运行 → interrupted，未决动作 → unknown，清 activeRun；
 *   3. 在时间预算内逐个 settleStaleOperation，逐会话 try/catch——一个坏 JSONL
 *      不能挡住启动。预算内没处理完或失败的会话保留 needsResume，下次发消息时
 *      由 driveStudioRun 懒收尾。
 */
export async function settleInterruptedRunsAtStartup(
  opts: { budgetMs?: number } = {},
): Promise<{ settled: number; failed: number; pending: number }> {
  const budgetMs = opts.budgetMs ?? STARTUP_SETTLE_BUDGET_MS;
  const running = await repo(Runs).find({
    where: { status: In(RUNNING_STATUSES) },
    select: { id: true, workspaceId: true, sessionId: true },
  });
  const sessionIds = [...new Set(running.map((r) => r.sessionId))];
  await transaction(async () => {
    if (sessionIds.length)
      await repo(Sessions).update({ id: In(sessionIds) }, { needsResume: true });
    await repo(Runs).update(
      { status: In(RUNNING_STATUSES) },
      {
        status: "interrupted",
        error: "服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。",
        finishedAt: now(),
      },
    );
    await repo(Actions).update(
      { status: In(["executing", "approved", "awaiting_approval"]) },
      { status: "unknown", updatedAt: now() },
    );
  });
  await repo(Sessions).update({ activeRun: Not(IsNull()) }, { activeRun: null });

  // 包括上次启动没来得及处理、仍带 needsResume 的会话。
  const todo = await repo(Sessions).find({
    where: { needsResume: true },
    select: { id: true, workspaceId: true, agentId: true },
  });
  const deadline = Date.now() + budgetMs;
  let settled = 0,
    failed = 0,
    pending = 0;
  for (const s of todo) {
    const left = deadline - Date.now();
    if (left <= 0) {
      pending++;
      continue;
    }
    const ctx: Context = { workspaceId: s.workspaceId, userId: "system", role: "owner" };
    let timer: NodeJS.Timeout | undefined;
    try {
      const agent = (await resource(ctx, s.agentId, "agent")) as Resource<AgentConfig>;
      const outcome = await Promise.race([
        settleStaleOperation(ctx, s.id, agent).then(() => "done" as const),
        new Promise<"timeout">((r) => {
          timer = setTimeout(() => r("timeout"), left);
        }),
      ]);
      // 超时的那一次仍在后台继续（登记在 inflight 里，懒收尾会复用它）。
      if (outcome === "timeout") pending++;
      else settled++;
    } catch (e) {
      failed++;
      console.warn(
        `[recovery] 启动收尾会话 ${s.id} 失败，留待下次发消息时再处理：` +
          (e instanceof Error ? e.message : String(e)),
      );
    } finally {
      clearTimeout(timer);
    }
  }
  return { settled, failed, pending };
}
