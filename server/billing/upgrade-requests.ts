// 「已通知所有者」的服务端一半（计划 B7；设计 5.4）：非所有者被计费 402 拦下时，给工作空间的每位所有者发一条
// billing 通知（data.event = upgrade_requested，data.reason = 402 的 code，data.feature = 哪项权益）。
// 同一原因（code + feature）在同一个工作空间 24 小时内只发一次——不管是谁触发的，所有者只需要知道「有人需要」。
// 所有者读过了也算（24 小时内不重复提醒）。所有者自己被拦不发（界面直接弹升级对话框）；API Key 的请求不发（积分用完等已有三档提醒，避免脚本刷通知）。
// 挂在 server/api.ts 的统一错误处理里：requestContext 之后 rememberRequestContext(req, ctx)，catch 里 noteBillingDenied(req, e)。
import type { IncomingMessage } from "node:http";
import { MoreThanOrEqual } from "typeorm";
import { isBillingErrorCode, type BillingErrorCode } from "../../shared/billing/errors.ts";
import { repo } from "../db/data-source.ts";
import { Memberships, Notifications } from "../db/entities.ts";
import { notify } from "../assets/notifications.ts";
import { log } from "../log.ts";
import { ApiError, now, type Context } from "../store.ts";

export const UPGRADE_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;

const contexts = new WeakMap<IncomingMessage, Context>();
/** 记下这次请求的身份（统一错误处理拿不到 try 块里的 ctx） */
export function rememberRequestContext(req: IncomingMessage, ctx: Context): void {
  contexts.set(req, ctx);
}

/** 同一进程里同一原因正在发：并发的两次 402 只发一次 */
const inflight = new Set<string>();

const reasonKey = (code: BillingErrorCode, feature: string | undefined) => (feature ? `${code}:${feature}` : code);
const parse = (s: string): Record<string, unknown> => {
  try {
    return JSON.parse(s || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
};

/**
 * 非所有者触发了计费 402：通知所有者（24 小时同一原因去重）。返回这次发了几条。失败只记日志，不影响 402 的返回。
 */
export async function requestUpgradeFromOwners(ctx: Context, e: { code: BillingErrorCode; feature?: string }): Promise<number> {
  if (ctx.role === "owner" || ctx.apiKeyId || ctx.system || !ctx.userId) return 0;
  const key = `${ctx.workspaceId}|${reasonKey(e.code, e.feature)}`;
  if (inflight.has(key)) return 0;
  inflight.add(key);
  try {
    const owners = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: "owner" }, select: { userId: true } });
    const since = now() - UPGRADE_REQUEST_WINDOW_MS;
    let sent = 0;
    for (const o of owners) {
      const recent = await repo(Notifications).find({
        where: { workspaceId: ctx.workspaceId, userId: o.userId, kind: "billing", createdAt: MoreThanOrEqual(since) },
        select: { id: true, data: true },
      });
      const dup = recent.some((r) => {
        const d = parse(r.data);
        return d.event === "upgrade_requested" && d.reason === e.code && (d.feature ?? null) === (e.feature ?? null);
      });
      if (dup) continue;
      await notify({ workspaceId: ctx.workspaceId, userId: o.userId, actorId: ctx.userId, kind: "billing", assetId: null, data: { event: "upgrade_requested", reason: e.code, ...(e.feature ? { feature: e.feature } : {}) } });
      sent++;
    }
    return sent;
  } catch (err) {
    log.warn("billing: 没有通知到所有者", { workspaceId: ctx.workspaceId, code: e.code, err });
    return 0;
  } finally {
    inflight.delete(key);
  }
}

/** 统一错误处理里调：是计费 402、并且知道是谁发的请求时通知所有者 */
export async function noteBillingDenied(req: IncomingMessage, e: unknown): Promise<void> {
  if (!(e instanceof ApiError) || e.status !== 402 || !isBillingErrorCode(e.code)) return;
  const ctx = contexts.get(req);
  if (!ctx) return;
  const feature = (e.details as { feature?: unknown } | undefined)?.feature;
  await requestUpgradeFromOwners(ctx, { code: e.code, ...(typeof feature === "string" ? { feature } : {}) });
}
