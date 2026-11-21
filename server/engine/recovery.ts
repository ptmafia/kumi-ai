// 崩溃 / 重启后的运行恢复（迁移计划 §5.3 恢复批 V1 / V2）。
//
// pi-durable 的会话是持久的：进程被杀之后，运行停在记录里（生成、工具意图、等审批的 beforeTool 都有检查点）。恢复不再「落定成
// interrupted」，而是先拿到会话所有权，再 harness.resume() 接着跑（resumeDurableRuns → wiring.ts resumeKumiRun → kumi-run.ts
// driveDurableRun({ resume: true })）：
//   - 运行中被杀：生成任务重发请求，接着把这次运行跑完；
//   - 等审批时被杀：审批卡（actions 行）保持 awaiting_approval，重开后 beforeTool 重跑、按 api.memo 定下的同一个动作号接着等；
//     服务停着时有人点了批准，重开就直接放行，工具只执行一次；
//   - 非幂等工具执行中被杀：pi-durable 不重跑它，模型拿到 interrupted 结果；这里补记「结果未知」与中断记录（同参数重调先问人）。
// 只保留「所有者失联」的接管与提示：别的实例心跳过期的运行由活着的实例接管（instance.ts reclaimStaleRuns → takeOverStaleRuns），
// 会话里提示一句「已由另一个实例接着运行」。拿不到发起人身份（成员已移出）、会话已删等接不上的，才落 interrupted，
// 并中止 durable 会话里剩下的任务（不执行、不再发请求）。
//
import { inflateRows } from "../blobs/payload.ts";
import { In, LessThan } from "typeorm";
import { afterTx, repo } from "../db/data-source.ts";
import { signalRun } from "./run-signal.ts";
import { Actions, Events, InterruptedEffects, Runs, Sessions } from "../db/entities.ts";
import { transaction, now, sha, type Context } from "../store";
import { emit } from "../runtime";
import { argsHashOf } from "./approval";
import { staticToolIdempotency } from "./tools";
import { INSTANCE_ID, INSTANCE_STALE_MS } from "./instance";
import { ApiKeys, Memberships, SessionMeta } from "../db/entities.ts";
import { ROLE_RANK } from "../store";

export type InterruptedTool = {
  toolName: string;
  label?: string;
  args: unknown;
  toolCallId: string;
  staleRunId: string;
};
const RUNNING_STATUSES = ["running", "awaiting_approval"];
/** 等审批时服务退出的动作：一定没有执行（审批钩子挡在 publishToolIntent 之前），
 * 落为 expired 并写明原因，而不是 unknown。 */
const NOT_EXECUTED_REASON = "服务重启，审批已失效，工具未执行";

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
 * 把一批接不上的在途运行落为 interrupted：运行写终态、等审批的动作 expired、已批准 / 执行中的
 * 动作 unknown、只释放这些运行占着的会话锁（终审 I1：不能按"activeRun 不在快照里"释放——别的实例刚开始的
 * 运行、nav: 导航锁都会被错放）。启动收尾与活实例的周期回收（server/engine/instance.ts）共用。
 * 返回真正被改成 interrupted 的行数（条件更新，别的实例同时回收也不会重复）。
 */
export async function interruptRuns(runIds: string[], error: string, opts: { staleBefore?: number } = {}): Promise<number> {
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
      // 事务落定后唤醒本进程里跟随这次运行的 SSE（engine/run-signal.ts），不等下一次轮询
      afterTx(() => signalRun(x.id));
    }
    // 回收（带 staleBefore）只处理真正被改成 interrupted 的运行：驱动实例刚续上心跳的那些，审批、会话锁、会话状态都不能动
    const ids = opts.staleBefore ? done.map((d) => d.id) : runIds;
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

