// 评审单（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §6）：把会话里的一张卡片交给同事评审，结论带回会话。
//
//   - 资产类型 review：主表照常（名称 = 卡片标题、所有者 = 发起人、默认私有），明细在 asset_reviews / review_reviewers /
//     review_responses（迁移 1758000030000），id 就是资产 id；每个评审人一条查看授权（asset_grants view）。
//   - 发起：用户在卡片上点「发起评审」（POST /reviews），或模型调 start_review（需要确认，确认卡里评审人 / 截止时间 / 说明可改）。
//   - 评审：评审人在 #/reviews/:id 逐项通过 / 退回 / 弃权、打星、批注，加整体意见；关闭前可以反复改。
//   - 关闭：必须评审的人都提交了（自动）、发起人手动、过了截止时间（保留期任务扫描 + 读的时候惰性检查）。
//     算汇总 → 写回来源会话：continueOnClose 且发起人仍能编辑会话时，以发起人身份发起一次运行（运行中排进 nextRun），
//     输入是「评审结束了，按评审结论修改。」+ 人话一行 + <review_result>；否则在会话里追加一条可见的「评审结论」消息
//     （role: custom, display: true，模型下一轮看得到）。会话正在别的实例上运行、写不进去时 deliveredAt 留空，
//     运行结束钩子 / 保留期任务 / 读评审单时再补写。
//   - 来源会话的状态条：review_updated 事件（会话有运行在跑时推到这次运行的事件流）+ GET /sessions/:id/reviews。
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThan, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetGrants, AssetReviews, Memberships, Notifications, ReviewResponses, ReviewReviewers, Sessions, Users, type ReviewDetailRow } from "../db/entities.ts";
import { ApiError, audit, authorize, fail, now, ownSession, requireRun, transaction, type Context } from "../store";
import { createAsset, getAsset, onPurge } from "../assets/repo";
import { notify } from "../assets/notifications";
import { emit } from "../runtime";
import { log } from "../log";
import { findCard } from "./cards/actions";
import { onRunFinished } from "./run-hooks";
import { normalizeLocale, translate, type Locale } from "../../shared/i18n/index.ts";
import type { CardDetails } from "../../shared/cards/types.ts";
import {
  REVIEW_DEFAULT_DUE_MS,
  REVIEW_INSTRUCTIONS_MAX,
  REVIEW_MAX_DUE_MS,
  REVIEW_RESPONDED_MERGE_MS,
  REVIEW_RESULT_TYPE,
  REVIEWERS_MAX,
  buildReviewResultText,
  isReviewableCard,
  isServerReviewCard,
  reviewHasStars,
  reviewItemsOf,
  reviewResponsesError,
  summarizeReview,
  type ReviewCloseReason,
  type ReviewItem,
  type ReviewOutcome,
  type ReviewResponseInput,
  type ReviewStatus,
  type ReviewSummary,
} from "../../shared/reviews.ts";

export type StartReviewInput = {
  sessionId: string;
  stepId: string;
  reviewers: { userId: string; required?: boolean }[];
  dueAt?: number;
  instructions?: string;
  continueOnClose?: boolean;
};

export type ReviewView = {
  id: string;
  name: string;
  status: ReviewStatus;
  sessionId: string;
  stepId: string;
  agentId: string;
  card: CardDetails;
  items: ReviewItem[];
  stars: boolean;
  instructions: string;
  dueAt: number;
  continueOnClose: boolean;
  createdBy: { id: string; name: string };
  createdAt: number;
  closedAt: number | null;
  closedBy: string | null;
  reviewers: { userId: string; name: string; required: boolean; respondedAt: number | null }[];
  /** 发起人 / 有管理权限的人看到全部；评审人在关闭前只看到自己的 */
  responses: { userId: string; itemId: string; verdict: string; score: number | null; comment: string; updatedAt: number }[];
  summary: ReviewSummary | null;
  me: { isReviewer: boolean; canRespond: boolean; canClose: boolean };
};

/** 来源会话状态条用的一行：卡片下方「评审中 · n/total」 */
export type SessionReview = { id: string; stepId: string; status: ReviewStatus; responded: number; total: number; dueAt: number };

const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });

async function names(ids: string[]): Promise<Map<string, string>> {
  const rows = await repo(Users).find({ where: { id: In([...new Set(ids)].concat("-")) }, select: { id: true, name: true, email: true } });
  return new Map(rows.map((u) => [u.id, u.name || u.email]));
}

