/**
 * 彻底删除 A/B 测试之后，删掉 Ptengine 里 Kumi 建的那条体验记录（计划 2026-11-22-ptengine-native Task 24 评审 I-2）：
 * Kumi 这边照常删（不因为 Ptengine 暂时不可用就删不掉），Ptengine 那条交给可恢复的后台任务 abtest_remote_delete（键 = 记录 id）。
 * payload 记当时的测试 id、sid、记录 id、档案、代际与发起人（测试行已经没了）；每次以系统身份经 engage.removeRecord（内部写门禁、只删草稿 / 已停止的）。
 * 失败按 1 分钟起翻倍退避（最多 6 小时一次），12 次还不成就放弃；写开关关着、档案已经不在 Kumi 里时直接放弃——放弃都记审计 ab_test.remote_delete_abandoned（带原因），
 * 删成了记 ab_test.remote_deleted。
 */
import { ApiError, audit, type Context } from "../store";
import { log } from "../log";

export const REMOTE_DELETE_JOB = "abtest_remote_delete";
const MAX_ATTEMPTS = 12;
const backoff = (n: number) => Math.min(60_000 * 2 ** n, 6 * 3_600_000);

export type RemoteDeletePayload = { v: 1; testId: string; sid: string; engageId: string; profileAssetId: string; engageVersion: string; by: string; attempts: number };

/** 排一次删除（测试行删掉之前调） */
export async function queueRemoteDelete(workspaceId: string, p: Omit<RemoteDeletePayload, "v" | "attempts">): Promise<void> {
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, REMOTE_DELETE_JOB, p.engageId, schedulerNow(), { v: 1, ...p, attempts: 0 } satisfies RemoteDeletePayload);
  kickScheduler();
}

const giveUpCodes = new Set(["ptengine_abtest_write_off", "abtest_engage_not_draft", "abtest_engage_mismatch"]);

async function run(sys: Context, raw: string | null | undefined): Promise<{ nextRunAt: number | null; payload?: unknown }> {
  let p: RemoteDeletePayload;
  try {
    p = JSON.parse(String(raw ?? "")) as RemoteDeletePayload;
  } catch {
    return { nextRunAt: null };
  }
  if (p?.v !== 1 || !p.engageId) return { nextRunAt: null };
  const actor: Context = { ...sys, userId: p.by || "system" };
  const abandon = async (reason: string) => {
    log.warn("[abtests] 放弃删除 Ptengine 里的记录", { workspaceId: sys.workspaceId, engageId: p.engageId, reason });
    await audit(actor, "ab_test.remote_delete_abandoned", p.testId, { sid: p.sid, engageId: p.engageId, reason, attempts: p.attempts }).catch(() => undefined);
    return { nextRunAt: null };
  };
  try {
    const { engage } = await import("../integrations/ptengine/engage/index.ts");
    await engage.removeRecord(actor, p);
    await audit(actor, "ab_test.remote_deleted", p.testId, { sid: p.sid, engageId: p.engageId, attempts: p.attempts + 1 }).catch(() => undefined);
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

export async function registerRemoteDeleteJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(REMOTE_DELETE_JOB, { timeoutMs: 60_000, handler: (sys, job) => run(sys, job.payload) });
}
