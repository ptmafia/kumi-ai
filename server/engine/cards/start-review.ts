// start_review：把会话里的一张卡片交给同事评审（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §6.2）。
// 会通知别人，所以需要确认：确认卡上是「评审单的样子」（哪张卡片、评审人、截止时间、说明），这三项是 editable——
// 与写操作的「修改后执行」同一套（审批钩子存预览、decision 带 args、harness 再校验一次后用改后的参数执行）。
// 只在 Agent 开着交互卡片、而且这次运行有人能回答时提供（server/engine/interactive.ts）。
import { type KumiTool } from "../agent-types.ts";
import { Type } from "typebox";
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Memberships, Users } from "../../db/entities.ts";
import { findCard } from "./actions";
import { canonicalStepId } from "./sources";
import { startReview } from "../reviews";
import { REVIEW_DEFAULT_DUE_MS, REVIEWERS_MAX, isReviewableCard } from "../../../shared/reviews.ts";
import type { PreviewView } from "../../../shared/cards/types.ts";
import type { ToolContext } from "../tools";

export const START_REVIEW = "start_review";

const params = Type.Object({
  stepId: Type.String({ description: "要评审的卡片：show_card 结果开头 [step:…] 里的 id" }),
  reviewerIds: Type.Optional(Type.Array(Type.String(), { maxItems: REVIEWERS_MAX, description: "评审人：成员的 id、邮箱或名字；不知道时留空，由用户在确认卡里选" })),
  dueAt: Type.Optional(Type.String({ description: "截止时间（ISO 8601，带时区）；不写默认 2 天后" })),
  instructions: Type.Optional(Type.String({ maxLength: 2000, description: "给评审人的说明：看什么、按什么标准" })),
});
type Args = { stepId: string; reviewerIds?: string[]; dueAt?: string; instructions?: string };

// i18n-ignore：给模型看的工具说明
const DESCRIPTION = [
  "把会话里的一张卡片（compare 选稿、checklist 清单、meta_ad / google_ad / email / channel_post 预览，以及 save_ontology / propose_ontology_changes / show_ontology_changes 的本体变更清单——按组评，通过的写回本体草稿）交给同事评审：评审人逐项通过 / 退回 / 弃权、打星、批注，结束后结论自动写回这个会话（<review_result>），默认让你按结论接着改。",
  "用在涉及品牌、法务、价格，或用户提到要请主管 / 法务 / 同事看的时候；用户自己能定的直接在卡片上选，不要发起评审。",
  "调用后会先请用户确认（评审人、截止时间、说明都能在确认卡里改），确认后才通知评审人。不知道评审人是谁时 reviewerIds 留空，让用户在确认卡里选。",
  "发起后不要等结论：告诉用户已经发出、谁在评审、截止时间，然后结束这一轮。",
].join("\n");

type Member = { id: string; name: string; email: string };

/** 模型写的卡片编号（短编号 s4 或真实调用号）→ 真实调用号（评审单、会话里的步骤都按真实调用号） */
const cardStepId = async (tc: ToolContext, id: unknown) => (typeof id === "string" && id ? canonicalStepId(tc, id).catch(() => id) : String(id ?? ""));

/**
 * 发起评审前的检查（按卡片类型登记）：返回一句话就不发起评审、不弹确认卡，把这句话作为工具错误交给模型。
 * 本体变更清单：工作空间里只有运行者自己能发布这个本体时，评审没人可找——请用户在「待处理」里直接通过（真实模型走查 9 严重 5，server/ontology/change-review.ts）。
 */
type ReviewGuard = (tc: ToolContext, card: { type: string; title: string; data?: unknown }) => Promise<string | null>;
const guards = new Map<string, ReviewGuard>();
export function registerReviewGuard(cardType: string, fn: ReviewGuard): void {
  guards.set(cardType, fn);
}

/**
 * 这次 start_review 现在不该发起的原因（没有时 null）：确认卡出来之前就判定得了的都在这里拦（界面扫描 I6：以前对 table 卡片先弹确认卡，
 * 用户点了允许才报「不能评审」，白确认一次）。拦下时不弹确认卡，执行时把原因作为工具错误交给模型。
 *   - 找不到这张卡片（stepId 不对）；
 *   - 卡片类型不能评审；
 *   - 截止时间不是合法时间；
 *   - 按卡片类型登记的检查（本体变更清单：只有运行者自己能发布时评审没人可找）。
 * 评审人不认识 / 没写不在这里拦：确认卡里能选。
 */
