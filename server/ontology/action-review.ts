// 本体动作的主管评审（设计 §3.3；计划 P1 N4）：动作定义的 review.when 为真时，不挂起正在运行的流程，改成「提交评审 → 通过后服务端执行」。
// - 提交（submitActionReview）：用这次的计划生成可评审卡片 ontology_action（前后对比、集成预览、参数，只读）→ 解析评审人
//   （成员 id / 邮箱 / 名字、role:owner = 工作空间所有者、role:core_maintainer = 能发布公共本体的人、role:scenario_owner = 动作所在本体的所有者；
//   去掉发起人自己）→ startCardReview（via = server，会话里那一步就是这张卡片）→ 审计 ontology.action.review。
//   解析后没有别的评审人：不提交，改为本人强制确认（确认卡写「没有别的评审人，改为请你确认」，见 reviewRoute）。
// - 评审人只能通过或退回（不能弃权、不能改参数：参数是卡片里定下的）；第一位评审人给出结论评审就结束（server/engine/reviews.ts）。
// - 关闭钩子：通过 → 以发起人的身份与凭据重新装运行时、重新 planAction（对象变了、前置条件不再满足、发起人没权限了 → 不执行，写原因）
//   → executeAction（via = review:<评审单 id>，审计带评审人）；退回 / 过期 / 没人通过 → 不执行。
//   结果写进评审汇总的 outcome：写回会话时多一行、review_closed 通知带 outcome 状态。集成动作照常只调一次、不重试。
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { In } from "typeorm";
import { ApiError, audit, authorize, type Context } from "../store";
import { repo } from "../db/data-source.ts";
import { Assets, Memberships, Users } from "../db/entities.ts";
import { permissionOf } from "../assets/acl.ts";
import { msg, translate, normalizeLocale, type Locale } from "../../shared/i18n/index.ts";
import { REVIEWERS_MAX, type ReviewOutcome } from "../../shared/reviews.ts";
import type { CardDetails, OntologyActionCardData, PreviewView } from "../../shared/cards/types.ts";
import { registerReviewCloseHook, startCardReview, type ReviewClosedInfo, type ReviewView } from "../engine/reviews.ts";
import { coreRow, getOntology } from "./defs.ts";
import { loadRuntime, type OntologyRuntime } from "./runtime.ts";
import { actionType, executeAction, planAction, type ActionArgs, type ActionPlan, type RuntimeAction } from "./actions.ts";
import { actionPreview, integrationActionPreview } from "./action-preview.ts";
import { platformName } from "./action-integration.ts";

export type ReviewerPick = { id: string; name: string };
/** 这次动作怎么走：reviewers 非空 = 提交评审；self = 定义要求评审、但没有别的评审人，改为本人强制确认 */
export type ReviewRoute = { reviewers: ReviewerPick[] } | { self: string };

const CONSOLE: Record<string, string> = { meta: "Meta 广告管理工具", google_ads: "Google Ads 后台" };

type Member = { id: string; name: string; email: string; role: Context["role"] };

async function membersOf(workspaceId: string): Promise<Member[]> {
  const ms = await repo(Memberships).find({ where: { workspaceId }, select: { userId: true, role: true } });
  const us = await repo(Users).find({ where: { id: In(ms.map((m) => m.userId).concat("-")) }, select: { id: true, name: true, email: true } });
  return ms.map((m) => {
    const u = us.find((x) => x.id === m.userId);
    return { id: m.userId, name: u?.name || u?.email || m.userId, email: u?.email ?? "", role: m.role as Context["role"] };
  });
}

/** 能管理（发布）这个本体资产的成员 */
async function managersOf(workspaceId: string, assetId: string, members: Member[]): Promise<Member[]> {
  const row = await repo(Assets).findOne({ where: { workspaceId, id: assetId } });
  if (!row) return [];
  const out: Member[] = [];
  for (const m of members) {
    if (m.role === "viewer") continue;
    const level = await permissionOf({ workspaceId, userId: m.id, role: m.role }, row as never);
    if (level === "manage") out.push(m);
  }
  return out;
}

