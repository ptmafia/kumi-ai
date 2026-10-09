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
import { In, LessThan, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Events, InterruptedEffects, Runs, Sessions } from "../db/entities.ts";
import { resource, transaction, now, sha, type Context } from "../store";
import { emit, eventsFlushed } from "../runtime";
import { createHarness } from "./harness";
import { argsHashOf } from "./approval";
import { staticToolIdempotency } from "./tools";
import type { AgentConfig, Resource } from "../../shared/types";
import { INSTANCE_ID, INSTANCE_STALE_MS } from "./instance";

/** 仅供测试注入故障的钩子；生产代码从不设置。 */
export const recoveryTestHooks: { afterAbort?: () => void | Promise<void> } = {};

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
  /** abort 时仍排在陈旧运行队列里、因此没有送达的 steer/followUp 条数。 */
  droppedQueued: number;
};

const RUNNING_STATUSES = ["running", "awaiting_approval"];
/** 等审批时服务退出的动作：一定没有执行（审批钩子挡在 publishToolIntent 之前），
 * 落为 expired 并写明原因，而不是 unknown。 */
const NOT_EXECUTED_REASON = "服务重启，审批已失效，工具未执行";

/** 启动收尾与懒收尾共用同一次落定：同一个会话同时只跑一个 settle。 */
const inflight = new Map<string, Promise<SettleResult>>();

const keyOf = (ctx: Context, sessionId: string) => `${ctx.workspaceId}:${sessionId}`;

/**
 * 等这个会话正在进行的收尾（如果有）结束，最多等 timeoutMs。
 *
 * 必须在建 harness **之前**调用：lane 状态是每个 harness 各自的内存快照。收尾
 * 用的是另一个 harness 的 lane，它落定之后，此前建好的 harness 仍以为那个操作
 * 在跑——拿它去 accept 会 LaneBusy，拿它去 abort 会撞 SessionInvariantError
 * （"missing persisted arguments"）。收尾结束后再建的 harness 读到的才是新状态。
 * 收尾本身失败不算在这里（返回 "done"），调用方随后 inspect 会发现操作仍在、
 * 自己再收尾一次。
 */
export async function awaitInflightSettle(
  ctx: Context,
  sessionId: string,
  timeoutMs: number,
): Promise<"none" | "done" | "timeout"> {
  const existing = inflight.get(keyOf(ctx, sessionId));
  if (!existing) return "none";
  return withTimeout(existing.then(() => "done" as const, () => "done" as const), timeoutMs);
}