/** 启动接管的结果：立即处理的个数，以及要观察一个心跳周期的那部分（observed 结束时给出它们的结果） */
export type StartupSettle = {
  resumed: number;
  interrupted: number;
  /** 本 id 名下心跳新鲜、但不是本进程驱动的运行：先观察，心跳停了才接管 */
  observing: number;
  /** 一开始就确定是同 id 另一个活进程在驱动、不接管的运行数 */
  conflicts: number;
  observed: Promise<{ resumed: number; interrupted: number; conflicts: number }>;
};

/**
 * 服务启动时调用（server/index.ts，在服务就绪之前）：本实例上次没跑完的、没有实例号的、以及别的实例心跳过期的在途运行，
 * 先拿会话所有权再 resume 接着跑（resumeDurableRuns）；接不上的落 interrupted（interruptRuns）。别的实例心跳新鲜的运行是活的，不碰。
 *
 * 本 id 名下心跳还新鲜的运行（稳定性审查 I4）：可能是上一代进程刚被杀（要尽快接着跑），也可能是 INSTANCE_ID 误配、另一个活进程
 * 正在跑（不能抢）。分开处理：
 *   - 本进程自己驱动过的（同进程里的重启模拟）、会话租约已释放 / 过期的（上一代优雅停机交接了）、最后一次心跳已经超过
 *     「一个心跳间隔 + 余量」的（心跳停了）：立即接管；
 *   - 心跳或会话租约是在本进程启动之后才更新的：一定是另一个活进程，不接管，立即告警并计入 kumi_instance_id_conflicts_total；
 *   - 其余的异步观察到「最后一次心跳 + 一个心跳间隔 + 余量」：心跳前进了 = 另一个活进程（告警、不接管），没动 = 上一代已退出（接管）。
 *     观察不阻塞服务就绪，结果在 observed 里。
 */
export async function settleInterruptedRunsAtStartup(): Promise<StartupSettle> {
  const { HEARTBEAT_MS, STARTUP_OBSERVE_GRACE_MS, SESSION_LEASE_MS, drivenByThisProcess, instanceProcessStartedAt, reportInstanceIdConflict, trackStartupObservation } = await import("./instance");
  const { SessionOwners } = await import("../db/entities.ts");
  const t0 = now();
  const staleBefore = t0 - INSTANCE_STALE_MS;
  const startedAt = instanceProcessStartedAt();
  const inFlight = await repo(Runs).find({
    where: { status: In(RUNNING_STATUSES) },
    select: { id: true, workspaceId: true, sessionId: true, instanceId: true, heartbeatAt: true, lane: true, parentRunId: true },
  });
  const ownFresh = inFlight.filter((r) => r.instanceId === INSTANCE_ID && r.heartbeatAt != null && Number(r.heartbeatAt) >= staleBefore && !drivenByThisProcess(r.id));
  const leases = new Map<string, { ownerInstance: string; leaseUntil: number }>();
  if (ownFresh.length) {
    const rows = await repo(SessionOwners).find({ where: { sessionId: In([...new Set(ownFresh.map((r) => r.sessionId))]) }, select: { sessionId: true, ownerInstance: true, leaseUntil: true } });
    for (const o of rows) leases.set(o.sessionId, { ownerInstance: o.ownerInstance, leaseUntil: Number(o.leaseUntil) });
  }
  const eligible: typeof inFlight = [];
  const watch: { run: (typeof inFlight)[number]; heartbeatAt: number; leaseUntil: number }[] = [];
  let conflicts = 0;
  for (const r of inFlight) {
    const hb = r.heartbeatAt == null ? null : Number(r.heartbeatAt);
    if (!r.instanceId || hb == null || hb < staleBefore) {
      eligible.push(r);
      continue;
    }
    if (r.instanceId !== INSTANCE_ID) continue; // 别的实例心跳新鲜：它活着
    if (drivenByThisProcess(r.id)) {
      eligible.push(r);
      continue;
    }
    // 最后一次心跳已经超过一个心跳间隔 + 余量：写它的进程不在跳了
    if (hb + HEARTBEAT_MS + STARTUP_OBSERVE_GRACE_MS <= t0) {
      eligible.push(r);
      continue;
    }
    const lease = leases.get(r.sessionId);
    const leaseHeld = !!lease && lease.ownerInstance === INSTANCE_ID && lease.leaseUntil > t0;
    if (hb > startedAt || (leaseHeld && lease!.leaseUntil > startedAt + SESSION_LEASE_MS + 1000)) {
      conflicts++;
      continue;
    }
    // 会话租约已释放 / 过期：上一代优雅停机时交接了（或会话不在 durable 宿主里），直接接
    if (!leaseHeld) eligible.push(r);
    else watch.push({ run: r, heartbeatAt: hb, leaseUntil: lease!.leaseUntil });
  }
  if (conflicts) reportInstanceIdConflict("startup", `${conflicts} 个运行`);
  const { resumed, interrupted } = await resumeAndSettle(eligible);
  let observed: StartupSettle["observed"] = Promise.resolve({ resumed: 0, interrupted: 0, conflicts: 0 });
  if (watch.length) {
    const until = Math.max(...watch.map((w) => w.heartbeatAt)) + HEARTBEAT_MS + STARTUP_OBSERVE_GRACE_MS;
    observed = new Promise<void>((r) => setTimeout(r, Math.max(0, until - now()))).then(() => settleObservedRuns(watch));
    trackStartupObservation(observed);
  }
  return { resumed, interrupted, observing: watch.length, conflicts, observed };
}

