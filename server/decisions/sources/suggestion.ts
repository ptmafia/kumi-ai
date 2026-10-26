/**
 * 「等你处理」的来源：建议补上（kind suggestion，流 g；契约 docs/superpowers/specs/2026-10-26-decision-contract.md，设计 docs/superpowers/specs/2026-10-26-g-design.md §4）。
 *
 * 只给所有者（花积分、占名额、接平台要所有者定）；过了门槛的前 3 条（server/suggestions/service.ts openSuggestions）。
 * 字段：title 要补什么 · blocker 为什么（几次、谁问到，不摘原话；上次没建成的先写这个）· recommendation.text 补上之后 · reason 你要做的 + Kumi 会做的 · source 花多少
 * （写法在 server/suggestions/copy.ts，对话里「现在补上」展开的三行是同一份）。
 * 按钮：补上（主）·［看板：改成每周一发给你］· 先不（30 天，自己的冷却）· 不再提。看板名额 / 条件不够时不放「补上」，主按钮换成「改成每周一发给你」。
 */
import { In } from "typeorm";
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionAction, type DecisionItem, type DecisionText } from "../../../shared/decisions.ts";
import { suggestionScore, suggestionTitle, type SuggestionKind } from "../../../shared/suggestions.ts";
import { repo } from "../../db/data-source.ts";
import { Suggestions, Users } from "../../db/entities.ts";
import { fail, type Context } from "../../store.ts";
import { registerDecisionSource } from "../registry.ts";
import { cooldownUntil, openSuggestions, type OpenSuggestion } from "../../suggestions/service.ts";
import { reconcileSuggestions, startFill, stopOrUndoFill } from "../../suggestions/fill.ts";
import { fillable, offerOf } from "../../suggestions/copy.ts";

/** 别人的名字（最多 3 个，最近的在前；名字是用户内容，只进参数） */
async function othersOf(ids: string[], me: string): Promise<string> {
  const uniq = [...new Set(ids.filter((id) => id !== me))].slice(0, 3);
  const users = uniq.length ? await repo(Users).find({ where: { id: In(uniq) }, select: { id: true, name: true, email: true } }) : [];
  return uniq.map((id) => users.find((u) => u.id === id)?.name || users.find((u) => u.id === id)?.email?.split("@")[0] || "—").join(", ");
}

/** 为什么（第二行）：上次没建成 / 学一下的出处 / 谁说过想要 / 这周几次、谁问到 */
async function blockerOf(x: OpenSuggestion, me: string): Promise<DecisionText> {
  const d = x.detail;
  if (x.row.status === "failed") return dt(msg("上次没建成 · 再试会从头来，原因在上次的搭建会话里"));
  if (d.via?.title) return dt(msg("学一下读到「{title}」要用它"), { title: d.via.title });
  if (x.row.wishedBy && x.facts.week < 2 && x.facts.users < 2) return x.row.wishedBy === me ? dt(msg("你说过想要")) : dt(msg("{name} 说过想要"), { name: await othersOf([x.row.wishedBy], me) });
  const ids = x.hits.map((h) => h.userId).reverse();
  const names = await othersOf(ids, me);
  const meToo = ids.includes(me);
  const missing = x.row.kind === "connection" || x.row.kind === "action";
  if (x.facts.week >= 2) {
    const p = { n: x.facts.week, names };
    if (missing) return !names ? dt(msg("这周 {n} 次答不了 · 都是你问的"), p) : meToo ? dt(msg("这周 {n} 次答不了 · 你和 {names}"), p) : dt(msg("这周 {n} 次答不了 · {names}"), p);
    return !names ? dt(msg("这周问到 {n} 次 · 都是你问的"), p) : meToo ? dt(msg("这周问到 {n} 次 · 你和 {names}"), p) : dt(msg("这周问到 {n} 次 · {names}"), p);
  }
  return meToo ? dt(msg("最近 30 天你和 {names} 都碰到"), { names }) : dt(msg("最近 30 天 {names} 都碰到"), { names });
}