/** 限时等待：超时返回 "timeout"，被等的 Promise 本身不受影响、继续在后台跑。 */
export async function withTimeout<T>(p: Promise<T>, timeoutMs: number): Promise<T | "timeout"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<"timeout">((r) => {
        timer = setTimeout(() => r("timeout"), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把某个会话 lane 上的陈旧操作用 abort 落定，并把结果写回数据库。
 *
 * `lane` 可选：driveKumiRun 已经建好了带真实工具的 lane，直接复用（abort 路径
 * 用不到工具，复用只是省一次 createHarness）；启动收尾没有 lane，这里用空工具
 * 列表自建。
 *
 * 不传 lane 时，同一会话的并发调用共用进行中的那一次。传了 lane 时**不能**共用：
 * 共用的那次落定的是别的 harness 的 lane，调用方手里这条 lane 的快照仍是旧的
 * （见 awaitInflightSettle）。调用方应先 awaitInflightSettle 再建 harness；如果
 * 走到这里仍有进行中的收尾，说明顺序被破坏了，直接报错而不是拿旧快照去 abort。
 */
export function settleStaleOperation(
  ctx: Context,
  sessionId: string,
  agent: Resource<AgentConfig>,
  lane?: AgentLane,
): Promise<SettleResult> {
  const key = keyOf(ctx, sessionId);
  const existing = inflight.get(key);
  if (existing && !lane) return existing;
  if (existing)
    return Promise.reject(
      new Error("这个会话的上一次运行正在收尾，请稍后重试"),
    );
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
  let droppedQueued = 0;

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
    // 标签来自陈旧运行自己的 tool_started 事件（events.ts 记的是人类可读名）；
    // 同进程内这些事件可能还在排队，先等它们落库。
    await fillLabels(staleRunId, interrupted);
    // 中断记录必须在 abort **之前**单独落库：abort 一旦提交，lane 就空闲了，之后
    // 进程若在下面的状态更新之前死掉，下一次收尾看不到陈旧操作、interrupted 为空，
    // 记录就永远补不回来，同参数重调也就不会被守卫拦下。先写再 abort：abort 失败时
    // 操作仍是陈旧的，下次收尾会再算出同样的行——id 由 staleRunId + toolCallId 决定，
    // effectRowsToInsert 滤掉已存在的，不会重复。
    const effects = await effectRowsToInsert(ctx, sessionId, interrupted);
    if (effects.length)
      await transaction(async () => {
        await repo(InterruptedEffects).insert(effects);
      });
    const aborted = await lane.abort(BACKGROUND_CONTEXT);
    // NoActiveOperation：inspect 与 abort 之间别人已经落定了它，结果一样。
    if (!aborted.ok && aborted.error._tag !== "NoActiveOperation")
      throw new Error(`落定陈旧操作失败：${aborted.error._tag}`);
    // 仅供测试：模拟"abort 已提交、进程在后续写库之前死掉"。
    await recoveryTestHooks.afterAbort?.();
    if (aborted.ok) {
      // lane 此刻空闲（abort 已落定），在下一次 prompt 之前给模型留一条说明。
      await appendRetryNotice(lane, sessionId, interrupted);
      droppedQueued = aborted.value.steer.length + aborted.value.followUp.length;
      if (droppedQueued)
        console.warn(
          `[recovery] 会话 ${sessionId} 的陈旧运行 ${staleRunId} 被中止时还有 ` +
            `${droppedQueued} 条插话排队未送达，已丢弃`,
        );
    }
    settled = true;
  }

  const runRow = staleRunId
    ? await repo(Runs).findOne({
        where: { id: staleRunId, workspaceId: ctx.workspaceId },
        select: { id: true, status: true },
      })
    : null;

  if (runRow) {
    // 只在等审批的调用：懒收尾时还是 awaiting_approval；经过启动清理的已经是
    // expired（原因 NOT_EXECUTED_REASON）。两者都确定没有执行。
    const notExecuted = await repo(Actions).find({
      where: [
        { runId: runRow.id, status: "awaiting_approval" },
        { runId: runRow.id, status: "expired", reason: NOT_EXECUTED_REASON },
      ],
      select: { name: true },
    });
    const error = describeInterruption(
      interrupted,
      notExecuted.map((a) => a.name),
      droppedQueued,
    );
    // 与启动清理同一套语义：运行 → interrupted；等审批的动作 → expired（未执行），
    // 已批准/执行中的动作 → unknown（可能已经生效）。
    await transaction(async () => {
      await repo(Runs).update(
        { id: runRow.id, status: In(RUNNING_STATUSES) },
        { status: "interrupted", finishedAt: now() },
      );
      // 只改写仍处于 interrupted 的行：陈旧运行若已被别处写成终态，不覆盖它。
      await repo(Runs).update({ id: runRow.id, status: "interrupted" }, { error });
      await repo(Actions).update(
        { runId: runRow.id, status: "awaiting_approval" },
        { status: "expired", reason: NOT_EXECUTED_REASON, updatedAt: now() },
      );
      await repo(Actions).update(
        { runId: runRow.id, status: In(["approved", "executing"]) },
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
      notExecuted: notExecuted.map((a) => a.name),
      droppedQueued,
      message: error,
    });
    await eventsFlushed(runRow.id);
  } else {
    await repo(Sessions).update(
      { id: sessionId, workspaceId: ctx.workspaceId },
      { needsResume: false },
    );
  }

  return { settled, staleRunId, interrupted, droppedQueued };
}

/** 从陈旧运行的 tool_started 事件补上人类可读标签（没有事件时保持工具名）。 */
async function fillLabels(staleRunId: string, interrupted: InterruptedTool[]) {
  if (!interrupted.length) return;
  await eventsFlushed(staleRunId);
  const started = await repo(Events).find({
    where: { runId: staleRunId, type: "tool_started" },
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
}

/** 需要留作守卫依据的中断调用：明确幂等的内置工具（load_skill、search_memory、
 * 记忆写入工具等）重调无害，不记；tool_* / mcp_* 这里不知道配置与 annotations，一律
 * 记下，由调用时的 before_tool 守卫按编译出的 tc.idempotent 决定是否拦。 */
function guardedInterruptions(interrupted: InterruptedTool[]): InterruptedTool[] {
  return interrupted.filter((t) => staticToolIdempotency(t.toolName) !== true);
}

/**
 * 在 tx() 之外先算好要插入的 interrupted_effects 行（tx 体内只能有数据库调用）。
 * id 由陈旧 runId + toolCallId 决定：同一次中断即便被收尾两次也只记一行——已存在
 * 的行这里先滤掉，不靠主键冲突兜底。
 */
async function effectRowsToInsert(
  ctx: Context,
  sessionId: string,
  interrupted: InterruptedTool[],
) {
  const at = now();
  const rows = guardedInterruptions(interrupted).map((t) => ({
    id: "ie_" + sha(t.staleRunId + ":" + t.toolCallId).slice(0, 40),
    workspaceId: ctx.workspaceId,
    sessionId,
    staleRunId: t.staleRunId,
    toolCallId: t.toolCallId,
    tool: t.toolName,
    label: t.label ?? null,
    argsHash: argsHashOf(t.args),
    args: JSON.stringify(t.args ?? {}),
    createdAt: at,
    announcedRunId: null,
    acknowledgedAt: null,
  }));
  if (!rows.length) return rows;
  const existing = await repo(InterruptedEffects).find({
    where: { id: In(rows.map((r) => r.id)) },
    select: { id: true },
  });
  const seen = new Set(existing.map((r) => r.id));
  return rows.filter((r) => !seen.has(r.id));
}

/**
 * 给模型留一条说明（限制 A 的 A-2）：abort 落定后 lane 空闲，`lane.appendMessage`
 * 在空闲时直接提交（pi-agent-core lane.js:1487-1520，state.operation === null 分支）。
 * 用 role:"custom"、display:false 的消息：Core 的 convertToLlm（harness/messages.js
 * :57-73）把它转成一条 user 消息送给模型；会话详情接口与事件映射按 display:false
 * 不展示它。框架合成的中断结果只说"外部结果未知"，这里明确告诉模型不要自动重试。
 *
 * 尽力而为：写不进去只记日志，不影响收尾本身——before_tool 守卫才是真正的防线。
 */
async function appendRetryNotice(
  lane: AgentLane,
  sessionId: string,
  interrupted: InterruptedTool[],
) {
  const guarded = guardedInterruptions(interrupted);
  if (!guarded.length) return;
  // label 此时还没从事件里补上，用工具名（模型认识的正是工具名）。
  const names = [...new Set(guarded.map((t) => t.toolName))].map((x) => `「${x}」`).join("、");
  // 措辞是有条件的：tool_* / mcp_* 在这里还分不出是否幂等（调用时才判定），
  // 列出的工具里可能有只读的。
  const text =
    `[系统说明] 上一次运行在执行工具${names}时服务中断，结果未知（可能已经生效，也可能没有）。` +
    "如需再次执行其中有副作用的操作，先向用户说明情况并征得确认，不要自动重试。";
  try {
    await lane.appendMessage(
      {
        role: "custom",
        customType: RETRY_NOTICE_TYPE,
        content: text,
        display: false,
        timestamp: Date.now(),
      },
      BACKGROUND_CONTEXT,
    );
  } catch (e) {
    console.warn(
      `[recovery] 会话 ${sessionId} 追加中断说明失败（守卫仍然生效）：` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

/** 中断说明消息的 customType（便于在 JSONL 里辨认）。是否展示只看 display:false，
 * 见 server/api.ts 的 jsonlMessages 与 server/engine/events.ts 的 entry_added。 */
export const RETRY_NOTICE_TYPE = "kumi.interrupted_notice";

/**
 * 新运行开始时调用（driveKumiRun，陈旧操作落定之后）：把这个会话里还没向任何
 * 运行补发过的中断记录认领到 runId 名下，并在 runId 上发一条 interrupted_effects。
 *
 * 为什么要补发：收尾时的 interrupted_effects 挂在陈旧 runId 上，而前端只跟随当前
 * 运行的事件流——启动收尾时甚至还没有新运行。用 announcedRunId 认领保证每条记录
 * 只在崩溃后的第一次运行上提示一次（启动收尾与懒收尾两条路径都覆盖）。
 */
export async function announceInterruptedEffects(
  ctx: Context,
  sessionId: string,
  runId: string,
): Promise<void> {
  const claimed = await repo(InterruptedEffects).update(
    { workspaceId: ctx.workspaceId, sessionId, announcedRunId: IsNull() },
    { announcedRunId: runId },
  );
  if (!claimed.affected) return;
  const rows = await repo(InterruptedEffects).find({
    where: { workspaceId: ctx.workspaceId, sessionId, announcedRunId: runId },
    select: { tool: true, label: true, toolCallId: true, staleRunId: true, createdAt: true },
    order: { createdAt: "ASC" },
  });
  if (!rows.length) return;
  const labels = [...new Set(rows.map((r) => r.label ?? r.tool))].map((x) => `「${x}」`).join("、");
  emit(ctx, runId, "interrupted_effects", {
    staleRunId: rows[0].staleRunId,
    interrupted: rows.map((r) => ({
      toolName: r.tool,
      label: r.label ?? r.tool,
      toolCallId: r.toolCallId,
    })),
    notExecuted: [],
    droppedQueued: 0,
    message:
      `上次运行执行${labels}时服务中断，结果未知。` +
      "如再次以同样的参数调用其中有副作用的工具，会先请你确认。",
  });
}

function describeInterruption(
  interrupted: InterruptedTool[],
  notExecuted: string[],
  droppedQueued: number,
): string {
  const names = (xs: string[]) => [...new Set(xs)].map((x) => `「${x}」`).join("、");
  const parts: string[] = [];
  if (interrupted.length)
    parts.push(
      `服务在上次运行执行工具${names(interrupted.map((t) => t.label ?? t.toolName))}期间退出，` +
        "这些调用的结果未知，系统不会自动重试；请先核实它们是否已经生效。",
    );
  if (notExecuted.length)
    parts.push(
      `${interrupted.length ? "另有" : "服务在上次运行"}等待审批的${names(notExecuted)}` +
        `${interrupted.length ? "" : "时退出；"}尚未执行，审批已失效。`,
    );
  if (!parts.length)
    parts.push("服务在上次运行期间退出；运行已中止，外部动作不会自动重试，请核实执行记录。");
  if (droppedQueued)
    parts.push(`运行中止时还有 ${droppedQueued} 条插话消息没有送达，如仍需要请重新发送。`);
  return parts.join("");
}

/** driveKumiRun 等一次收尾的上限（与运行自身的 timeoutSeconds 取小者）。超过
 * 就让这次运行失败、保留 needsResume，下一条消息再试。 */
export const SETTLE_WAIT_MS = Number(process.env.SETTLE_WAIT_MS) || 30_000;

/** 启动收尾的时间预算，可用环境变量覆盖。 */
export const STARTUP_SETTLE_BUDGET_MS = Number(process.env.STARTUP_SETTLE_BUDGET_MS) || 10_000;

/**
 * 服务启动时调用（server/index.ts，在 server.listen 之前）：
 *   1. 先**查出**处于 running / awaiting_approval 的运行所在的会话，标 needsResume；
 *   2. 这些运行 → interrupted，清 activeRun；等审批的动作 → expired（一定未执行，
 *      原因写明），已批准/执行中的动作 → unknown（可能已经生效）；
 *   3. 在时间预算内逐个 settleStaleOperation，逐会话 try/catch——一个坏 JSONL
 *      不能挡住启动。预算内没处理完或失败的会话保留 needsResume，下次发消息时
 *      由 driveKumiRun 懒收尾。
 */
/**
 * 把一批在途运行落为 interrupted：会话标 needsResume、运行写终态、等审批的动作 expired、已批准 / 执行中的
 * 动作 unknown、只释放这些运行占着的会话锁（终审 I1：不能按"activeRun 不在快照里"释放——别的实例刚开始的
 * 运行、nav: 导航锁都会被错放）。启动收尾与活实例的周期回收（server/engine/instance.ts）共用。
 * 返回真正被改成 interrupted 的行数（条件更新，别的实例同时回收也不会重复）。
 */
export async function interruptRuns(runIds: string[], sessionIds: string[], error: string, opts: { staleBefore?: number } = {}): Promise<number> {
  if (!runIds.length) return 0;
  let changed = 0;
  await transaction(async () => {
    // 逐行条件更新：只有真正把它从「运行中」改成 interrupted 的那一方补发 run_finished（多个实例同时回收也不重复）
    const live = await repo(Runs).find({ where: { id: In(runIds), status: In(RUNNING_STATUSES) }, select: { id: true, workspaceId: true, sessionId: true } });
    const done: { id: string; sessionId: string }[] = [];
    for (const x of live) {
      // 回收时再核对一次心跳仍然过期：查询与更新之间驱动实例可能刚续上心跳（终审 M9）
      const r = await repo(Runs).update(
        { id: x.id, status: In(RUNNING_STATUSES), ...(opts.staleBefore ? { heartbeatAt: LessThan(opts.staleBefore) } : {}) },
        { status: "interrupted", error, finishedAt: now() },
      );
      if (!r.affected) continue;
      changed++;
      done.push({ id: x.id, sessionId: x.sessionId });
      await repo(Events).insert({
        workspaceId: x.workspaceId,
        runId: x.id,
        type: "run_finished",
        data: JSON.stringify({ status: "interrupted", error, inputTokens: 0, outputTokens: 0, toolCalls: 0 }),
        createdAt: now(),
      });
    }
    // 回收（带 staleBefore）只处理真正被改成 interrupted 的运行：驱动实例刚续上心跳的那些，审批、会话锁、会话状态都不能动
    const ids = opts.staleBefore ? done.map((d) => d.id) : runIds;
    const sessions = opts.staleBefore ? [...new Set(done.map((d) => d.sessionId))] : sessionIds;
    if (sessions.length) await repo(Sessions).update({ id: In(sessions) }, { needsResume: true });
    if (!ids.length) return;
    await repo(Actions).update(
      { runId: In(ids), status: "awaiting_approval" },
      { status: "expired", reason: NOT_EXECUTED_REASON, updatedAt: now() },
    );
    await repo(Actions).update(
      { runId: In(ids), status: In(["executing", "approved"]) },
      { status: "unknown", updatedAt: now() },
    );
    // 中断也是结束：写 lastFinishedAt，没看过的人会看到未读
    await repo(Sessions).update({ activeRun: In(ids) }, { activeRun: null, lastFinishedAt: now() });
  });
  return changed;
}

export async function settleInterruptedRunsAtStartup(
  opts: { budgetMs?: number } = {},
): Promise<{ settled: number; failed: number; pending: number }> {
  const budgetMs = opts.budgetMs ?? STARTUP_SETTLE_BUDGET_MS;
  // Phase 10 实例识别：只收本实例上次没跑完的、遗留没有 instanceId 的、以及别的实例心跳过期的运行。
  // 别的实例心跳新鲜的运行是活的，不能碰（它们的 activeRun / 审批都还有人管）。
  const staleBefore = now() - INSTANCE_STALE_MS;
  const inFlight = await repo(Runs).find({
    where: { status: In(RUNNING_STATUSES) },
    select: { id: true, workspaceId: true, sessionId: true, instanceId: true, heartbeatAt: true },
  });
  const running = inFlight.filter(
    (r) => !r.instanceId || r.instanceId === INSTANCE_ID || r.heartbeatAt == null || Number(r.heartbeatAt) < staleBefore,
  );
  const runIds = running.map((r) => r.id);
  const sessionIds = [...new Set(running.map((r) => r.sessionId))];
  await interruptRuns(runIds, sessionIds, "服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。");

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
    try {
      const agent = (await resource(ctx, s.agentId, "agent")) as Resource<AgentConfig>;
      const outcome = await withTimeout(settleStaleOperation(ctx, s.id, agent), left);
      // 超时的那一次仍在后台继续（登记在 inflight 里，懒收尾会复用它）。
      if (outcome === "timeout") pending++;
      else settled++;
    } catch (e) {
      failed++;
      console.warn(
        `[recovery] 启动收尾会话 ${s.id} 失败，留待下次发消息时再处理：` +
          (e instanceof Error ? e.message : String(e)),
      );
    }
  }
  return { settled, failed, pending };
}