async function resumeAndSettle(rows: InFlightRun[], opts: { staleBefore?: number } = {}): Promise<{ resumed: number; interrupted: number }> {
  const { rest, resumed } = await resumeDurableRuns(rows, "restart", opts);
  const interrupted = await interruptRuns(rest.map((r) => r.id), "服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。", opts);
  return { resumed, interrupted };
}

/** 观察期满：心跳 / 会话租约都没前进的接管（条件更新：只认观察时的那次心跳），前进了的是同 id 另一个活进程，告警、不动 */
async function settleObservedRuns(watch: { run: InFlightRun; heartbeatAt: number; leaseUntil: number }[]): Promise<{ resumed: number; interrupted: number; conflicts: number }> {
  const { reportInstanceIdConflict } = await import("./instance");
  const { SessionOwners } = await import("../db/entities.ts");
  try {
    const all = await repo(Runs).find({ where: { id: In(watch.map((w) => w.run.id)) }, select: { id: true, heartbeatAt: true, status: true, instanceId: true } });
    const rows = all.filter((r) => (RUNNING_STATUSES as readonly string[]).includes(r.status) && r.instanceId === INSTANCE_ID);
    const hbNow = new Map(rows.map((r) => [r.id, Number(r.heartbeatAt ?? 0)] as const));
    // 观察期内被落定（跑完 / 失败）的：本进程没有驱动它，上一代真死了也不可能落定它——是另一个活着的同号进程跑完的，同样算冲突。
    // 用户在观察期内取消的（cancelled）不算：可能是本进程的接口直接落定的（稳定性 C4 复测：运行比观察期短时漏报）
    const settledByOther = new Set(all.filter((r) => !rows.includes(r) && r.status !== "cancelled").map((r) => r.id));
    const owners = await repo(SessionOwners).find({ where: { sessionId: In([...new Set(watch.map((w) => w.run.sessionId))]) }, select: { sessionId: true, ownerInstance: true, leaseUntil: true } });
    const leaseNow = new Map(owners.map((o) => [o.sessionId, o.ownerInstance === INSTANCE_ID ? Number(o.leaseUntil) : 0] as const));
    const stopped: InFlightRun[] = [];
    let conflicts = 0;
    for (const w of watch) {
      if (!hbNow.has(w.run.id)) {
        if (settledByOther.has(w.run.id)) conflicts++;
        continue; // 期间已经落定
      }
      if (hbNow.get(w.run.id)! > w.heartbeatAt || (leaseNow.get(w.run.sessionId) ?? 0) > w.leaseUntil) conflicts++;
      else stopped.push(w.run);
    }
    if (conflicts) reportInstanceIdConflict("startup", `${conflicts} 个运行`);
    // 认领与落定都带「心跳没超过观察时的值」的条件：期间真有心跳写进来就不动
    const staleBefore = Math.max(0, ...watch.filter((w) => stopped.includes(w.run)).map((w) => w.heartbeatAt)) + 1;
    const r = stopped.length ? await resumeAndSettle(stopped, { staleBefore }) : { resumed: 0, interrupted: 0 };
    return { ...r, conflicts };
  } catch (e) {
    console.warn("[recovery] 启动接管的观察收尾失败（活着的实例会在心跳过期后回收）：" + (e instanceof Error ? e.message : String(e)));
    return { resumed: 0, interrupted: 0, conflicts: 0 };
  }
}