/**
 * 评审人：review.reviewers 里的写法 → 成员。成员按 id、邮箱、名字（不分大小写）找；三种角色见文件头。
 * 去掉发起人自己（评审单不许请自己）、去重、最多 REVIEWERS_MAX 位。找不到的忽略。
 */
export async function resolveActionReviewers(ctx: Context, a: Pick<RuntimeAction, "ontologyId">, refs: string[]): Promise<ReviewerPick[]> {
  const members = await membersOf(ctx.workspaceId);
  const picked: Member[] = [];
  const add = (list: Member[]) => {
    for (const m of list) if (m.id !== ctx.userId && !picked.some((x) => x.id === m.id)) picked.push(m);
  };
  for (const raw of refs) {
    const r = raw.trim();
    if (r === "role:owner") add(members.filter((m) => m.role === "owner"));
    else if (r === "role:core_maintainer") {
      const core = await coreRow(ctx);
      if (core) add(await managersOf(ctx.workspaceId, core.id, members));
    } else if (r === "role:scenario_owner") {
      const row = await repo(Assets).findOne({ where: { workspaceId: ctx.workspaceId, id: a.ontologyId }, select: { id: true, ownerId: true } });
      if (row) add(members.filter((m) => m.id === row.ownerId));
    } else {
      const m = members.find((x) => x.id === r) ?? members.find((x) => x.email && x.email.toLowerCase() === r.toLowerCase()) ?? members.find((x) => x.name.toLowerCase() === r.toLowerCase());
      if (m) add([m]);
    }
  }
  return picked.slice(0, REVIEWERS_MAX).map((m) => ({ id: m.id, name: m.name }));
}

/** 计划要不要先请别人评审：没有 review 或条件不成立 → null；有别的评审人 → reviewers；没有 → self（本人强制确认） */
export async function reviewRoute(ctx: Context, a: RuntimeAction, plan: ActionPlan): Promise<ReviewRoute | null> {
  if (!plan.review || plan.errors.length) return null;
  const reviewers = await resolveActionReviewers(ctx, a, plan.review.reviewers);
  return reviewers.length ? { reviewers } : { self: plan.review.note };
}

/** 计划的指纹：对象版本、前后对比、关系、要调的集成与入参。通过后重新计划，不一致就是评审之后情况变了 */
export function planFingerprint(plan: ActionPlan): string {
  const r = plan.integrationRef;
  const body = {
    o: plan.object?._oid ?? null,
    v: plan.object?.version ?? null,
    c: plan.changes.map((c) => [c.property, c.before, c.after]),
    la: plan.linksAdded.map((p) => p.oid),
    lr: plan.linksRemoved.map((p) => p.oid),
    i: r ? [r.integrationId, r.action, r.input] : null,
  };
  return createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 32);
}

const runtimeIds = (rt: OntologyRuntime) => [...(rt.core && rt.coreBound ? [rt.core.id] : []), ...rt.scenarios.map((u) => u.id)];

async function userLocale(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return normalizeLocale(String(u?.locale ?? "")) ?? "zh";
}

/** 评审单与卡片的标题：「调整日预算「品牌词 B」」 */
export const actionReviewTitle = (a: Pick<RuntimeAction, "title">, plan: ActionPlan, locale: Locale) =>
  plan.object ? translate(locale, msg("{action}「{object}」"), { action: a.title, object: plan.object.title }) : a.title;

export type SubmitActionReviewOptions = {
  /** 来源会话与这一步（会话里那一步就是这张卡片，结论写回这个会话）；没有会话时传空串，stepId 自动生成 */
  sessionId: string;
  stepId?: string;
  agentId?: string;
  /** 谁发起的：agent / automation:<id> / app:<ref> */
  via: string;
  /** 已经解析好的评审人（reviewRoute 的结果）；不给时这里再解析 */
  reviewers?: ReviewerPick[];
  locale?: Locale;
};

/**
 * 把一次计划好的动作交给评审（plan.review 为真、没有 errors 时调）。返回评审单与会话里显示的卡片。
 * 没有别的评审人时抛 409（调用方应先用 reviewRoute 判断，改为本人确认）。
 */
