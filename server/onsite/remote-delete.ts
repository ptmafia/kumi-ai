/**
 * 彻底删除站内触达之后，删掉 Ptengine 里 Kumi 建的那条投放记录（计划 2026-11-22-ptengine-native Task 29；与 A/B 测试的 server/abtests/remote-delete.ts 同一做法）：
 * Kumi 这边照常删（不因为 Ptengine 暂时不可用就删不掉），Ptengine 那条交给可恢复的后台任务 onsite_remote_delete（键 = 记录 id）。
 * payload 记当时的站内触达 id、sid、记录 id、档案与发起人（行已经没了）；每次以发起人身份经 onsiteEngage.removeRecord（内部写门禁、只删草稿 / 已停止的）。
 * 失败按 1 分钟起翻倍退避（最多 6 小时一次），12 次还不成就放弃；写开关关着、档案已经不在 Kumi 里、记录还在投放 / 对不上时直接放弃——
 * 放弃都记审计 onsite_message.remote_delete_abandoned（带原因），删成了记 onsite_message.remote_deleted。
 */
import { ApiError, audit, type Context } from "../store";
import { log } from "../log";
import { ONSITE_REMOTE_DELETE_JOB } from "./jobs.ts";

const MAX_ATTEMPTS = 12;
const backoff = (n: number) => Math.min(60_000 * 2 ** n, 6 * 3_600_000);

export type OnsiteRemoteDeletePayload = { v: 1; onsiteId: string; sid: string; engageId: string; profileAssetId: string; by: string; attempts: number };

/** 排一次删除（删行的同一个事务里调：删成了任务一定在） */
export async function queueOnsiteRemoteDelete(workspaceId: string, p: Omit<OnsiteRemoteDeletePayload, "v" | "attempts">): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, ONSITE_REMOTE_DELETE_JOB, p.engageId, schedulerNow(), { v: 1, ...p, attempts: 0 } satisfies OnsiteRemoteDeletePayload);
  kickScheduler();
}

const giveUpCodes = new Set(["ptengine_onsite_write_off", "onsite_engage_live", "onsite_engage_mismatch"]);

export async function runOnsiteRemoteDelete(sys: Context, raw: string | null | undefined): Promise<{ nextRunAt: number | null; payload?: unknown }> {
  let p: OnsiteRemoteDeletePayload;
  try {
    p = JSON.parse(String(raw ?? "")) as OnsiteRemoteDeletePayload;
  } catch {
    return { nextRunAt: null };
  }
  if (p?.v !== 1 || !p.engageId) return { nextRunAt: null };
  const actor: Context = { ...sys, userId: p.by || "system" };
  const abandon = async (reason: string) => {
    log.warn("[onsite] 放弃删除 Ptengine 里的投放记录", { workspaceId: sys.workspaceId, engageId: p.engageId, reason });
    await audit(actor, "onsite_message.remote_delete_abandoned", p.onsiteId, { sid: p.sid, engageId: p.engageId, reason, attempts: p.attempts }).catch(() => undefined);
    return { nextRunAt: null };
  };
  try {
    const { onsiteEngage } = await import("../integrations/ptengine/engage/onsite.ts");
    await onsiteEngage.removeRecord(actor, p);
    await audit(actor, "onsite_message.remote_deleted", p.onsiteId, { sid: p.sid, engageId: p.engageId, attempts: p.attempts + 1 }).catch(() => undefined);
    return { nextRunAt: null };
  } catch (e) {
    const code = e instanceof ApiError ? (e.code ?? `http_${e.status}`) : "error";
    // 档案不在 Kumi 里了（找不到资产）、写开关关着、记录在投放 / 对不上：重试也不会成
    if (e instanceof ApiError && (e.status === 404 || giveUpCodes.has(code))) return abandon(code);
    if (p.attempts + 1 >= MAX_ATTEMPTS) return abandon(code);
    const { schedulerNow } = await import("../engine/scheduler.ts");
    return { nextRunAt: schedulerNow() + backoff(p.attempts), payload: { ...p, attempts: p.attempts + 1 } };
  }
}

export async function registerOnsiteRemoteDeleteJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(ONSITE_REMOTE_DELETE_JOB, { timeoutMs: 60_000, handler: (sys, job) => runOnsiteRemoteDelete(sys, job.payload) });
}