// ================================================================ 接着跑（恢复批 V1 / V2 / V3）

type InFlightRun = { id: string; workspaceId: string; sessionId: string; lane?: string | null; parentRunId?: string | null };

/** durable 存储已经建出来（session_meta storageVersion=2）：只有这样才可能有提交过的、能接着跑的运行 */
async function hasDurableStore(workspaceId: string, sessionId: string): Promise<boolean> {
  const { DURABLE_STORAGE_VERSION } = await import("./durable/storage.ts");
  const meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  return !!meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION;
}

/** 恢复时的运行提示（会话里一条提示条；前端 serverText 按语言翻译） */
export const RESUMED_NOTICE = "服务重启后，这次运行已自动接着进行。";
export const TAKEOVER_NOTICE = "原来处理这次运行的服务实例失联，已由当前实例接着运行。";

/**
 * 发起人的身份（恢复时按它重建运行的权限上下文：审批复核、计量记在谁名下、工具的资产权限）。run_started 事件里记着
 * startedBy / apiKeyId；老运行没记的退回会话的创建人。成员已被移出、Key 已吊销 / 过期时返回 null（接不上，落 interrupted）。
 */
export async function initiatorContext(run: { id: string; workspaceId: string; sessionId: string }): Promise<Context | null> {
  const ev = await repo(Events).findOne({ where: { runId: run.id, type: "run_started" }, select: { id: true, data: true } });
  if (ev) await inflateRows(run.workspaceId, [ev], "data");
  let by: { startedBy?: string; apiKeyId?: string } = {};
  try {
    by = ev ? (JSON.parse(ev.data) as typeof by) : {};
  } catch {
    by = {};
  }
  return contextFor(run.workspaceId, run.sessionId, by);
}

/**
 * 按发起人重建运行的权限上下文：角色按 memberships 现读（期间被降级的按降级后算），发起人已不是成员、API Key 吊销 / 过期时返回 null。
 * 没记发起人时按会话创建人。重启续跑（initiatorContext）与排队的运行开始（wiring.ts startQueuedRun）共用。
 */
export async function contextFor(workspaceId: string, sessionId: string, by: { startedBy?: string; apiKeyId?: string }): Promise<Context | null> {
  let userId = by.startedBy;
  if (!userId) userId = (await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, createdBy: true } }))?.createdBy ?? undefined;
  if (!userId) return null;
  const member = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!member) return null;
  let role = member.role as Context["role"];
  const ctx: Context = { workspaceId, userId, role, trusted: true };
  if (by.apiKeyId) {
    const key = await repo(ApiKeys).findOneBy({ id: by.apiKeyId, workspaceId });
    if (!key || key.revokedAt || (key.expiresAt && Number(key.expiresAt) < now())) return null;
    const keyRole = key.role as Context["role"];
    if ((ROLE_RANK[keyRole] ?? 0) < (ROLE_RANK[role] ?? 0)) role = keyRole;
    Object.assign(ctx, { role, apiKeyId: key.id, agentScope: JSON.parse(key.agentIds || "[]") as string[] });
  }
  return ctx;
}

