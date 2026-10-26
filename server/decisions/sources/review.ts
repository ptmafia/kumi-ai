/**
 * 「等你处理」· 评审：我是评审人、还没提交、评审单还开着、没过截止。
 * 不写推荐（对照策略判断通过 / 退回给不出可信的固定写法，见设计「不做什么」）；按钮：通过 / 退回并写意见 / 打开评审。
 * 撤回：评审还开着时撤回我的意见（要做决定的评审——本体动作——第一位给出结论就结束，不能撤回，按钮不给撤回）。
 */
import { In, IsNull, MoreThan } from "typeorm";
import { msg } from "../../../shared/i18n/index.ts";
import { isServerReviewCard } from "../../../shared/reviews.ts";
import { dt, type DecisionItem } from "../../../shared/decisions.ts";
import { repo } from "../../db/data-source.ts";
import { AssetReviews, Assets, ReviewReviewers, Users } from "../../db/entities.ts";
import { registerDecisionSource } from "../registry.ts";
import { json } from "./common.ts";

registerDecisionSource({
  kind: "review",
  async list(ctx, now) {
    // 我还没提交的评审（全部，不先截断），分批对到这个工作空间里还开着、没过截止的
    const mine = (await repo(ReviewReviewers).find({ where: { userId: ctx.userId, respondedAt: IsNull() }, select: { reviewId: true } })).map((x) => x.reviewId);
    const open: { id: string; createdAt: number; createdBy: string; dueAt: number; snapshot: string }[] = [];
    for (let i = 0; i < mine.length && open.length < 100; i += 500)
      open.push(...(await repo(AssetReviews).find({ where: { id: In(mine.slice(i, i + 500)), workspaceId: ctx.workspaceId, status: "open", dueAt: MoreThan(now) }, select: { id: true, createdAt: true, createdBy: true, dueAt: true, snapshot: true } })));
    if (!open.length) return [];
    const names = new Map((await repo(Assets).find({ where: { id: In(open.map((r) => r.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    const who = new Map((await repo(Users).find({ where: { id: In([...new Set(open.map((r) => r.createdBy))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return open
      .filter((r) => names.has(r.id))
      .map((r): DecisionItem => {
        // 要做决定的评审（本体动作）：第一位给出结论就执行写操作——通过也先等 5 秒；其余评审开着时能撤回意见
        const decisive = isServerReviewCard(json<{ card?: { type?: string } }>(r.snapshot, {}).card?.type ?? "");
        const undo = decisive ? ("delay" as const) : ("revert" as const);
        return {
          id: `review:${r.id}`,
          kind: "review",
          urgency: "blocking",
          title: dt(msg("decisions::{who}请你评审：{name}"), { who: who.get(r.createdBy) ?? "", name: names.get(r.id)! }),
          // 不写推荐：评审要你看方案再定，Kumi 不替你判断（主按钮是「打开评审」）
          blocker: dt(msg("decisions::评审 · {who}在等你的意见 · Kumi 不替你判断，先看方案再定"), { who: who.get(r.createdBy) ?? "" }),
          since: Number(r.createdAt),
          expiresAt: Number(r.dueAt),
          score: 65,
          actions: [
            { id: "open", label: dt(msg("decisions::打开评审")), undo: "none", primary: true, open: { name: "review", reviewId: r.id } },
            { id: "approve", label: dt(msg("decisions::通过")), undo },
            { id: "reject", label: dt(msg("decisions::退回并写意见")), undo, input: { placeholder: dt(msg("decisions::写下要改什么")), required: true, submit: dt(msg("decisions::退回")), hint: dt(msg("decisions::意见会交给发起人，评审结束前你还能撤回")) } },
          ],
          link: { name: "review", reviewId: r.id },
        };
      });
  },
  async decide(ctx, { item, action, input }) {
    const id = item.id.slice("review:".length);
    const { submitReviewResponses } = await import("../../engine/reviews.ts");
    const view = await submitReviewResponses(ctx, id, [{ itemId: "", verdict: action.id === "reject" ? "reject" : "approve", ...(input ? { comment: input } : {}) }]);
    const done = action.id === "reject" ? dt(msg("decisions::已退回，意见交给了发起人")) : dt(msg("decisions::已通过"));
    return view.status === "open" ? { done, revert: { label: dt(msg("decisions::撤回我的意见")), data: { reviewId: id } } } : { done };
  },
  async revert(ctx, { data }) {
    const { withdrawReviewResponses } = await import("../../engine/reviews.ts");
    await withdrawReviewResponses(ctx, String((data as { reviewId?: string })?.reviewId ?? ""));
    return { done: dt(msg("decisions::已撤回意见，评审还在等你")) };
  },
});