async function rowOf(ctx: Context, id: string): Promise<ReviewDetailRow> {
  const r = await repo(AssetReviews).findOneBy({ id, workspaceId: ctx.workspaceId });
  if (!r) fail(404, "评审单不存在");
  return r!;
}

/** 这张卡片有没有在评审中（一张卡片同时只能有一张进行中的评审单） */
async function openReviewOf(workspaceId: string, sessionId: string, stepId: string) {
  return repo(AssetReviews).findOneBy({ workspaceId, sessionId, stepId, status: "open" });
}

/** 推给来源会话：有运行在跑时发到它的事件流（前端状态条据此更新）；没有运行时前端在页面里轮询 */
async function emitUpdate(workspaceId: string, reviewId: string): Promise<void> {
  try {
    const r = await repo(AssetReviews).findOneBy({ id: reviewId });
    if (!r) return;
    const s = await repo(Sessions).findOne({ where: { id: r.sessionId }, select: { id: true, activeRun: true } });
    if (!s?.activeRun || s.activeRun.startsWith("nav:")) return;
    const rs = await repo(ReviewReviewers).findBy({ reviewId });
    emit(systemCtx(workspaceId), s.activeRun, "review_updated", { reviewId, stepId: r.stepId, responded: rs.filter((x) => x.respondedAt).length, total: rs.length, status: r.status });
  } catch (e) {
    log.warn("review_updated 推送失败", { err: e });
  }
}

/**
 * 评审单关闭时按来源卡片类型执行的钩子（在写回会话之前）：例如本体变更清单把通过的条目写进草稿的 reviewed（server/ontology/change-review.ts）。
 * 钩子出错只记日志，不影响关闭与写回。
 */
export type ReviewClosedInfo = { id: string; workspaceId: string; sessionId: string; stepId: string; createdBy: string; card: CardDetails; summary: ReviewSummary };
/** 钩子可以返回评审后服务端做了什么（outcome）：写进汇总（写回会话时多一行）、带进 review_closed 通知（data.outcome = 状态） */
export type ReviewCloseHookResult = { outcome?: ReviewOutcome } | void;
const closeHooks = new Map<string, (info: ReviewClosedInfo) => Promise<ReviewCloseHookResult>>();
export function registerReviewCloseHook(cardType: string, fn: (info: ReviewClosedInfo) => Promise<ReviewCloseHookResult>): void {
  closeHooks.set(cardType, fn);
}

/** 发起评审（用户在卡片上发起，或 start_review 在确认后执行）。返回评审单 */
export async function startReview(ctx: Context, input: StartReviewInput, via: "user" | "tool" = "user"): Promise<ReviewView> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  requireRun(ctx);
  const s = await ownSession(ctx, input.sessionId, "edit");
  const { details } = await findCard(ctx, s.id, input.stepId);
  return createReview(ctx, { ...input, sessionId: s.id, agentId: s.agentId, details }, via);
}

/**
 * 服务端生成的卡片发起评审：
 * - 不在会话里（例如本体页「待处理」清单的本体变更，计划 M2-5）：stepId 是来源自己的标识（同一个标识同时只有一张进行中的评审单），
 *   结论不写回会话，只走关闭钩子与通知；
 * - 在会话里（session，本体动作的主管评审，计划 P1 N4，via = "server"）：卡片是这次工具调用的结果（stepId = toolCallId），
 *   结论（含关闭钩子的 outcome）写回这个会话，不接着运行（continueOnClose = false）。
 */
export async function startCardReview(
  ctx: Context,
  input: Omit<StartReviewInput, "sessionId" | "continueOnClose"> & { details: CardDetails; session?: { id: string; agentId: string } },
  via: "user" | "server" = "user",
): Promise<ReviewView> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  requireRun(ctx);
  const { session, ...rest } = input;
  return createReview(ctx, { ...rest, sessionId: session?.id ?? "", agentId: session?.agentId ?? "", continueOnClose: false }, via);
}

