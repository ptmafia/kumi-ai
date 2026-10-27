/**
 * 「等你处理」· 评审：我是评审人、还没提交、评审单还开着、没过截止。
 * 不写推荐（Kumi 不替你判断）；有生效的「策略与原则」时附一句参考（p2，review-reference.ts：模型对照策略写，只是参考、不改按钮）。
 * 按钮：通过 / 退回并写意见 / 打开评审。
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
import { activeStrategies, REF_REFRESH_MS, REF_STRATEGY_WAIT_MS, reviewReference } from "../review-reference.ts";
import type { Locale } from "../../../shared/i18n/index.ts";

/** 这个人上一次列出时有参考还在生成（清单带 refreshIn，界面过几秒再取） */
const pendingFor = new Map<string, boolean>();
async function localeOf(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return u?.locale === "en" || u?.locale === "ja" ? u.locale : "zh";
}

registerDecisionSource({
  kind: "review",
  async list(ctx, now) {
    // 我还没提交的评审（全部，不先截断），分批对到这个工作空间里还开着、没过截止的
    const mine = (await repo(ReviewReviewers).find({ where: { userId: ctx.userId, respondedAt: IsNull() }, select: { reviewId: true } })).map((x) => x.reviewId);
    const open: { id: string; createdAt: number; createdBy: string; dueAt: number; snapshot: string; instructions: string }[] = [];
    for (let i = 0; i < mine.length && open.length < 100; i += 500)
      open.push(...(await repo(AssetReviews).find({ where: { id: In(mine.slice(i, i + 500)), workspaceId: ctx.workspaceId, status: "open", dueAt: MoreThan(now) }, select: { id: true, createdAt: true, createdBy: true, dueAt: true, snapshot: true, instructions: true } })));
    pendingFor.delete(`${ctx.workspaceId}:${ctx.userId}`);
    if (!open.length) return [];
    // 参考：对照团队的「策略与原则」（不等模型，没有就先不写；server/decisions/review-reference.ts）
    // 读策略最多等 1 秒：冷启动的大本体可能很慢，这里不能拖住整类评审（超过 8 秒会变成「取不到」）；没读完先不写参考，读完的留给下一次
    let pending = false;
    const strategies = await Promise.race([activeStrategies(ctx, now), new Promise<null>((r) => setTimeout(() => r(null), REF_STRATEGY_WAIT_MS).unref?.())]).then((x) => {
      if (x === null) pending = true;
      return x ?? [];
    });
    const locale = strategies.length ? await localeOf(ctx.userId) : "zh";
    const names = new Map((await repo(Assets).find({ where: { id: In(open.map((r) => r.id)), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    const who = new Map((await repo(Users).find({ where: { id: In([...new Set(open.map((r) => r.createdBy))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const items = open
      .filter((r) => names.has(r.id))
      .map((r): DecisionItem => {
        // 要做决定的评审（本体动作）：第一位给出结论就执行写操作——通过也先等 5 秒；其余评审开着时能撤回意见
        const decisive = isServerReviewCard(json<{ card?: { type?: string } }>(r.snapshot, {}).card?.type ?? "");
        const undo = decisive ? ("delay" as const) : ("revert" as const);
        const ref = reviewReference(ctx, { id: r.id, name: names.get(r.id)!, instructions: r.instructions ?? "", snapshot: r.snapshot }, locale, strategies, now);
        pending ||= ref.pending;
        const who0 = who.get(r.createdBy) ?? "";
        return {
          id: `review:${r.id}`,
          kind: "review",
          urgency: "blocking",
          title: dt(msg("decisions::{who}请你评审：{name}"), { who: who.get(r.createdBy) ?? "", name: names.get(r.id)! }),
          // 不写推荐：评审要你看方案再定，Kumi 不替你判断（主按钮是「打开评审」）；有参考时这句落款写在参考框里
          blocker: ref.ref ? dt(msg("decisions::评审 · {who}在等你的意见"), { who: who0 }) : dt(msg("decisions::评审 · {who}在等你的意见 · Kumi 不替你判断，先看方案再定"), { who: who0 }),
          ...(ref.ref ? { reference: ref.ref } : {}),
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
    if (pending) pendingFor.set(`${ctx.workspaceId}:${ctx.userId}`, true);
    return items;
  },
  refreshIn(ctx) {
    return pendingFor.get(`${ctx.workspaceId}:${ctx.userId}`) ? REF_REFRESH_MS : undefined;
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
