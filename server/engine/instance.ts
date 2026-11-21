// 实例标识（spec §4 Phase 10）：多实例部署下，每个 Kumi 进程有一个 INSTANCE_ID，写进它驱动的 runs 行，
// 并定期刷新 heartbeatAt。启动收尾（server/engine/recovery.ts）据此只处理"自己上次没跑完的"与
// "别的实例已经死掉的"运行——活着的实例正在驱动的运行不能被误判为 interrupted。
//
// 终审 C2 两点：
//   1. 缺省 INSTANCE_ID 必须跨重启稳定，否则短于 INSTANCE_STALE_MS 的重启（dev --watch、崩溃拉起）会把
//      上一代进程的运行当成"别的活实例"永远不收尾——缺省值持久化在 DATA_DIR/.instance-id。
//   2. 活着的实例周期性回收心跳过期的运行（reclaimStaleRuns），不用等到下一次有实例启动。
//
// pi-durable 会话所有权租约（durable/ownership.ts）也挂在同一个进程心跳上：每拍续一次本进程持有的全部租约，
// 丢失的回调 onLost（宿主关掉那个会话的 Harness）。租约时长 SESSION_LEASE_MS 不短于 INSTANCE_STALE_MS。
//
// 同一个 INSTANCE_ID 只能有一个进程：缺省 id 持久化在 DATA_DIR，多个进程共享数据卷（同机多进程、多实例共享卷）时会拿到同一个 id，
// 两个进程会互相把对方的在途运行当成自己的遗留、争同一批会话租约。多实例必须给每个进程设唯一的 INSTANCE_ID。
// 心跳顺带检查（detectDuplicateInstance）：本 id 名下、本进程不认识的运行心跳或会话租约在两次检查之间还在前进，就是另有活进程，告警。
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { In, LessThan, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Runs, SessionOwners } from "../db/entities.ts";
import { dataDir, now } from "../store";
import { harnessRuns, requestRunCancel } from "./concurrency";
import { inc } from "../metrics";
import { DEFAULT_SESSION_LEASE_MS, heldLeases, renewHeldLeases, setSameInstanceLeaseConflictHandler, type LeaseOptions, type SessionLease } from "./durable/ownership";