export async function submitActionReview(ctx: Context, rt: OntologyRuntime, a: RuntimeAction, plan: ActionPlan, args: ActionArgs, o: SubmitActionReviewOptions): Promise<{ review: ReviewView; card: CardDetails }> {
  if (!plan.review) throw new ApiError(400, msg("这个动作这次不需要评审"), { code: "review_not_needed" });
  if (plan.errors.length) throw new ApiError(400, plan.errors[0].message, { params: plan.errors[0].params, code: "action_check" });
  const reviewers = o.reviewers ?? (await resolveActionReviewers(ctx, a, plan.review.reviewers));
  if (!reviewers.length) throw new ApiError(409, msg("没有别的评审人，改为请你确认"), { code: "no_reviewers" });
  const locale = o.locale ?? (await userLocale(ctx.userId));
  let preview: PreviewView;
  try {
    preview = a.kind === "integration" && plan.integrationRef ? await integrationActionPreview(ctx, a, plan, actionType(rt, a), {}) : actionPreview(a, plan, {});
  } catch {
    preview = actionPreview(a, plan, {});
  }
  // 只读：评审人不能改参数
  preview = { ...preview, editable: [], fields: {}, schema: {} };
  const data: OntologyActionCardData = {
    ontologyId: a.ontologyId,
    ids: runtimeIds(rt),
    action: a.name,
    title: a.title,
    ...(plan.object ? { objectTitle: plan.object.title } : {}),
    args: { ...(args.object ? { object: args.object } : {}), ...(args.toIds ? { toIds: args.toIds } : {}), ...(args.params ? { params: args.params } : {}) },
    preview,
    review: { note: plan.review.note, reviewers },
    via: o.via,
    ...(o.agentId ? { agentId: o.agentId } : {}),
    fingerprint: planFingerprint(plan),
  };
  const card = {
    kind: "card",
    v: 1,
    card: { type: "ontology_action", title: actionReviewTitle(a, plan, locale), data, sources: [], actions: [], warnings: [] },
    verification: { status: "no_numbers", checked: 0, unverified: [], invalidSources: [] },
  } as unknown as CardDetails;
  const stepId = o.stepId || `onto-action:${randomUUID().replaceAll("-", "")}`;
  const review = await startCardReview(
    ctx,
    { details: card, stepId, reviewers: reviewers.map((r) => ({ userId: r.id, required: false })), instructions: plan.review.note, ...(o.sessionId ? { session: { id: o.sessionId, agentId: o.agentId ?? "" } } : {}) },
    "server",
  );
  await audit(ctx, "ontology.action.review", plan.object?._oid ?? a.name, {
    phase: "submit",
    action: a.name,
    ontologyId: a.ontologyId,
    reviewId: review.id,
    reviewers: reviewers.map((r) => r.id),
    via: o.via,
    params: Object.keys(args.params ?? {}),
  });
  return { review, card };
}

// ---------------------------------------------------------------- 评审结束

const outcome = (status: ReviewOutcome["status"], message: string, params?: ReviewOutcome["params"]): { outcome: ReviewOutcome } => ({ outcome: { status, message, ...(params ? { params } : {}) } });

/** 运行者对动作作用的类型所在本体（与动作所在本体）有编辑权限 */
async function canEditAction(ctx: Context, rt: OntologyRuntime, a: RuntimeAction): Promise<boolean> {
  try {
    const t = actionType(rt, a);
    await getOntology(ctx, t.ontologyId, { need: "edit" });
    if (a.ontologyId !== t.ontologyId) await getOntology(ctx, a.ontologyId, { need: "edit" });
    return true;
  } catch {
    return false;
  }
}

