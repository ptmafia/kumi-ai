// 命令跨实例（spec §4 Phase 10）：steer / followUp / nextRun / cancelQueued / cancel 五种运行命令。
//
// 单实例时这些都是内存操作（harnessRunLanes 里拿 lane 直接调）。多实例部署下，收到 HTTP 请求的实例
// 未必是驱动这次运行的实例——于是命令先落进 run_commands 表，驱动实例在运行期间每 COMMAND_POLL_MS
// 拉一次、执行、写 handledAt / result。本实例有 lane 时仍走快路径直接执行，同时写一条已处理的行留痕。
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { RunCommands, type RunCommandRow } from "../db/entities.ts";
import { ApiError, id as newId, now, type Context } from "../store";
import { interpolate, msg, type Params } from "../../shared/i18n/index.ts";
import { emit } from "../runtime";
import { abortRunCascade, harnessCancelReasons, type RunLane } from "./concurrency";

export type SteerMode = "steer" | "followUp" | "nextRun";
export type RunCommand =
  /** by：发这条命令的人（跨实例时从命令行带过来）；nextRun 接力的新一轮以他的身份运行 */
  | { kind: "steer"; input: string; mode: SteerMode; by?: string }
  | { kind: "cancel" }
  | { kind: "cancelQueued"; entryId: string };
export type CommandResult =
  | { ok: true; entryId?: string; kind?: string }
  | { ok: false; error: string; source?: string; params?: Params };

/** 失败结果：error 是插值后的中文（留痕、日志）；source + params 留给接口按请求语言翻译（fail(409, source, params)） */
const failed = (source: string, params?: Params): CommandResult => ({ ok: false, error: interpolate(source, params), source, ...(params ? { params } : {}) });

let commandPollMs = Math.max(20, Number(process.env.COMMAND_POLL_MS) || 500);
export function _setCommandPollMsForTests(ms: number | undefined) {
  commandPollMs = ms === undefined ? Math.max(20, Number(process.env.COMMAND_POLL_MS) || 500) : Math.max(5, ms);
}
/** API 侧写下远端命令后最多等多久拿结果（拿不到就返回 queued:true，前端按"已排队"处理）。 */
export const COMMAND_WAIT_MS = Math.max(0, Number(process.env.COMMAND_WAIT_MS) || 2000);

/** 写一条待处理命令，返回行 id。 */
export async function enqueueRunCommand(ctx: Context, runId: string, cmd: RunCommand): Promise<string> {
  const cid = newId("cmd");
  await repo(RunCommands).insert({
    id: cid,
    workspaceId: ctx.workspaceId,
    runId,
    kind: cmd.kind,
    payload: JSON.stringify({ ...cmd, userId: ctx.userId }),
    createdAt: now(),
    handledAt: null,
    result: null,
  });
  return cid;
}