export async function reviewBlocked(tc: ToolContext, raw: unknown): Promise<string | null> {
  const args = (raw ?? {}) as Args;
  let card: { type: string; title: string; data?: unknown };
  try {
    card = (await findCard(tc.ctx, tc.sessionId, await cardStepId(tc, args.stepId))).details.card as { type: string; title: string; data?: unknown };
  } catch (e) {
    // 只有「确实没有这张卡片」（findCard 的 400）才在确认前拦；读库出错之类的临时错误照常走确认卡，执行时再查（不能因此跳过确认）
    if ((e as { status?: number }).status !== 400) return null;
    // i18n-ignore：给模型看的工具错误
    return `找不到要评审的卡片（stepId「${String(args.stepId ?? "")}」）：stepId 用 show_card 结果开头 [step:…] 里的 id。${e instanceof Error ? e.message : ""}`.trim();
  }
  // i18n-ignore：给模型看的工具错误
  if (!isReviewableCard(card.type)) return `「${card.title}」是 ${card.type} 卡片，不能评审；只有 compare、checklist、渠道预览卡片与本体变更清单能评审`;
  // i18n-ignore：给模型看的工具错误
  if (args.dueAt && !Number.isFinite(Date.parse(args.dueAt))) return `截止时间「${args.dueAt}」不是合法的时间，用 ISO 8601（例如 2026-10-10T18:00:00+08:00）`;
  const g = guards.get(card.type);
  try {
    return g ? await g(tc, card) : null;
  } catch {
    return null; // 检查本身出错：不拦，执行时照常校验
  }
}

async function membersOf(workspaceId: string): Promise<Member[]> {
  const ms = await repo(Memberships).find({ where: { workspaceId }, select: { userId: true } });
  const us = await repo(Users).find({ where: { id: In(ms.map((m) => m.userId).concat("-")) }, select: { id: true, name: true, email: true } });
  return us.map((u) => ({ id: u.id, name: u.name, email: u.email }));
}

/** 评审人：按 id、邮箱、名字（不分大小写）找成员；找不到的原样列出 */
function resolveReviewers(members: Member[], refs: string[]): { found: Member[]; unknown: string[] } {
  const found: Member[] = [];
  const unknown: string[] = [];
  for (const raw of refs) {
    const r = raw.trim();
    const m = members.find((x) => x.id === r) ?? members.find((x) => x.email.toLowerCase() === r.toLowerCase()) ?? members.find((x) => x.name.toLowerCase() === r.toLowerCase());
    if (m) {
      if (!found.some((f) => f.id === m.id)) found.push(m);
    } else if (r) unknown.push(r);
  }
  return { found, unknown };
}

/** 确认卡上的预览：哪张卡片、评审人（名字）、截止时间、说明；三项可改 */
export async function startReviewPreview(tc: ToolContext, raw: unknown): Promise<PreviewView | undefined> {
  const args = (raw ?? {}) as Args;
  let card: { type: string; title: string } = { type: "", title: args.stepId };
  try {
    card = (await findCard(tc.ctx, tc.sessionId, await cardStepId(tc, args.stepId))).details.card;
  } catch {
    /* 卡片找不到：执行时会报错，预览照样给出 */
  }
  const { found, unknown } = resolveReviewers(await membersOf(tc.ctx.workspaceId), args.reviewerIds ?? []);
  return {
    component: "review",
    data: {
      card: { type: card.type, title: card.title },
      reviewers: found.map((m) => ({ userId: m.id, name: m.name || m.email, email: m.email })),
      unknownReviewers: unknown,
      reviewerIds: args.reviewerIds ?? [],
      dueAt: args.dueAt ?? null,
      instructions: args.instructions ?? "",
    },
    impact: [],
    editable: ["/reviewerIds", "/dueAt", "/instructions"],
    schema: params as unknown as Record<string, unknown>,
    fields: { reviewerIds: "/reviewerIds", dueAt: "/dueAt", instructions: "/instructions" },
    warnings: [],
  };
}

export function startReviewTool(): KumiTool<ToolContext, typeof params> {
  return {
    name: START_REVIEW,
    label: "发起评审",
    description: DESCRIPTION,
    parameters: params,
    executionMode: "sequential",
    async execute(_toolCallId, p, _onUpdate, tc, _invocation, context) {
      context.abortSignal?.throwIfAborted();
      const blocked = await reviewBlocked(tc, p);
      // i18n-ignore：给模型看的工具错误
      if (blocked) throw new Error(blocked);
      const { found, unknown } = resolveReviewers(await membersOf(tc.ctx.workspaceId), p.reviewerIds ?? []);
      if (unknown.length) throw new Error(`这些评审人不是工作空间成员：${unknown.join("、")}。请用户在确认卡里选评审人后再试`);
      if (!found.length) throw new Error("还没有选评审人：请用户在确认卡里选好评审人后再发起");
      // 卡片类型、截止时间在 reviewBlocked 里查过（确认前）；确认卡里改过的截止时间同样过了一遍（执行用的是改后的参数）
      const dueAt = p.dueAt ? Date.parse(p.dueAt) : undefined;
      const review = await startReview(tc.ctx, { sessionId: tc.sessionId, stepId: await cardStepId(tc, p.stepId), reviewers: found.map((m) => ({ userId: m.id, required: true })), dueAt: dueAt ?? Date.now() + REVIEW_DEFAULT_DUE_MS, instructions: p.instructions ?? "" }, "tool");
      const out = {
        started: true,
        reviewId: review.id,
        card: review.name,
        reviewers: review.reviewers.map((r) => r.name),
        dueAt: new Date(review.dueAt).toISOString(),
        note: "评审已发出。结论会在评审结束后写回这个会话（<review_result>），不用等，告诉用户谁在评审、截止时间即可。",
      };
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: { kind: "review_started", reviewId: review.id } };
    },
  };
}