async function createReview(ctx: Context, input: StartReviewInput & { agentId: string; details: CardDetails }, via: "user" | "tool" | "server"): Promise<ReviewView> {
  const s = { id: input.sessionId, agentId: input.agentId };
  const details = input.details;
  if (!isReviewableCard(details.card.type)) fail(400, "这类卡片不能发起评审");
  // 本体动作的评审只能由服务端发起（通过会执行动作）：不能在卡片上、或让模型再发起一次
  if (isServerReviewCard(details.card.type) && via !== "server") fail(400, "这类卡片不能发起评审");
  const reviewers = input.reviewers ?? [];
  if (!reviewers.length) fail(400, "至少选一位评审人");
  if (reviewers.length > REVIEWERS_MAX) fail(400, "评审人最多 {n} 位", { n: REVIEWERS_MAX });
  if (new Set(reviewers.map((r) => r.userId)).size !== reviewers.length) fail(400, "评审人重复了");
  if (reviewers.some((r) => r.userId === ctx.userId)) fail(400, "不能请自己评审");
  // 评审人必须是工作空间成员；任何角色都可以（含查看者：评审只是表达意见，不执行任何东西）
  const members = new Set((await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, userId: In(reviewers.map((r) => r.userId)) }, select: { userId: true } })).map((m) => m.userId));
  if (reviewers.some((r) => !members.has(r.userId))) fail(400, "评审人必须是当前工作空间的成员");
  const t = now();
  const dueAt = input.dueAt ?? t + REVIEW_DEFAULT_DUE_MS;
  if (!Number.isFinite(dueAt) || dueAt <= t + 60_000) fail(400, "截止时间要晚于现在");
  if (dueAt > t + REVIEW_MAX_DUE_MS) fail(400, "截止时间最多在 30 天后");
  const instructions = (input.instructions ?? "").trim();
  if ([...instructions].length > REVIEW_INSTRUCTIONS_MAX) fail(400, "说明最多 {n} 字", { n: REVIEW_INSTRUCTIONS_MAX });
  if (await openReviewOf(ctx.workspaceId, s.id, input.stepId)) fail(409, "这张卡片已经在评审中");
  const id = `review_${randomUUID().replaceAll("-", "")}`;
  const name = Array.from(details.card.title).slice(0, 120).join("") || "review";
  const items = reviewItemsOf(details.card);
  await transaction(async () => {
    await createAsset(ctx, "review", name, { sessionId: s.id, stepId: input.stepId, cardType: details.card.type }, { id, locatorId: id, visibility: "private" });
    await repo(AssetReviews).insert({
      id,
      workspaceId: ctx.workspaceId,
      sessionId: s.id,
      stepId: input.stepId,
      agentId: s.agentId,
      snapshot: JSON.stringify(details),
      items: JSON.stringify(items),
      instructions,
      status: "open",
      dueAt,
      continueOnClose: input.continueOnClose !== false,
      closedAt: null,
      closedBy: null,
      summary: null,
      deliveredAt: null,
      createdBy: ctx.userId,
      createdAt: t,
      updatedAt: t,
    });
    await repo(ReviewReviewers).insert(reviewers.map((r) => ({ reviewId: id, userId: r.userId, required: r.required !== false, respondedAt: null, reviewerKind: "member" })));
    await repo(AssetGrants).insert(reviewers.map((r) => ({ assetId: id, userId: r.userId, permission: "view", grantedBy: ctx.userId, createdAt: t })));
  });
  for (const r of reviewers) await notify({ workspaceId: ctx.workspaceId, userId: r.userId, actorId: ctx.userId, kind: "review_requested", assetId: id, data: { name, assetKind: "review", dueAt } });
  await audit(ctx, "review.create", id, { reviewId: id, sessionId: s.id, stepId: input.stepId, reviewers: reviewers.map((r) => ({ userId: r.userId, required: r.required !== false })), dueAt, continueOnClose: input.continueOnClose !== false, via });
  await emitUpdate(ctx.workspaceId, id);
  // 「等你处理」里的参考：对照团队的「策略与原则」在后台先写好（不阻塞发起；没有策略不调模型，server/decisions/review-reference.ts）
  void import("../decisions/review-reference.ts").then((m) => m.queueReviewReferences(ctx.workspaceId, id)).catch(() => undefined);
  return getReview(ctx, id);
}

