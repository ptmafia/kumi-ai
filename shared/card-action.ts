// 卡片动作（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.6）：用户在卡片上的选择、打星、批注、逐条采纳 / 忽略，
// 连同按钮作为下一条用户消息发给 Agent。消息 = 一行给人看的话（按发送人语言）+ <card_action> JSON 块（给模型）。
// 前后端共用：服务端生成与校验，前端显示时剥掉 JSON 块（与 <references> 同一种写法；先剥附件块，再剥引用块和卡片动作块）。
// 卡片按钮从不直接执行工具：要执行的事由 Agent 在下一轮调工具完成，照常走确认与审计。
import { translate, type Locale } from "./i18n/index.ts";
import { msg } from "./i18n/index.ts";
import { actionableChecklistItems, type CardAction, type ResolvedCard } from "./cards/types.ts";

export type CardActionState = {
  /** 选中的行 / 版本 id */
  selected?: string[];
  /** 打的星（1–5），按版本 id */
  scores?: Record<string, number>;
  /** 逐条批注（≤ 500 字），按版本 / 条目 id */
  comments?: Record<string, string>;
  /** 清单逐条采纳 / 忽略 */
  decisions?: Record<string, "accept" | "ignore">;
};
export type CardActionRequest = { stepId: string; actionId: string; state: CardActionState };

export const CARD_ACTION_COMMENT_MAX = 500;

const BLOCK_START = "\n\n<card_action>\n";
const BLOCK_END = "\n</card_action>";

/** 卡片里能被选择 / 批注的条目：表格的行（有 id 列用 id，否则序号）、对比的版本、清单的条目 */
export function cardItems(card: ResolvedCard): { id: string; title: string }[] {
  const d = card.data as any;
  if (card.type === "table") {
    const first = d.columns?.[0]?.key;
    return (d.rows ?? []).map((r: any, i: number) => ({ id: r.id !== undefined && r.id !== null ? String(r.id) : String(i), title: String(first ? (r[first] ?? i + 1) : i + 1) }));
  }
  if (card.type === "compare") return (d.items ?? []).map((x: any) => ({ id: String(x.id), title: String(x.title ?? x.text ?? x.id) }));
  // 清单的通过项（severity ok）不用人处理
  if (card.type === "checklist") return actionableChecklistItems(d.items ?? []).map((x: any) => ({ id: String(x.id), title: String(x.text ?? x.id) }));
  return [];
}

/** 校验卡片动作的状态：返回错误文案（msg 源文案，调用方 fail 出去），没问题返回 null */
export function cardActionError(card: ResolvedCard, actionId: string, state: CardActionState): { key: string; params?: Record<string, string | number> } | null {
  const action = card.actions.find((a) => a.id === actionId);
  if (!action || action.kind !== "reply") return { key: msg("这个按钮不在卡片上") };
  const ids = new Set(cardItems(card).map((i) => i.id));
  const keys = [...(state.selected ?? []), ...Object.keys(state.scores ?? {}), ...Object.keys(state.comments ?? {}), ...Object.keys(state.decisions ?? {})];
  const unknown = keys.find((k) => !ids.has(k));
  if (unknown !== undefined) return { key: msg("卡片里没有「{id}」"), params: { id: unknown } };
  const d = card.data as any;
  const single = (card.type === "table" && d.select === "single") || (card.type === "compare" && (d.select ?? "single") === "single");
  if (single && (state.selected?.length ?? 0) > 1) return { key: msg("这张卡片只能选一项") };
  if (action.requires === "selection" && !state.selected?.length) return { key: msg("请先在卡片上选择") };
  for (const v of Object.values(state.scores ?? {})) if (!Number.isInteger(v) || v < 1 || v > 5) return { key: msg("打分只能是 1–5 星") };
  for (const c of Object.values(state.comments ?? {})) if (typeof c !== "string" || [...c].length > CARD_ACTION_COMMENT_MAX) return { key: msg("每条批注最多 {n} 字"), params: { n: CARD_ACTION_COMMENT_MAX } };
  return null;
}

/** 给人看的那一行（按发送人语言） */
export function cardActionLine(card: ResolvedCard, action: CardAction, state: CardActionState, locale: Locale): string {
  const titleOf = new Map(cardItems(card).map((i) => [i.id, i.title]));
  const name = (id: string) => titleOf.get(id) ?? id;
  const q = (s: string) => translate(locale, "「{name}」", { name: s });
  const parts = [translate(locale, "点了「{label}」", { label: action.label })];
  if (state.selected?.length) parts.push(translate(locale, "选了{items}", { items: state.selected.map((id) => q(name(id))).join("") }));
  for (const [id, n] of Object.entries(state.scores ?? {})) parts.push(translate(locale, "{item} {n} 星", { item: q(name(id)), n }));
  const decided = Object.values(state.decisions ?? {});
  if (decided.length)
    parts.push(translate(locale, "采纳 {accepted} 条、忽略 {ignored} 条", { accepted: decided.filter((x) => x === "accept").length, ignored: decided.filter((x) => x === "ignore").length }));
  for (const [id, c] of Object.entries(state.comments ?? {})) if (c.trim()) parts.push(translate(locale, "{item}批注：{comment}", { item: q(name(id)), comment: c.trim() }));
  return parts.join(translate(locale, "；"));
}

/** 完整的用户消息：人话一行（+ 用户补的一句）+ <card_action> 块 */
export function buildCardActionMessage(o: { card: ResolvedCard; request: CardActionRequest; input?: string; locale: Locale }): string {
  const action = o.card.actions.find((a) => a.id === o.request.actionId)!;
  const line = cardActionLine(o.card, action, o.request.state, o.locale);
  const titleOf = new Map(cardItems(o.card).map((i) => [i.id, i.title]));
  const block = {
    stepId: o.request.stepId,
    card: o.card.title,
    action: { id: action.id, label: action.label },
    ...(o.request.state.selected?.length ? { selected: o.request.state.selected.map((id) => ({ id, title: titleOf.get(id) ?? id })) } : {}),
    ...(o.request.state.scores && Object.keys(o.request.state.scores).length ? { scores: o.request.state.scores } : {}),
    ...(o.request.state.comments && Object.keys(o.request.state.comments).length ? { comments: o.request.state.comments } : {}),
    ...(o.request.state.decisions && Object.keys(o.request.state.decisions).length ? { decisions: o.request.state.decisions } : {}),
  };
  const head = o.input?.trim() ? `${line}\n${o.input.trim()}` : line;
  return `${head}${BLOCK_START}${JSON.stringify(block).replaceAll("</card_action>", "<\\/card_action>")}${BLOCK_END}`;
}

export type CardActionBlock = { stepId: string; card: string; action: { id: string; label: string } };

/** 从（已剥掉附件与引用块的）用户消息正文里剥掉卡片动作块 */
export function stripCardActionBlock(text: string): { text: string; action?: CardActionBlock } {
  const i = text.lastIndexOf(BLOCK_START);
  if (i < 0 || !text.trimEnd().endsWith(BLOCK_END.trim())) return { text };
  try {
    const action = JSON.parse(text.slice(i + BLOCK_START.length, text.trimEnd().length - BLOCK_END.trim().length).trim()) as CardActionBlock;
    return { text: text.slice(0, i), action };
  } catch {
    return { text };
  }
}