/** 评审单关闭：通过就以发起人身份重新检查、执行；否则不执行。返回给评审汇总的 outcome */
export async function onActionReviewClosed(info: ReviewClosedInfo): Promise<{ outcome: ReviewOutcome }> {
  const data = info.card.card.data as OntologyActionCardData;
  const s = info.summary;
  const approvers = s.overall.filter((x) => x.verdict === "approve").map((x) => x.reviewer);
  const rejected = s.overall.some((x) => x.verdict === "reject");
  const sys: Context = { workspaceId: info.workspaceId, userId: info.createdBy, role: "owner", system: true };
  const closedAudit = (verdict: string, extra: Record<string, unknown> = {}) =>
    audit(sys, "ontology.action.review", String(data.args.object ?? data.action), { phase: "closed", action: data.action, reviewId: info.id, verdict, reason: s.reason, approvers, ...extra }).catch(() => undefined);
  if (rejected || !approvers.length || s.reason === "expired") {
    const verdict = rejected ? "reject" : s.reason === "expired" ? "expired" : "none";
    await closedAudit(verdict);
    if (rejected) return outcome("rejected", msg("评审人退回了，这次没有执行"));
    if (s.reason === "expired") return outcome("rejected", msg("到截止时间还没有人通过，这次没有执行"));
    return outcome("rejected", msg("评审结束时没有人通过，这次没有执行"));
  }
  // 以发起人的身份与凭据：仍是成员（不是查看者）
  let ctx: Context;
  try {
    ctx = { ...(await authorize(info.createdBy, info.workspaceId)), trusted: false };
  } catch {
    await closedAudit("approve", { executed: false, why: "initiator_gone" });
    return outcome("skipped", msg("评审通过了，但发起人已经不在这个工作空间，这次没有执行"));
  }
  if (ctx.role === "viewer") {
    await closedAudit("approve", { executed: false, why: "initiator_viewer" });
    return outcome("skipped", msg("评审通过了，但发起人现在只能查看，这次没有执行"));
  }
  const locale = await userLocale(info.createdBy);
  let rt: OntologyRuntime;
  let action: RuntimeAction | undefined;
  try {
    rt = await loadRuntime(ctx, { ids: data.ids, actions: [data.action] });
    action = rt.actions.get(data.action);
  } catch {
    action = undefined;
  }
  if (!action) {
    await closedAudit("approve", { executed: false, why: "action_gone" });
    return outcome("skipped", msg("评审通过了，但动作「{title}」已经不在本体的已发布版本里，这次没有执行"), { title: data.title });
  }
  if (!(await canEditAction(ctx, rt!, action))) {
    await closedAudit("approve", { executed: false, why: "no_permission" });
    return outcome("skipped", msg("评审通过了，但发起人已经没有编辑本体的权限，这次没有执行"));
  }
  const plan = await planAction(ctx, rt!, action, data.args);
  if (plan.errors.length) {
    const reasons = plan.errors.map((e) => translate(locale, e.message, e.params)).join(locale === "en" ? "; " : "；");
    await closedAudit("approve", { executed: false, why: "check" });
    return outcome("skipped", msg("评审通过了，但现在不满足执行条件，这次没有执行：{reasons}"), { reasons });
  }
  if (planFingerprint(plan) !== data.fingerprint) {
    await closedAudit("approve", { executed: false, why: "changed" });
    return outcome("skipped", msg("评审通过了，但「{title}」在评审期间变了，这次没有执行：请重新发起"), { title: plan.object?.title ?? data.title });
  }
  await closedAudit("approve", { executed: true });
  try {
    const out = await executeAction(ctx, rt!, action, plan, data.args, { actionId: info.id, via: `review:${info.id}`, audit: { reviewId: info.id, reviewers: approvers } });
    if (out.unknown) {
      const p = out.integration?.platform ?? "";
      return outcome("unknown", msg("评审通过了，已经调用了 {platform}，但结果不明：请到 {console} 核对，不要重复操作"), { platform: platformName(p), console: CONSOLE[p] ?? platformName(p) });
    }
    return plan.object
      ? outcome("done", msg("评审通过了，已执行：{action}「{object}」"), { action: action.title, object: plan.object.title })
      : outcome("done", msg("评审通过了，已执行：{action}"), { action: action.title });
  } catch (e) {
    const reason = e instanceof ApiError ? translate(locale, e.source, e.params) : e instanceof Error ? e.message : String(e);
    return outcome("failed", msg("评审通过了，但执行失败（没有重试）：{reason}"), { reason });
  }
}

registerReviewCloseHook("ontology_action", onActionReviewClosed);
