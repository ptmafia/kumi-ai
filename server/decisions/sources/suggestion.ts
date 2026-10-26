/**
 * 「等你处理」的来源：建议补上（kind suggestion，流 g；契约 docs/superpowers/specs/2026-10-26-decision-contract.md，设计 docs/superpowers/specs/2026-10-26-g-design.md §4）。
 *
 * 只给所有者（花积分、占名额、接平台要所有者定）；过了门槛的前 3 条（server/suggestions/service.ts openSuggestions）。
 * 字段：title 要补什么 · blocker 为什么（几次、几个人，不摘原话）· recommendation.text 补上之后 · reason 你要做的 + Kumi 会做的 · source 花多少。
 * 按钮：补上（主）·［看板：改成每周一发给你］· 先不（30 天，自己的冷却）· 不再提。看板名额 / 条件不够时不放「补上」，主按钮换成「改成每周一发给你」。
 */
import { msg } from "../../../shared/i18n/index.ts";
import { dt, type DecisionAction, type DecisionItem, type DecisionText } from "../../../shared/decisions.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import { suggestionScore, suggestionTitle, type SuggestionDetail, type SuggestionKind } from "../../../shared/suggestions.ts";
import { repo } from "../../db/data-source.ts";
import { Suggestions, Users } from "../../db/entities.ts";
import { fail, type Context } from "../../store.ts";
import { registerDecisionSource } from "../registry.ts";
import { cooldownUntil, openSuggestions, type OpenSuggestion } from "../../suggestions/service.ts";
import { reconcileSuggestions, startFill, stopOrUndoFill } from "../../suggestions/fill.ts";
import { appSlot, estimateCredits } from "../../suggestions/cost.ts";

const AFTER: Record<SuggestionKind, (d: SuggestionDetail) => DecisionText> = {
  connection: (d) => dt(msg("补上之后：问到 {platform} 的花费、效果能直接答，和别的平台放在一起比"), { platform: platformLabel(d.platform, d.term) }),
  action: (d) => (d.integrationName && d.actionTitle ? dt(msg("补上之后：Kumi 能在「{name}」上{action}，每次仍要你确认"), { name: d.integrationName, action: d.actionTitle }) : dt(msg("补上之后：Kumi 能做「{term}」，每次仍要你确认"), { term: d.term })),
  dashboard: (d) => dt(msg("补上之后：「{term}」做成看板，打开就看到，不用再问"), { term: d.term }),
  report: (d) => dt(msg("补上之后：每周一 9:00 把「{term}」发给你，不用再问"), { term: d.term }),
  skill: (d) => dt(msg("补上之后：以后说一声，Kumi 就按「{term}」这套步骤做"), { term: d.term }),
};
const TODO: Record<SuggestionKind, (d: SuggestionDetail) => DecisionText> = {
  connection: (d) => dt(msg("你要做的：在 {platform} 授权一次，约 1 分钟。接上、加进团队口径、核对一次数，Kumi 来"), { platform: platformLabel(d.platform, d.term) }),
  action: () => dt(msg("你要做的：平台要更大权限时重新授权一次。补上写动作、预演一次（不真改），Kumi 来")),
  dashboard: () => dt(msg("你要做的：不用做什么。取数、做页面、发布前核对每个数，Kumi 来")),
  report: () => dt(msg("你要做的：不用做什么。建好后先跑一次给你看")),
  skill: () => dt(msg("你要做的：不用做什么。写好技能、按它走一遍，Kumi 来")),
};

async function nameOf(userId: string): Promise<string> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email?.split("@")[0] || "—";
}

/** 为什么（第二行）：学一下的出处 / 谁说过想要 / 这周几次几个人 */
async function blockerOf(x: OpenSuggestion, me: string): Promise<DecisionText> {
  const d = x.detail;
  if (d.via?.title) return dt(msg("建议补上 · 学一下读到「{title}」要用它"), { title: d.via.title });
  if (x.row.wishedBy && x.facts.week < 2 && x.facts.users < 2) return x.row.wishedBy === me ? dt(msg("建议补上 · 你说过想要")) : dt(msg("建议补上 · {name} 说过想要"), { name: await nameOf(x.row.wishedBy) });
  const missing = x.row.kind === "connection" || x.row.kind === "action";
  if (x.facts.week >= 2) return missing ? dt(msg("建议补上 · 这周 {n} 次答不了 · {users} 个人"), { n: x.facts.week, users: x.facts.users }) : dt(msg("建议补上 · 这周问到 {n} 次 · {users} 个人"), { n: x.facts.week, users: x.facts.users });
  return dt(msg("建议补上 · 最近 30 天 {users} 个人都碰到"), { users: x.facts.users });
}