/** 读评审单（要能查看这个资产：发起人、评审人、被分享的人）；过了截止时间的先关掉 */
export async function getReview(ctx: Context, id: string): Promise<ReviewView> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  const asset = await getAsset(ctx, id, { kinds: ["review"], withData: false });
  let r = await rowOf(ctx, id);
  if (r.status === "open" && r.dueAt <= now()) {
    await closeReview(systemCtx(ctx.workspaceId), id, "expired").catch(() => undefined);
    r = await rowOf(ctx, id);
  } else if (r.status === "closed" && !r.deliveredAt) await deliverReviewResult(r.workspaceId, id);
  const reviewers = await repo(ReviewReviewers).findBy({ reviewId: id });
  const all = await repo(ReviewResponses).findBy({ reviewId: id });
  const who = await names([r.createdBy, ...reviewers.map((x) => x.userId)]);
  const isReviewer = reviewers.some((x) => x.userId === ctx.userId);
  const canClose = r.createdBy === ctx.userId || asset.permission === "manage";
  const card = JSON.parse(r.snapshot) as CardDetails;
  return {
    id,
    name: asset.name,
    status: r.status as ReviewStatus,
    sessionId: r.sessionId,
    stepId: r.stepId,
    agentId: r.agentId,
    card,
    items: JSON.parse(r.items) as ReviewItem[],
    stars: reviewHasStars(card.card),
    instructions: r.instructions,
    dueAt: Number(r.dueAt),
    continueOnClose: !!r.continueOnClose,
    createdBy: { id: r.createdBy, name: who.get(r.createdBy) ?? "" },
    createdAt: Number(r.createdAt),
    closedAt: r.closedAt == null ? null : Number(r.closedAt),
    closedBy: r.closedBy,
    reviewers: reviewers.map((x) => ({ userId: x.userId, name: who.get(x.userId) ?? x.userId, required: !!x.required, respondedAt: x.respondedAt == null ? null : Number(x.respondedAt) })),
    responses: all
      .filter((x) => canClose || x.userId === ctx.userId)
      .map((x) => ({ userId: x.userId, itemId: x.itemId, verdict: x.verdict, score: x.score == null ? null : Number(x.score), comment: x.comment, updatedAt: Number(x.updatedAt) })),
    summary: r.summary ? (JSON.parse(r.summary) as ReviewSummary) : null,
    me: { isReviewer, canRespond: isReviewer && r.status === "open", canClose: canClose && r.status === "open" },
  };
}

/** 评审人提交（整体替换自己的意见）；必须评审的人都提交了就自动关闭 */
export async function submitReviewResponses(ctx: Context, id: string, responses: ReviewResponseInput[]): Promise<ReviewView> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  await getAsset(ctx, id, { kinds: ["review"], withData: false });
  let r = await rowOf(ctx, id);
  if (r.status === "open" && r.dueAt <= now()) {
    await closeReview(systemCtx(ctx.workspaceId), id, "expired").catch(() => undefined);
    r = await rowOf(ctx, id);
  }
  const me = await repo(ReviewReviewers).findOneBy({ reviewId: id, userId: ctx.userId });
  if (!me) fail(403, "你不是这张评审单的评审人");
  if (r.status !== "open") fail(409, "评审已经结束，不能再提交");
  const card = JSON.parse(r.snapshot) as CardDetails;
  const decisive = isServerReviewCard(card.card.type);
  const err = reviewResponsesError(JSON.parse(r.items), responses, { stars: reviewHasStars(card.card), decisive });
  if (err) fail(400, err.key, err.params);
  const t = now();
  await transaction(async () => {
    await repo(ReviewResponses).delete({ reviewId: id, userId: ctx.userId });
    await repo(ReviewResponses).insert(
      responses.map((x) => ({ reviewId: id, userId: ctx.userId, itemId: x.itemId, verdict: x.verdict, score: x.score ?? null, comment: (x.comment ?? "").trim(), updatedAt: t })),
    );
    await repo(ReviewReviewers).update({ reviewId: id, userId: ctx.userId }, { respondedAt: t });
    await repo(AssetReviews).update({ id }, { updatedAt: t });
  });
  await notifyResponded(ctx, r);
  await emitUpdate(ctx.workspaceId, id);
  const reviewers = await repo(ReviewReviewers).findBy({ reviewId: id });
  const required = reviewers.filter((x) => x.required);
  // 要做决定的评审（本体动作）：第一位评审人给出结论就结束；其余：必须评审的人都提交了
  if (decisive || (required.length ? required : reviewers).every((x) => x.respondedAt)) await closeReview(systemCtx(ctx.workspaceId), id, "all_responded").catch((e) => {
    if (!(e instanceof ApiError && e.status === 409)) throw e;
  });
  return getReview(ctx, id);
}