/** 快路径留痕：本实例直接执行过的命令也写一条已处理的行。失败静默（留痕不影响命令本身）。 */
export async function recordHandledCommand(ctx: Context, runId: string, cmd: RunCommand, result: CommandResult): Promise<void> {
  try {
    await repo(RunCommands).insert({
      id: newId("cmd"),
      workspaceId: ctx.workspaceId,
      runId,
      kind: cmd.kind,
      payload: JSON.stringify({ ...cmd, userId: ctx.userId }),
      createdAt: now(),
      handledAt: now(),
      result: JSON.stringify(result),
    });
  } catch (e) {
    console.warn("[commands] 命令留痕失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

/** 等一条远端命令被驱动实例处理；超时返回 undefined。 */
export async function waitForCommandResult(commandId: string, timeoutMs = COMMAND_WAIT_MS): Promise<CommandResult | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await repo(RunCommands).findOneBy({ id: commandId });
    if (row?.handledAt && row.result) {
      try {
        return JSON.parse(row.result) as CommandResult;
      } catch {
        return failed(msg("命令结果无法解析"));
      }
    }
    if (Date.now() >= deadline) return undefined;
    await new Promise((r) => setTimeout(r, Math.min(commandPollMs, 100)));
  }
}

/** 在 lane 上执行一条命令（快路径与轮询共用）。不抛错：失败落在返回值里。 */
/**
 * nextRun 排队项 → 排它的人（用户 id）。本次运行结束后接力新一轮时以这个人的身份运行（他的权限、审计记他），
 * 而不是原运行的发起人（server/engine/wiring.ts 的接力）。只在驱动实例的进程里：接力也在驱动实例做。
 */
export const nextRunQueuers = new Map<string, string>();

export async function applyRunCommand(ctx: Context, runId: string, lane: RunLane, cmd: RunCommand): Promise<CommandResult> {
  try {
    switch (cmd.kind) {
      case "cancel":
        // 与 cancelKumiRun 同一套：先记原因，再级联中止（lane 已在则立即生效）
        if (!harnessCancelReasons.has(runId)) harnessCancelReasons.set(runId, "用户停止了运行");
        abortRunCascade(runId);
        return { ok: true };
      case "steer": {
        const result =
          cmd.mode === "followUp"
            ? await lane.followUp(cmd.input)
            : cmd.mode === "nextRun"
              ? await lane.nextRun(cmd.input)
              : await lane.steer(cmd.input);
        if (!result.ok) return failed(msg("插话失败：{error}"), { error: result.error._tag });
        if (cmd.mode === "nextRun") nextRunQueuers.set(result.value.entryId, cmd.by ?? ctx.userId);
        emit(ctx, runId, "steered", { mode: cmd.mode, input: cmd.input, entryId: result.value.entryId });
        // 运行在等提问卡：发起人在输入框里说的话就是回答，收掉卡片让运行接着走、读到这条（复测 P1-2：之前要先点「跳过」）
        if (cmd.mode !== "nextRun") {
          const by = cmd.by ?? ctx.userId;
          const { runInitiator } = await import("./approval");
          const initiator = await runInitiator(ctx.workspaceId, runId).catch(() => null);
          if (!initiator || initiator === by) {
            const { replyToPendingQuestions } = await import("./cards/ask-user");
            await replyToPendingQuestions({ ...ctx, userId: by }, runId, cmd.input).catch((e) => console.warn("[commands] 收掉提问卡失败：" + (e instanceof Error ? e.message : String(e))));
          }
        }
        return { ok: true, entryId: result.value.entryId };
      }
      case "cancelQueued": {
        const result = await lane.cancelQueued(cmd.entryId);
        if (!result.ok) return failed(msg("取消排队项失败：{error}"), { error: result.error._tag });
        return { ok: true, kind: result.value.kind };
      }
    }
  } catch (e) {
    if (e instanceof ApiError) return failed(e.source, e.params);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function parseCommand(row: RunCommandRow): RunCommand | undefined {
  let p: any;
  try {
    p = JSON.parse(row.payload);
  } catch {
    return undefined;
  }
  if (row.kind === "cancel") return { kind: "cancel" };
  if (row.kind === "steer" && typeof p?.input === "string")
    return { kind: "steer", input: p.input, mode: p.mode === "followUp" || p.mode === "nextRun" ? p.mode : "steer", ...(typeof p.userId === "string" ? { by: p.userId } : {}) };
  if (row.kind === "cancelQueued" && typeof p?.entryId === "string") return { kind: "cancelQueued", entryId: p.entryId };
  return undefined;
}

/**
 * 驱动实例在运行期间轮询这次运行的未处理命令并执行。返回 stop()；stop 会等正在处理的那一批结束。
 * 每一批按 createdAt 顺序执行；行先被"认领"（条件更新 handledAt IS NULL → 现在），两个实例同时
 * 驱动同一运行的异常情况下也不会重复执行。
 */
export function pollRunCommands(ctx: Context, runId: string, lane: RunLane): () => Promise<void> {
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  const tick = async () => {
    if (stopped) return;
    let rows: RunCommandRow[];
    try {
      rows = await repo(RunCommands).find({ where: { runId, handledAt: IsNull() }, order: { createdAt: "ASC" } });
    } catch {
      return;
    }
    for (const row of rows) {
      if (stopped) return;
      const claimed = await repo(RunCommands)
        .update({ id: row.id, handledAt: IsNull() }, { handledAt: now() })
        .catch(() => ({ affected: 0 }));
      if (!claimed.affected) continue;
      const cmd = parseCommand(row);
      const result: CommandResult = cmd ? await applyRunCommand(ctx, runId, lane, cmd) : failed(msg("无法识别的命令：{kind}"), { kind: row.kind });
      await repo(RunCommands).update({ id: row.id }, { result: JSON.stringify(result) }).catch(() => undefined);
    }
  };
  const timer = setInterval(() => {
    inFlight = inFlight.then(tick).catch(() => undefined);
  }, commandPollMs);
  timer.unref();
  // 立刻跑一次：lane 建好之前到达的命令不用等一个周期
  inFlight = tick().catch(() => undefined);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await inFlight;
  };
}
