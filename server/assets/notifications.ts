// 站内通知（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.5）：有人分享给你、把资产转给你、离职交接给你、改了你的角色（K-15）。
// 发通知永远不打断主操作（失败只记日志）。按工作空间隔离，游标分页，保留期清理见 server/engine/retention.ts。
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThan, Like } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, Notifications, Users } from "../db/entities.ts";
import { atLeast, permissionsOf } from "./acl";
import { fail, now, type Context } from "../store";
import { log } from "../log";

/** role：所有者改了你的角色或把所有者身份转让给你（K-15） */
/** setup_request：成员请所有者完成系统集成的设置（K-02） */
/** approval_pending：有操作等你确认了一段时间（K-31） */
/** question_pending：有问题等你回答了一段时间（交互卡片 ask_user） */
/** review_requested / review_responded（10 分钟内合并）/ review_closed：评审单（交互卡片 §6.3） */
/** ontology_auto_apply：本体自动应用了只新增的变更（计划 M2-7），通知能编辑的人，点了去本体概览（可以撤销） */
/** ontology_rule：自动规则的提醒；ontology_rule_paused：自动规则暂停了（data.reason = "expiring" 是快到期的提醒）（本体 P1） */
/** automation：按时间的自动化运行完了（或没跑成、错过了）；automation_paused：按时间的自动化暂停了；automation_takeover：别人接管 / 删除了你建的自动化（data.deleted）（server/automations/service.ts） */
/** billing：套餐与账单的提醒（计费计划 §A.6），data.event 见 BillingNotificationEvent，点了去「套餐与账单」 */
/** shopify_privacy：Kumi 托管的 Shopify 应用收到的店铺事件（server/integrations/shopify-webhooks.ts）：data.topic = uninstalled（店铺卸载了 Kumi）/ data_request（客户要查阅数据），点了去这个集成 */
/** run_as_changed：别人改了你的自动化 / 自动规则要做的事（或工作空间所有者确认后立刻运行），之后以对方的身份运行（data.ruleId 有值是自动规则，assetId 是本体；否则 assetId 是自动化） */
/** ptengine_reconnect：Ptengine 档案的连接失效了（续期失败、凭证被拒），通知档案的管理者重新连接（data.reason，server/integrations/ptengine/profiles.ts） */
/** domain_active：域名第一次连上（发给添加人）；domain_attention：域名需要处理（data.reason 是检测结果码）；domain_expired：7 天没完成验证已过期；domain_ptengine_reg：Ptengine 采集登记仍未生效（server/domains）；domain_orphans：路径表对账发现没有对应域名的自定义主机名（发给平台管理员，data.count / name 前三个，server/domains/routes.ts） */
export type NotificationKind = "share" | "transfer" | "handover" | "role" | "setup_request" | "approval_pending" | "question_pending" | "review_requested" | "review_responded" | "review_closed" | "ontology_auto_apply" | "ontology_rule" | "ontology_rule_paused" | "automation" | "automation_paused" | "automation_takeover" | "run_as_changed" | "billing" | "integration_copied" | "provider_copied" | "ontology_sync" | "shopify_privacy" | "ptengine_reconnect" | "domain_active" | "domain_attention" | "domain_expired" | "domain_ptengine_reg" | "domain_orphans";
/** billing 通知的 data.event（计费计划 §A.6；各任务发的时候用这里的值） */
export type BillingNotificationEvent =
  | "credits_80" | "credits_100" | "credits_out" | "credits_forecast" | "trial_ending" | "trial_ended" | "payment_failed" | "renewal_due"
  | "invoice_overdue" | "payment_received" | "models_paused" | "upgrade_requested" | "downgraded"
  // B10：对账不一致（只发给平台管理员）
  | "reconcile_mismatch";

export async function notify(n: { workspaceId: string; userId: string; actorId: string; kind: NotificationKind; assetId: string | null; data: Record<string, unknown> }): Promise<void> {
  if (!n.userId || n.userId === n.actorId) return;
  try {
    await repo(Notifications).insert({ id: `ntf_${randomUUID().replaceAll("-", "")}`, workspaceId: n.workspaceId, userId: n.userId, kind: n.kind, actorId: n.actorId, assetId: n.assetId, data: JSON.stringify(n.data ?? {}), createdAt: now(), readAt: null });
  } catch (e) {
    log.warn("通知写入失败", { kind: n.kind, err: e });
  }
}

/**
 * 等人处理的提醒（approval_pending / question_pending）处理过了就标已读（真实模型走查 11 G7：铃铛里已经确认 / 回答过的还是未读），
 * 并记下结果 data.outcome（走查 12 G7：铃铛里的文字改成「已同意 / 已拒绝 / 已回答」，不再写「在等你确认」）。
 * 提醒的 data.ref 是那次确认 / 提问的 action id；只改这一条，同一会话里别的还在等的不动；已经手动标过已读的，已读时间不动、结果照样补上。失败只记日志。
 */
export type PendingOutcome = "approved" | "rejected" | "expired" | "cancelled" | "answered" | "skipped";
export async function settlePendingNotice(n: { workspaceId: string; userId: string; kind: "approval_pending" | "question_pending"; ref: string; outcome?: PendingOutcome }): Promise<void> {
  if (!n.userId || !n.ref) return;
  try {
    const rows = await repo(Notifications).find({ where: { workspaceId: n.workspaceId, userId: n.userId, kind: n.kind, data: Like(`%"ref":${JSON.stringify(n.ref)}%`) }, select: { id: true, data: true, readAt: true } });
    const at = now();
    for (const r of rows) {
      const data = safeJson(r.data);
      if (data.ref !== n.ref) continue;
      await repo(Notifications).update({ id: r.id }, { readAt: r.readAt ?? at, ...(n.outcome ? { data: JSON.stringify({ ...data, outcome: n.outcome }) } : {}) });
    }
  } catch (e) {
    log.warn("提醒标已读失败", { kind: n.kind, err: e });
  }
}