/**
 * 撤回我的意见（「等你处理」里拍板后的撤回，server/decisions/sources/review.ts）：评审还开着时删掉我的意见、回到没提交的状态；结束了 409。
 */
export async function withdrawReviewResponses(ctx: Context, id: string): Promise<void> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  const r = await rowOf(ctx, id);
  const me = await repo(ReviewReviewers).findOneBy({ reviewId: id, userId: ctx.userId });
  if (!me) fail(403, "你不是这张评审单的评审人");
  if (r.status !== "open") fail(409, "评审已经结束，不能撤回");
  await transaction(async () => {
    await repo(ReviewResponses).delete({ reviewId: id, userId: ctx.userId });
    await repo(ReviewReviewers).update({ reviewId: id, userId: ctx.userId }, { respondedAt: null });
    await repo(AssetReviews).update({ id }, { updatedAt: now() });
  });
  await emitUpdate(ctx.workspaceId, id);
}

/** review_responded：通知发起人，同一评审单 10 分钟内（还没读）合并成一条 */
async function notifyResponded(ctx: Context, r: ReviewDetailRow): Promise<void> {
  if (r.createdBy === ctx.userId) return;
  const name = (await getAsset(systemCtx(r.workspaceId), r.id, { withData: false })).name;
  try {
    const recent = await repo(Notifications).findOne({
      where: { workspaceId: r.workspaceId, userId: r.createdBy, kind: "review_responded", assetId: r.id, readAt: IsNull(), createdAt: MoreThan(now() - REVIEW_RESPONDED_MERGE_MS) },
      order: { createdAt: "DESC" },
    });
    if (recent) {
      const data = JSON.parse(recent.data || "{}") as { actors?: string[] };
      const actors = [...new Set([...(data.actors ?? []), ctx.userId])];
      await repo(Notifications).update({ id: recent.id }, { actorId: ctx.userId, createdAt: now(), data: JSON.stringify({ ...data, name, assetKind: "review", actors, count: actors.length }) });
      return;
    }
  } catch (e) {
    log.warn("合并评审通知失败", { err: e });
  }
  await notify({ workspaceId: r.workspaceId, userId: r.createdBy, actorId: ctx.userId, kind: "review_responded", assetId: r.id, data: { name, assetKind: "review", actors: [ctx.userId], count: 1 } });
}

/**
 * 关闭评审单：手动（发起人或有管理权限的人）、全部必须评审的人都提交了、过了截止时间。算汇总、写回来源会话、通知。
 * 已经不是 open 的 409。
 */
export async function closeReview(ctx: Context, id: string, reason: ReviewCloseReason): Promise<ReviewView | null> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  if (!ctx.system) {
    const a = await getAsset(ctx, id, { kinds: ["review"], withData: false });
    const r0 = await rowOf(ctx, id);
    if (r0.createdBy !== ctx.userId && a.permission !== "manage") fail(403, "只有发起人可以结束评审");
  }
  const r = await rowOf(ctx, id);
  if (r.status !== "open") fail(409, "评审已经结束");
  const reviewers = await repo(ReviewReviewers).findBy({ reviewId: id });
  const responses = await repo(ReviewResponses).findBy({ reviewId: id });
  const who = await names(reviewers.map((x) => x.userId));
  const summary = summarizeReview({
    reason,
    items: JSON.parse(r.items),
    reviewers: reviewers.map((x) => ({ userId: x.userId, name: who.get(x.userId) ?? x.userId, respondedAt: x.respondedAt })),
    responses: responses.map((x) => ({ userId: x.userId, itemId: x.itemId, verdict: x.verdict, score: x.score == null ? null : Number(x.score), comment: x.comment })),
  });
  const t = now();
  const changed = await repo(AssetReviews).update({ id, status: "open" }, { status: "closed", closedAt: t, closedBy: ctx.system ? "system" : ctx.userId, summary: JSON.stringify(summary), updatedAt: t });
  if (!changed.affected) fail(409, "评审已经结束");
  const hook = closeHooks.get(String(r.snapshot ? (JSON.parse(r.snapshot) as CardDetails).card.type : ""));
  let outcome: ReviewOutcome | undefined;
  if (hook)
    try {
      outcome = (await hook({ id, workspaceId: r.workspaceId, sessionId: r.sessionId, stepId: r.stepId, createdBy: r.createdBy, card: JSON.parse(r.snapshot) as CardDetails, summary }))?.outcome;
    } catch (e) {
      log.warn("评审关闭钩子失败", { reviewId: id, err: e });
    }
  // 钩子说了做了什么：写进汇总（写回会话、评审单、评审结论卡都看得到）
  if (outcome) {
    summary.outcome = outcome;
    await repo(AssetReviews).update({ id }, { summary: JSON.stringify(summary) });
  }
  const name = (await getAsset(systemCtx(r.workspaceId), id, { withData: false })).name;
  const actor = ctx.system ? "" : ctx.userId;
  for (const u of new Set([r.createdBy, ...reviewers.map((x) => x.userId)]))
    await notify({ workspaceId: r.workspaceId, userId: u, actorId: actor, kind: "review_closed", assetId: id, data: { name, assetKind: "review", reason, ...(outcome ? { outcome: outcome.status } : {}) } });
  await audit(ctx.system ? { ...ctx, userId: "system" } : ctx, "review.close", id, { reviewId: id, sessionId: r.sessionId, reason, responded: summary.responded, total: summary.total });
  await deliverReviewResult(r.workspaceId, id);
  await emitUpdate(r.workspaceId, id);
  return ctx.system ? null : getReview(ctx, id);
}