async function itemOf(ctx: Context, x: OpenSuggestion, now: number): Promise<DecisionItem> {
  const kind = x.row.kind as SuggestionKind;
  const d = x.detail;
  const offer = await offerOf(ctx, kind, d, now);
  const actions: DecisionAction[] = [
    ...(offer.canFill ? [{ id: "fill", label: x.row.status === "failed" ? dt(msg("再试")) : dt(msg("补上")), undo: "revert" as const }] : []),
    ...(kind === "dashboard" ? [{ id: "as_report", label: dt(msg("改成每周一发给你")), undo: "revert" as const }] : []),
    { id: "not_now", label: dt(msg("先不")), undo: "revert" },
    { id: "mute", label: dt(msg("不再提")), undo: "revert" },
  ];
  const mine = [...x.hits].reverse().find((h) => h.userId === ctx.userId && h.sessionId && !h.runId.startsWith("learn:"));
  return {
    id: `suggestion:${x.row.id}`,
    kind: "suggestion",
    urgency: "later",
    title: suggestionTitle(kind, d),
    blocker: await blockerOf(x, ctx.userId),
    since: x.hits[0]?.at ?? Number(x.row.since),
    score: suggestionScore(x.facts),
    recommendation: { text: offer.after, reason: offer.todo, source: offer.cost, actionId: offer.canFill ? "fill" : "as_report" },
    actions,
    ...(mine ? { link: { name: "chat" as const, sessionId: mine.sessionId } } : {}),
  };
}

const rowOf = async (ctx: Context, itemId: string) => {
  const r = await repo(Suggestions).findOne({ where: { id: itemId.replace(/^suggestion:/, ""), workspaceId: ctx.workspaceId } });
  if (!r) fail(404, "这条建议已经不在了");
  return r!;
};

/** 这个人现在能拍板的建议（决策台的 list；对话里「现在补上」也按它判断条件） */
export async function listSuggestionItems(ctx: Context, now: number): Promise<DecisionItem[]> {
  if (ctx.role !== "owner") return [];
  let open = await openSuggestions(ctx.workspaceId, now);
  // 先核对一遍：正在补的补上了没有（授权填好、自动发布后不一定有新的一轮）；连接 / 动作可能已经被别的路补上了（所有者在对话里直接点了「连接 X」）
  await reconcileSuggestions(ctx.workspaceId, now, { open: open.map((x) => x.row) });
  open = await openSuggestions(ctx.workspaceId, now);
  return Promise.all(open.filter((x) => fillable(x.row.kind as SuggestionKind, x.detail)).map((x) => itemOf(ctx, x, now)));
}

registerDecisionSource({
  kind: "suggestion",
  list: (ctx, now) => listSuggestionItems(ctx, now),
  async decide(ctx, { item, action, receiptId, now }) {
    const row = await rowOf(ctx, item.id);
    const back = { label: dt(msg("撤销")), data: { suggestionId: row.id, op: action.id } };
    if (action.id === "not_now" || action.id === "mute") {
      const r = await repo(Suggestions).update(
        { id: row.id, workspaceId: ctx.workspaceId, status: In(["open", "failed"]) },
        action.id === "not_now" ? { status: "dismissed", until: cooldownUntil(now), decidedBy: ctx.userId, decidedAt: now } : { status: "muted", decidedBy: ctx.userId, decidedAt: now },
      );
      if (!r.affected) fail(409, "这件事已经处理过了，或者已经不需要你定了");
      return action.id === "not_now" ? { done: dt(msg("先不：30 天内不再提这件")), revert: back } : { done: dt(msg("不再提这件了：在「工作空间设置 → 个性化」里能恢复")), revert: back };
    }
    if (action.id === "fill" || action.id === "as_report") return startFill(ctx, row, action.id, receiptId, now);
    fail(400, "没有这个选项");
  },
  async revert(ctx, { data, receipt }) {
    const x = (data ?? {}) as { suggestionId?: string; op?: string };
    if (x.op === "not_now" || x.op === "mute") {
      // 只撤这一次「先不 / 不再提」：之后已经在设置里恢复、又补上了的不动
      await repo(Suggestions).update({ id: String(x.suggestionId), workspaceId: ctx.workspaceId, status: x.op === "not_now" ? "dismissed" : "muted" }, { status: "open", until: null, decidedBy: null, decidedAt: null });
      return { done: dt(msg("已恢复，这件回到清单")) };
    }
    return stopOrUndoFill(ctx, { suggestionId: x.suggestionId, receiptId: receipt.id });
  },
});