async function itemOf(ctx: Context, x: OpenSuggestion, now: number): Promise<DecisionItem> {
  const kind = x.row.kind as SuggestionKind;
  const d = x.detail;
  const n = await estimateCredits(ctx.workspaceId, kind === "dashboard" ? "dashboard" : kind, now);
  let canFill = true;
  let source: DecisionText;
  if (kind === "dashboard") {
    const slot = await appSlot(ctx);
    canFill = slot.ok;
    source = !slot.ok
      ? slot.why === "slots"
        ? dt(msg("看板要 1 个应用名额，已用 {used} / {limit}；改成每周一发给你不占名额"), { used: slot.used, limit: slot.limit ?? 0 })
        : dt(msg("这个空间还做不了看板（应用发布或执行服务还没开）；改成每周一发给你"))
      : slot.limit === null
        ? dt(msg("约 {n} 积分，一次性 · 占 1 个应用名额"), { n })
        : dt(msg("约 {n} 积分，一次性 · 占 1 个应用名额（已用 {used} / {limit}）"), { n, used: slot.used, limit: slot.limit });
  } else if (kind === "report") source = dt(msg("每次发送约 {n} 积分 · 不占套餐名额"), { n });
  else source = dt(msg("约 {n} 积分，一次性 · 不占套餐名额"), { n });
  const actions: DecisionAction[] = [
    ...(canFill ? [{ id: "fill", label: dt(msg("补上")), undo: "revert" as const }] : []),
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
    recommendation: { text: canFill ? AFTER[kind](d) : AFTER.report(d), reason: canFill ? TODO[kind](d) : TODO.report(d), source, actionId: canFill ? "fill" : "as_report" },
    actions,
    ...(mine ? { link: { name: "chat" as const, sessionId: mine.sessionId } } : {}),
  };
}

const rowOf = async (ctx: Context, itemId: string) => {
  const r = await repo(Suggestions).findOne({ where: { id: itemId.replace(/^suggestion:/, ""), workspaceId: ctx.workspaceId } });
  if (!r) fail(404, "这条建议已经不在了");
  return r!;
};

registerDecisionSource({
  kind: "suggestion",
  async list(ctx, now) {
    if (ctx.role !== "owner") return [];
    let open = await openSuggestions(ctx.workspaceId, now);
    // 先核对一遍：正在补的补上了没有（授权填好、自动发布后不一定有新的一轮）；连接 / 动作可能已经被别的路补上了（所有者在对话里直接点了「连接 X」）
    await reconcileSuggestions(ctx.workspaceId, now, { open: open.map((x) => x.row) });
    if (open.some((x) => x.row.kind === "connection" || x.row.kind === "action")) open = await openSuggestions(ctx.workspaceId, now);
    return Promise.all(open.map((x) => itemOf(ctx, x, now)));
  },
  async decide(ctx, { item, action, receiptId, now }) {
    const row = await rowOf(ctx, item.id);
    const back = { label: dt(msg("撤销")), data: { suggestionId: row.id, op: action.id } };
    if (action.id === "not_now") {
      await repo(Suggestions).update({ id: row.id, workspaceId: ctx.workspaceId }, { status: "dismissed", until: cooldownUntil(now), decidedBy: ctx.userId, decidedAt: now });
      return { done: dt(msg("先不：30 天内不再提这件")), revert: back };
    }
    if (action.id === "mute") {
      await repo(Suggestions).update({ id: row.id, workspaceId: ctx.workspaceId }, { status: "muted", decidedBy: ctx.userId, decidedAt: now });
      return { done: dt(msg("不再提这件了：在「设置 → 个性化」里能恢复")), revert: back };
    }
    if (action.id === "fill" || action.id === "as_report") return startFill(ctx, row, action.id, receiptId, now);
    fail(400, "没有这个选项");
  },
  async revert(ctx, { data }) {
    const x = (data ?? {}) as { suggestionId?: string; op?: string };
    if (x.op === "not_now" || x.op === "mute") {
      await repo(Suggestions).update({ id: String(x.suggestionId), workspaceId: ctx.workspaceId }, { status: "open", until: null, decidedBy: null, decidedAt: null });
      return { done: dt(msg("已恢复，这件回到清单")) };
    }
    return stopOrUndoFill(ctx, { suggestionId: x.suggestionId });
  },
});