/** 撤销评审（发起人或有管理权限的人）：不汇总、不写回会话，通知评审人 */
export async function cancelReview(ctx: Context, id: string): Promise<ReviewView> {
  if (ctx.apiKeyId) fail(403, "评审单需要登录 Kumi");
  const a = await getAsset(ctx, id, { kinds: ["review"], withData: false });
  const r = await rowOf(ctx, id);
  if (r.createdBy !== ctx.userId && a.permission !== "manage") fail(403, "只有发起人可以撤销评审");
  const t = now();
  const changed = await repo(AssetReviews).update({ id, status: "open" }, { status: "cancelled", closedAt: t, closedBy: ctx.userId, updatedAt: t });
  if (!changed.affected) fail(409, "评审已经结束");
  const reviewers = await repo(ReviewReviewers).findBy({ reviewId: id });
  for (const x of reviewers) await notify({ workspaceId: r.workspaceId, userId: x.userId, actorId: ctx.userId, kind: "review_closed", assetId: id, data: { name: a.name, assetKind: "review", reason: "cancelled" } });
  await audit(ctx, "review.close", id, { reviewId: id, sessionId: r.sessionId, reason: "cancelled" });
  await emitUpdate(r.workspaceId, id);
  return getReview(ctx, id);
}

/** 来源会话里每张卡片的评审状态（状态条）：看得到会话的人都能看到计数 */
export async function sessionReviews(ctx: Context, sessionId: string): Promise<SessionReview[]> {
  const rows = await repo(AssetReviews).find({ where: { workspaceId: ctx.workspaceId, sessionId }, order: { createdAt: "ASC" } });
  if (!rows.length) return [];
  const reviewers = await repo(ReviewReviewers).findBy({ reviewId: In(rows.map((r) => r.id)) });
  return rows.map((r) => {
    const rs = reviewers.filter((x) => x.reviewId === r.id);
    const expired = r.status === "open" && Number(r.dueAt) <= now();
    return { id: r.id, stepId: r.stepId, status: (expired ? "closed" : r.status) as ReviewStatus, responded: rs.filter((x) => x.respondedAt).length, total: rs.length, dueAt: Number(r.dueAt) };
  });
}

async function userLocale(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return normalizeLocale(String(u?.locale ?? "")) ?? "zh";
}

/**
 * 把评审结论写回来源会话（关闭后调用；也用于补写）。先用 deliveredAt 占住，写不进去就放开，下次再试。
 * 返回是否已经写进去。
 */