/**
 * 中止 durable 会话里剩下的任务（接不上的运行）：拿到所有权后 conversation.abort()——排队的输入撤回、在途任务走各自的中止处理
 * （工具落 aborted、不执行；不再发模型请求），之后关掉。别的实例持有有效租约时什么也不做。
 */
export async function abortDurableLeftover(workspaceId: string, sessionId: string): Promise<void> {
  const { kumiHost, closeDurableSession } = await import("./durable/kumi-run.ts");
  const { SessionBusyError } = await import("./durable/host.ts");
  let use: Awaited<ReturnType<ReturnType<typeof kumiHost>["use"]>>;
  try {
    use = await kumiHost().use({ workspaceId, sessionId }, { resume: false, create: false });
  } catch (e) {
    if (e instanceof SessionBusyError) return;
    console.warn(`[recovery] 中止会话 ${sessionId} 剩下的任务失败：` + (e instanceof Error ? e.message : String(e)));
    return;
  }
  // 会话本来就在本进程开着（别的运行 / 后台子 Agent 正在用，或合并进了别人正在进行的打开）：不是剩下的，不中止、不关
  if (!use.created) {
    use.release();
    return;
  }
  try {
    await use.session.abort();
  } catch (e) {
    console.warn(`[recovery] 中止会话 ${sessionId} 剩下的任务失败：` + (e instanceof Error ? e.message : String(e)));
  } finally {
    use.release();
  }
  await closeDurableSession(sessionId).catch(() => undefined);
}

/**
 * durable 会话里的顶层运行：拿到会话所有权 → 认领运行行 → resume 接着跑。返回没接上的（还没有 durable 存储的、子运行、接不上的），
 * 由调用方落 interrupted。接不上的 durable 会话顺带中止剩下的任务。别的实例持有有效租约的（它在跑）原样留着。
 */
export async function resumeDurableRuns(
  rows: InFlightRun[],
  why: "restart" | "takeover",
  opts: { staleBefore?: number } = {},
): Promise<{ rest: InFlightRun[]; resumed: number }> {
  const rest: InFlightRun[] = [];
  let resumed = 0;
  const { resumeKumiRun } = await import("./wiring.ts");
  const resumedIds = new Set<string>();
  const children: InFlightRun[] = [];
  for (const r of rows) {
    // 子运行（call_agent）跟着父运行：父运行 resume 时它所在的工具调用按 replay 规则重跑或得到 interrupted
    if (r.lane || r.parentRunId) {
      children.push(r);
      continue;
    }
    if (!(await hasDurableStore(r.workspaceId, r.sessionId))) {
      rest.push(r);
      continue;
    }
    try {
      const ctx = await initiatorContext(r);
      const outcome = ctx ? await resumeKumiRun(ctx, r, why, opts) : "gone";
      if (outcome === "resumed") {
        resumed++;
        resumedIds.add(r.id);
      }
      else if (outcome === "gone") {
        await abortDurableLeftover(r.workspaceId, r.sessionId);
        rest.push(r);
      }
      // busy：别的实例持有这个会话（它会接着跑），不动
    } catch (e) {
      console.warn(`[recovery] 运行 ${r.id} 恢复失败，按中断处理：` + (e instanceof Error ? e.message : String(e)));
      await abortDurableLeftover(r.workspaceId, r.sessionId);
      rest.push(r);
    }
  }
  // 子运行（恢复批 V3：durable 的子运行在任务拥有的子 conversation 里，lane = conv:…）：顶层运行接上了的，原样留着——call_agent
  // 重跑（durableReplay "safe"）会找回同一个子运行接着跑、自己收尾（不能落 interrupted，也不能让它的审批卡过期）；其余照旧落 interrupted
  const parentOf = new Map(rows.map((r) => [r.id, r.parentRunId ?? null] as const));
  const rootOf = (id: string) => {
    let cur = id;
    for (let i = 0; i < 16 && parentOf.get(cur); i++) cur = parentOf.get(cur)!;
    return cur;
  };
  const reopened = new Set<string>();
  for (const c of children) {
    if (!c.lane?.startsWith("conv:")) {
      rest.push(c);
      continue;
    }
    const root = rootOf(c.id);
    if (resumedIds.has(root)) continue;
    // 父运行不在途（已经结束）：这是后台子 Agent（call_agent background）。打开会话让它的投递任务接着跑（resume），运行行原样留着；
    // 别的实例持有会话（它在跑）也不动。父运行在途却没接上的，子运行跟着落 interrupted
    if (parentOf.has(root) && root !== c.id) {
      rest.push(c);
      continue;
    }
    if (reopened.has(c.sessionId)) continue;
    try {
      const { kumiHost } = await import("./durable/kumi-run.ts");
      await kumiHost().open({ workspaceId: c.workspaceId, sessionId: c.sessionId }, { create: false });
      reopened.add(c.sessionId);
    } catch (e) {
      const { SessionBusyError } = await import("./durable/host.ts");
      if (e instanceof SessionBusyError) continue;
      console.warn(`[recovery] 后台子 Agent ${c.id} 所在会话打开失败，按中断处理：` + (e instanceof Error ? e.message : String(e)));
      rest.push(c);
    }
  }
  return { rest, resumed };
}