/** 缺省实例 id：DATA_DIR/.instance-id 里的值，没有就生成一个并写下（主机名-随机），重启后不变。 */
export function resolveInstanceId(dir: string): string {
  const file = join(dir, ".instance-id");
  try {
    if (existsSync(file)) {
      const v = readFileSync(file, "utf8").trim();
      if (/^[A-Za-z0-9_.-]{4,120}$/.test(v)) return v;
    }
  } catch {
    /* 读失败就重新生成 */
  }
  const v = `${hostname().replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 40)}-${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, v, { mode: 0o600 });
  } catch (e) {
    console.warn("[instance] 写 .instance-id 失败，本进程用临时实例 id：" + (e instanceof Error ? e.message : String(e)));
  }
  return v;
}

/** 可用 INSTANCE_ID 显式指定（容器编排里通常是 pod 名 / StatefulSet 序号）；缺省持久化在 DATA_DIR */
export const INSTANCE_ID: string = process.env.INSTANCE_ID || resolveInstanceId(dataDir);
/** 心跳间隔 */
export const HEARTBEAT_MS = Math.max(1000, Number(process.env.HEARTBEAT_MS) || 15_000);
/** 心跳超过这么久没刷新，就认为驱动它的实例已经死了 */
export const INSTANCE_STALE_MS = Math.max(HEARTBEAT_MS * 2, Number(process.env.INSTANCE_STALE_MS) || 60_000);

/** 会话所有权租约时长：至少一个失联判定窗口，心跳停两拍以上别的实例才能接管 */
export const SESSION_LEASE_MS = Math.max(INSTANCE_STALE_MS, DEFAULT_SESSION_LEASE_MS);

/** 本实例取会话所有权用的选项（acquireSession / takeoverSession 的第二个参数） */
export function sessionLeaseOptions(onLost?: (lease: SessionLease) => void): LeaseOptions {
  return { instance: INSTANCE_ID, leaseMs: SESSION_LEASE_MS, onLost };
}

export const RUNNING_STATUSES = ["running", "awaiting_approval"];

/** 运行所有权丢失时（别的实例在本实例心跳中断期间把它判为失联并回收）本地中止用的原因 */
export const LOST_OWNERSHIP_REASON = "服务切换时这次运行被中断，为免重复执行已停止。";

/** 本实例心跳的健康情况：最近失败过就不回收别人（数据库中断 / 事件循环卡顿时，别的实例多半也写不进心跳，
 * 恢复的那一刻它们的心跳看起来都"过期"了，此时回收就是误杀活运行） */
let lastHeartbeatFailAt = 0;
export const _noteHeartbeatFailureForTests = () => (lastHeartbeatFailAt = now());
export const _resetHeartbeatHealthForTests = () => (lastHeartbeatFailAt = 0);

/**
 * 刷新本进程**内存里真在跑**的运行的心跳（只按 id 续，不再按 instanceId 批量续——收尾写库失败留下的僵尸行
 * 不能被永远续命，过期后由回收释放会话锁）。续完核对所有权：内存里还在跑、但行已被别的实例改成终态的，
 * 本地立即中止（fencing），避免两个实例同时驱动同一个会话。
 */
export async function heartbeatOnce(): Promise<void> {
  const ids = [...harnessRuns.keys()];
  if (!ids.length) return;
  try {
    await repo(Runs).update({ id: In(ids), instanceId: INSTANCE_ID, status: In(RUNNING_STATUSES) }, { heartbeatAt: now() });
    const rows = await repo(Runs).find({ where: { id: In(ids) }, select: { id: true, status: true, instanceId: true } });
    for (const r of rows)
      if (r.status === "interrupted" || (r.instanceId && r.instanceId !== INSTANCE_ID)) requestRunCancel(r.id, LOST_OWNERSHIP_REASON);
  } catch (e) {
    lastHeartbeatFailAt = now();
    inc("heartbeat_failures_total");
    console.warn("[instance] 心跳写入失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

/**
 * 回收心跳已过期的运行（别的实例遗留的，或本实例名下但已不在内存里的僵尸行）：落 interrupted、释放会话锁、
 * 审批过期、会话标 needsResume（lane 上的陈旧操作由下一次发消息时懒收尾）、补发 run_finished。
 * 多个活实例同时回收也安全——落定用条件更新。本实例自己的心跳在最近一个过期窗口内失败过就先不回收。
 */
export async function reclaimStaleRuns(): Promise<{ reclaimed: number; resumed?: number }> {
  // 按角色部署：只有 worker 节点接管 / 回收运行（没有 worker 角色的节点不跑 Agent，server/cluster/roles.ts）
  if (!(await import("../cluster/roles.ts")).hasRole("worker")) return { reclaimed: 0 };
  if (lastHeartbeatFailAt && now() - lastHeartbeatFailAt < INSTANCE_STALE_MS) return { reclaimed: 0 };
  const staleBefore = now() - INSTANCE_STALE_MS;
  const rows = (
    await repo(Runs).find({
      where: { status: In(RUNNING_STATUSES), heartbeatAt: LessThan(staleBefore) },
      select: { id: true, sessionId: true, workspaceId: true, lane: true, parentRunId: true },
    })
  ).filter((r) => !harnessRuns.has(r.id));
  if (!rows.length) return { reclaimed: 0 };
  // durable 轨道（恢复批 V1）：durable 会话的顶层运行由本实例拿到所有权后接着跑（会话里提示已交接）；其余照旧落 interrupted
  const { takeOverStaleRuns } = await import("./recovery");
  const { resumed, interrupted: n } = await takeOverStaleRuns(rows, "驱动该运行的实例已失联；外部动作不会自动重试，请核实执行记录。", staleBefore);
  if (resumed) {
    inc("runs_taken_over_total", {}, resumed);
    console.warn(`[instance] 接管了 ${resumed} 个失联实例的运行`);
  }
  if (n) {
    inc("runs_reclaimed_total", {}, n);
    console.warn(`[instance] 回收了 ${n} 个失联的运行`);
  }
  return { reclaimed: n, resumed };
}

/** 续本实例持有的全部会话租约；写库失败记为心跳失败（期间不回收别人），不当作所有权丢失。 */
export async function heartbeatSessionLeases(): Promise<{ renewed: number; lost: number }> {
  try {
    const r = await renewHeldLeases(INSTANCE_ID);
    if (r.lost.length) {
      inc("session_leases_lost_total", {}, r.lost.length);
      console.warn(`[instance] ${r.lost.length} 个会话的所有权已被别的实例接管`);
    }
    return { renewed: r.renewed, lost: r.lost.length };
  } catch (e) {
    lastHeartbeatFailAt = now();
    inc("heartbeat_failures_total");
    console.warn("[instance] 会话租约续租失败：" + (e instanceof Error ? e.message : String(e)));
    return { renewed: 0, lost: 0 };
  }
}

/** 本进程启动时刻：之后还在前进的心跳 / 租约不可能来自已经退出的上一代进程 */
let processStartedAt = now();
export const instanceProcessStartedAt = () => processStartedAt;
/** 测试用：把「本进程启动时刻」挪到给定时间（模拟刚启动的新进程） */
export const _setProcessStartedAtForTests = (t: number) => (processStartedAt = t);
/** 上一次检查看到的、本 id 名下但不是本进程的运行心跳 / 会话租约（键 → 值） */
let foreignSeen = new Map<string, number>();
let duplicateWarned = false;
let conflictSeen = false;

/**
 * 启动接管观察窗口的余量（稳定性审查 I4）：本 id 名下心跳新鲜、但不是本进程驱动的运行，要等到「最后一次心跳 + 一个心跳间隔 + 余量」
 * 还没有新心跳，才认定上一代进程已经退出、可以接管；期间心跳前进了就是同 id 的另一个活进程。
 */
export const STARTUP_OBSERVE_GRACE_MS = Math.max(1000, Math.round(HEARTBEAT_MS / 2));

/** 本进程驱动过的运行（新建、认领接着跑、子运行重跑时登记）：区分「本进程自己写的心跳」与「同 id 另一个进程写的」。只留最近的一批 */
const drivenHere = new Set<string>();
const DRIVEN_HERE_MAX = 20_000;
export function noteDrivenHere(runId: string): void {
  drivenHere.delete(runId);
  drivenHere.add(runId);
  if (drivenHere.size > DRIVEN_HERE_MAX) for (const id of drivenHere) {
    drivenHere.delete(id);
    if (drivenHere.size <= DRIVEN_HERE_MAX) break;
  }
}
export const drivenByThisProcess = (runId: string): boolean => drivenHere.has(runId) || harnessRuns.has(runId);

/** 是否发现过同 id 的另一个活进程（发现后本进程不再按「自己的遗留」接管同 id 名下的东西，例如评估任务） */
export const instanceIdConflictSeen = (): boolean => conflictSeen;
/** 测试用 */
export const _resetInstanceConflictForTests = () => {
  conflictSeen = false;
  duplicateWarned = false;
  foreignSeen = new Map();
};

/**
 * 报告同一个 INSTANCE_ID 另有活进程：计数 kumi_instance_id_conflicts_total，第一次发现时告警（启动接管、心跳检查、会话租约三处共用）。
 */
export function reportInstanceIdConflict(where: "startup" | "heartbeat" | "lease", detail = ""): void {
  conflictSeen = true;
  inc("instance_id_conflicts_total");
  if (duplicateWarned) return;
  duplicateWarned = true;
  const found =
    where === "startup" ? "启动时发现它的在途运行心跳还在更新，本进程不接管这些运行" : where === "lease" ? "它持有的会话租约还在续，本进程不抢这些会话" : "它的运行心跳 / 会话租约还在更新";
  console.warn(
    `[instance] 另有一个进程在用同一个 INSTANCE_ID（${INSTANCE_ID}）：${found}${detail ? `（${detail}）` : ""}。` +
      "多实例（含同机多进程、共享 DATA_DIR 卷）必须给每个进程设唯一的 INSTANCE_ID，否则两个进程会互相中断运行、争同一批会话。",
  );
}
setSameInstanceLeaseConflictHandler((sessionId) => reportInstanceIdConflict("lease", `会话 ${sessionId}`));

/** 启动接管的观察是否还没结束（评估运行器等它结束、确认没有同 id 的活进程后再接管本 id 名下遗留的评估任务） */
let observing = 0;
export const startupObservationPending = (): boolean => observing > 0;
export function trackStartupObservation(p: Promise<unknown>): void {
  observing++;
  void p.finally(() => observing--).catch(() => undefined);
}

/**
 * 同一个 INSTANCE_ID 是否另有活着的进程：本 id 名下、本进程不认识的运行（不在 harnessRuns）的心跳，或本进程没持有的会话租约，
 * 在两次检查之间还在前进——上一代已退出的进程留下的只会停着不动。发现时告警一次（并计数），返回这次是否发现。
 */
export async function detectDuplicateInstance(): Promise<boolean> {
  const seen = new Map<string, number>();
  let duplicate = false;
  const note = (key: string, value: number) => {
    const prev = foreignSeen.get(key);
    if (prev !== undefined && value > prev) duplicate = true;
    seen.set(key, value);
  };
  const runs = await repo(Runs).find({
    where: { instanceId: INSTANCE_ID, status: In(RUNNING_STATUSES), heartbeatAt: MoreThan(processStartedAt) },
    select: { id: true, heartbeatAt: true },
  });
  for (const r of runs) if (!harnessRuns.has(r.id)) note("run:" + r.id, Number(r.heartbeatAt));
  const mine = new Set(heldLeases(INSTANCE_ID).map((l) => l.sessionId));
  const leases = await repo(SessionOwners).find({ where: { ownerInstance: INSTANCE_ID, leaseUntil: MoreThan(now()) }, select: { sessionId: true, leaseUntil: true } });
  for (const l of leases) if (!mine.has(l.sessionId)) note("lease:" + l.sessionId, Number(l.leaseUntil));
  foreignSeen = seen;
  if (duplicate) reportInstanceIdConflict("heartbeat");
  return duplicate;
}

let timer: ReturnType<typeof setInterval> | undefined;
/** 进程级心跳 + 回收计时器（server/index.ts 启动后调用一次）。unref：不阻止进程退出。 */
/**
 * worker 节点在不在（按角色部署时，server/cluster/roles.ts）：worker 每次心跳写 system_meta 的 worker_heartbeat；
 * 没有 worker 角色的节点每次心跳读一下。超过 WORKER_STALE_MS 没更新 = 一个 worker 都不在（排进队列的运行、重计算任务没人做）。
 */
const WORKER_KEY = "worker_heartbeat";
const WORKER_STALE_MS = 60_000;
let workerSeenAt: number | null = null;
export async function workerHeartbeatOnce(): Promise<void> {
  const { hasRole, isMultiNode } = await import("../cluster/roles.ts");
  // 单节点（缺省 all，没设 KUMI_MULTI_NODE）不用：行为与原来一样
  if (!isMultiNode()) return;
  const { SystemMeta } = await import("../db/entities.ts");
  const t = now();
  if (hasRole("worker")) {
    await repo(SystemMeta).createQueryBuilder().insert().values({ key: WORKER_KEY, value: INSTANCE_ID, updatedAt: t }).orIgnore().execute();
    await repo(SystemMeta).update({ key: WORKER_KEY }, { value: INSTANCE_ID, updatedAt: t });
    return;
  }
  const row = await repo(SystemMeta).findOne({ where: { key: WORKER_KEY } });
  workerSeenAt = row ? Number(row.updatedAt) : 0;
}
/** 没有 worker 角色的节点上：最近有没有 worker 心跳（本节点就是 worker、或还没读过时为 true） */
export const workerAlive = (): boolean => workerSeenAt === null || now() - workerSeenAt < WORKER_STALE_MS;

export function startInstanceHeartbeat(): () => void {
  if (!timer) {
    void workerHeartbeatOnce().catch(() => undefined);
    timer = setInterval(() => {
      void workerHeartbeatOnce().catch((e) => console.warn("[instance] worker 心跳读写失败：" + (e instanceof Error ? e.message : String(e))));
      void heartbeatOnce()
        .then(() => heartbeatSessionLeases())
        .then(() => detectDuplicateInstance().catch((e) => console.warn("[instance] 检查实例 id 冲突失败：" + (e instanceof Error ? e.message : String(e)))))
        .then(() => reclaimStaleRuns().catch((e) => console.warn("[instance] 回收失联运行失败：" + (e instanceof Error ? e.message : String(e)))));
    }, HEARTBEAT_MS);
    timer.unref();
  }
  return () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
}