export async function deliverReviewResult(workspaceId: string, id: string): Promise<boolean> {
  const r = await repo(AssetReviews).findOneBy({ id });
  if (!r || r.status !== "closed" || r.deliveredAt || !r.summary) return !!r?.deliveredAt;
  const claim = await repo(AssetReviews).update({ id, deliveredAt: IsNull() }, { deliveredAt: now() });
  if (!claim.affected) return true;
  const release = () => repo(AssetReviews).update({ id }, { deliveredAt: null }).catch(() => undefined);
  try {
    const s = await repo(Sessions).findOneBy({ id: r.sessionId, workspaceId });
    if (!s) return true; // 来源会话已经删掉：没有地方可写，只发通知
    const initiator = await authorize(r.createdBy, workspaceId).catch(() => null);
    const locale = await userLocale(r.createdBy);
    const title = (JSON.parse(r.snapshot) as CardDetails).card.title;
    const text = buildReviewResultText({ reviewId: id, stepId: r.stepId, title, summary: JSON.parse(r.summary), locale });
    // 以发起人身份接着运行：发起人仍是成员（不是查看者）、仍能编辑会话、会话没归档
    let canContinue = false;
    if (r.continueOnClose && initiator && initiator.role !== "viewer" && !s.archived)
      canContinue = await ownSession(initiator, s.id, "edit").then(() => true, () => false);
    if (canContinue) {
      await continueSession(initiator!, s.id, s.agentId, `${translate(locale, "评审结束了，按评审结论修改。")}\n${text}`);
      return true;
    }
    const message = { role: "custom" as const, customType: REVIEW_RESULT_TYPE, content: text, display: true, timestamp: Date.now() };
    if (!(await appendResult(initiator ?? systemCtx(workspaceId), s.id, s.agentId, s.activeRun, message))) {
      await release();
      return false;
    }
    return true;
  } catch (e) {
    log.warn("评审结论写回会话失败，稍后重试", { reviewId: id, err: e });
    await release();
    return false;
  }
}

/** 会话空闲：以发起人身份发起一次运行；正在运行：排进这次运行的 nextRun（harness 的队列，本次运行结束后作为新一轮开始） */
async function continueSession(ctx: Context, sessionId: string, agentId: string, input: string): Promise<void> {
  const { runWithHarness, steerKumiRun } = await import("./wiring");
  const active = (await repo(Sessions).findOne({ where: { id: sessionId }, select: { id: true, activeRun: true } }))?.activeRun;
  if (active && !active.startsWith("nav:")) {
    try {
      await steerKumiRun(ctx, active, input, "nextRun");
      return;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
  }
  try {
    await runWithHarness(ctx, agentId, sessionId, { kind: "prompt", text: input });
  } catch (e) {
    // 刚好有运行起来了：排进它的 nextRun
    const now2 = (await repo(Sessions).findOne({ where: { id: sessionId }, select: { id: true, activeRun: true } }))?.activeRun;
    if (e instanceof ApiError && e.status === 409 && now2 && !now2.startsWith("nav:")) await steerKumiRun(ctx, now2, input, "nextRun");
    else throw e;
  }
}

/** 追加可见的「评审结论」消息：经 durable 宿主提交（空闲时立即落进记录，运行中排到下一个边界），不需要等运行结束 */
async function appendResult(ctx: Context, sessionId: string, _agentId: string, _activeRun: string | null, message: any): Promise<boolean> {
  const { appendDurableNote } = await import("./durable/write.ts");
  await appendDurableNote(ctx.workspaceId, sessionId, message);
  return true;
}

/** 保留期任务：关掉过了截止时间的评审单，补写没写进会话的结论。返回关掉了几张 */
export async function sweepReviews(at = now()): Promise<number> {
  let n = 0;
  const due = await repo(AssetReviews).find({ where: { status: "open", dueAt: LessThan(at) }, select: { id: true, workspaceId: true }, take: 200 });
  for (const r of due)
    try {
      await closeReview(systemCtx(r.workspaceId), r.id, "expired");
      n++;
    } catch {
      /* 刚好被别人关了 */
    }
  const pending = await repo(AssetReviews).find({ where: { status: "closed", deliveredAt: IsNull() }, select: { id: true, workspaceId: true }, take: 200 });
  for (const r of pending) await deliverReviewResult(r.workspaceId, r.id);
  return n;
}

// 会话的运行结束了：补写这个会话里还没写进去的评审结论（会话当时在别的实例上运行、或被占着）
onRunFinished(async (e) => {
  const pending = await repo(AssetReviews).find({ where: { workspaceId: e.workspaceId, sessionId: e.sessionId, status: "closed", deliveredAt: IsNull() }, select: { id: true } });
  for (const r of pending) await deliverReviewResult(e.workspaceId, r.id);
});

// 彻底删除评审单：明细一并删掉
onPurge("review", async (_ctx, a) => {
  await repo(ReviewResponses).delete({ reviewId: a.id });
  await repo(ReviewReviewers).delete({ reviewId: a.id });
  await repo(AssetReviews).delete({ id: a.id });
});