/**
 * 活着的实例接管心跳过期的运行（instance.ts reclaimStaleRuns）：durable 会话的顶层运行 resume（提示「已由当前实例接着运行」），
 * 其余照旧落 interrupted。返回接上的与落定的个数。
 */
export async function takeOverStaleRuns(rows: InFlightRun[], error: string, staleBefore: number): Promise<{ resumed: number; interrupted: number }> {
  const { rest, resumed } = await resumeDurableRuns(rows, "takeover", { staleBefore });
  const interrupted = await interruptRuns(rest.map((r) => r.id), error, { staleBefore });
  return { resumed, interrupted };
}

/**
 * resume 前记下会被打断的工具调用（kumi-run.ts noteInterruptedCalls 找出来的）：
 *   - 这次运行里这些调用的审批记录（已批准 / 执行中）改为 unknown（可能已经生效）；
 *   - 非幂等的记进 interrupted_effects（与旧轨道同一张表）：模型之后以同样参数重调时，审批钩子的中断重试守卫先问人；
 *     这次运行就是提示的那一次（announcedRunId = 这次运行）；
 *   - 在这次运行上发一条 interrupted_effects，前端显示「结果未知」的提示。
 */
export async function recordResumedInterruptions(
  ctx: Context,
  sessionId: string,
  runId: string,
  calls: { toolName: string; label?: string; args: unknown; toolCallId: string }[],
  isIdempotent: (toolName: string) => boolean,
): Promise<void> {
  if (!calls.length) return;
  const interrupted: InterruptedTool[] = calls.map((c) => ({ ...c, staleRunId: runId }));
  const effects = (await effectRowsToInsert(ctx, sessionId, interrupted.filter((t) => !isIdempotent(t.toolName)))).map((r) => ({ ...r, announcedRunId: runId }));
  await transaction(async () => {
    if (effects.length) await repo(InterruptedEffects).insert(effects);
    await repo(Actions).update(
      { runId, toolCallId: In(calls.map((c) => c.toolCallId)), status: In(["approved", "executing"]) },
      { status: "unknown", updatedAt: now() },
    );
  });
  const labels = [...new Set(interrupted.map((t) => t.label ?? t.toolName))].map((x) => `「${x}」`).join("、");
  emit(ctx, runId, "interrupted_effects", {
    staleRunId: runId,
    interrupted: interrupted.map((t) => ({ toolName: t.toolName, label: t.label ?? t.toolName, toolCallId: t.toolCallId })),
    notExecuted: [],
    droppedQueued: 0,
    message: `服务在执行${labels}时退出，结果未知，系统不会自动重试；如再次以同样的参数调用其中有副作用的工具，会先请你确认。`,
  });
}