/** 当前用户在当前空间的通知，新的在前；cursor 是上一页最后一条的 (createdAt, id) */
export async function listNotifications(ctx: Context, o: { cursor?: string | null; limit?: number }) {
  if (ctx.apiKeyId) fail(403, "这个接口只对登录用户开放");
  const limit = Math.min(Math.max(Number(o.limit) || 30, 1), 100);
  const qb = repo(Notifications).createQueryBuilder("n").where("n.userId = :u AND n.workspaceId = :ws", { u: ctx.userId, ws: ctx.workspaceId });
  if (o.cursor) {
    const [t, id] = Buffer.from(o.cursor, "base64url").toString("utf8").split("|");
    if (!Number.isFinite(Number(t)) || !id) fail(400, "翻页参数无效，请刷新后重试");
    qb.andWhere("(n.createdAt < :t OR (n.createdAt = :t AND n.id < :id))", { t: Number(t), id });
  }
  const rows = await qb.orderBy("n.createdAt", "DESC").addOrderBy("n.id", "DESC").take(limit + 1).getMany();
  const page = rows.slice(0, limit);
  const actors = new Map((await repo(Users).find({ where: { id: In([...new Set(page.map((r) => r.actorId))].concat("-")) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  // 能不能点开按「当前用户此刻能不能打开」算（稳定性审查 M14）：资产删了 → deleted；撤销了分享、换了角色看不到了 → no_access
  const ids = [...new Set(page.map((r) => r.assetId).filter((x): x is string => !!x))];
  const assets = ids.length ? await repo(Assets).find({ where: { id: In(ids), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true } }) : [];
  const perms = await permissionsOf(ctx, assets);
  const open = new Set(assets.filter((a) => atLeast(perms.get(a.id) ?? "none", "view")).map((a) => a.id));
  const alive = new Set(assets.map((a) => a.id));
  // 工作空间所有者看不到、但能在「需要处理」里接管或删除的自动化：点开是只有元信息的详情
  for (const id of alive)
    if (!open.has(id) && page.some((r) => r.assetId === id && r.kind === "automation_paused")) {
      const { ownerMayHandle } = await import("../automations/service.ts");
      if (await ownerMayHandle(ctx, id)) open.add(id);
    }
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      kind: r.kind,
      actorName: actors.get(r.actorId) ?? "",
      assetId: r.assetId,
      assetAvailable: !!r.assetId && open.has(r.assetId),
      ...(r.assetId && !open.has(r.assetId) ? { unavailable: alive.has(r.assetId) ? ("no_access" as const) : ("deleted" as const) } : {}),
      data: safeJson(r.data),
      createdAt: Number(r.createdAt),
      read: r.readAt != null,
    })),
    nextCursor: rows.length > limit && last ? Buffer.from(`${last.createdAt}|${last.id}`).toString("base64url") : null,
  };
}

export async function unreadCount(ctx: Context): Promise<number> {
  if (ctx.apiKeyId || !ctx.userId) return 0;
  return repo(Notifications).countBy({ userId: ctx.userId, workspaceId: ctx.workspaceId, readAt: IsNull() });
}

/** 标为已读；不给 ids 时全部已读。只能动自己的 */
export async function markRead(ctx: Context, ids?: string[]): Promise<number> {
  if (ctx.apiKeyId) fail(403, "这个接口只对登录用户开放");
  const where = { userId: ctx.userId, workspaceId: ctx.workspaceId, readAt: IsNull(), ...(ids?.length ? { id: In(ids.slice(0, 500)) } : {}) };
  return Number((await repo(Notifications).update(where, { readAt: now() })).affected ?? 0);
}

/** 保留期：已读 90 天、未读 180 天 */
export async function pruneNotifications(at = now()): Promise<number> {
  const day = 86_400_000;
  const a = (await repo(Notifications).delete({ readAt: LessThan(at - 90 * day) })).affected ?? 0;
  const b = (await repo(Notifications).delete({ readAt: IsNull(), createdAt: LessThan(at - 180 * day) })).affected ?? 0;
  return Number(a) + Number(b);
}

const safeJson = (s: string) => {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
};

/**
 * 成员请工作空间所有者完成设置（K-02 系统集成没登记 OAuth 应用；K-38 做应用的前置条件没满足）：每位所有者一条 setup_request 通知；
 * 同一个人对同一件事（同一个集成 / 同一个 topic）还有未读的提醒时不再发。返回这次发了几条。
 */
export async function requestOwnerSetup(ctx: Context, o: { assetId: string | null; data: Record<string, unknown> }): Promise<number> {
  const owners = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: "owner" }, select: { userId: true } });
  let sent = 0;
  for (const ow of owners) {
    const pending = await repo(Notifications).find({
      where: { workspaceId: ctx.workspaceId, userId: ow.userId, actorId: ctx.userId, kind: "setup_request", assetId: o.assetId ?? IsNull(), readAt: IsNull() },
      select: { id: true, data: true },
    });
    if (pending.some((p) => (safeJson(p.data) as { topic?: unknown }).topic === o.data.topic)) continue;
    await notify({ workspaceId: ctx.workspaceId, userId: ow.userId, actorId: ctx.userId, kind: "setup_request", assetId: o.assetId, data: o.data });
    sent++;
  }
  return sent;
}

export const requestIntegrationSetup = (ctx: Context, integrationId: string, name: string) => requestOwnerSetup(ctx, { assetId: integrationId, data: { name, assetKind: "integration" } });
