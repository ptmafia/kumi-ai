// 卡片动作与卡片存档的服务端（spec §3.6）：按 stepId 找到会话里 show_card 的结果，校验动作与状态，生成用户消息。
import { fail, type Context } from "../../store";
import { readSessionDetail } from "../session-read";
import { buildCardActionMessage, cardActionError, type CardActionRequest } from "../../../shared/card-action.ts";
import type { CardDetails } from "../../../shared/cards/types.ts";
import type { Locale } from "../../../shared/i18n/index.ts";
import { SHOW_CARD } from "./sources";

/** 结果里带卡片的工具：show_card，以及服务端生成卡片的本体变更清单（计划 M2-5） */
export const CARD_TOOLS = new Set([SHOW_CARD, "save_ontology", "propose_ontology_changes", "show_ontology_changes"]);

/** 会话主分支上某个 show_card（或带卡片的工具）结果的 details；不是卡片返回 null */
export function cardDetailsOf(message: { role: string; data: any } | undefined): CardDetails | null {
  const d = message?.role === "toolResult" ? message.data : null;
  if (!d || !CARD_TOOLS.has(d.toolName) || d.isError || d.details?.kind !== "card") return null;
  return d.details as CardDetails;
}

export async function findCard(ctx: Context, sessionId: string, stepId: string): Promise<{ details: CardDetails; entryId: string }> {
  const detail = await readSessionDetail(ctx, sessionId);
  const m = detail.messages.find((x) => x.role === "toolResult" && x.data?.toolCallId === stepId);
  const details = cardDetailsOf(m);
  if (!m || !details) fail(400, "找不到这张卡片，刷新页面后再试");
  return { details: details!, entryId: m!.id };
}

/** 卡片动作 → 这条用户消息的正文（人话一行 + <card_action> 块）。越权的状态、不存在的按钮一律 400。 */
export async function cardActionInput(ctx: Context, sessionId: string, raw: Omit<CardActionRequest, "state"> & { state?: CardActionRequest["state"] }, input: string | undefined, locale: Locale): Promise<string> {
  const request: CardActionRequest = { ...raw, state: raw.state ?? {} };
  const { details } = await findCard(ctx, sessionId, request.stepId);
  const err = cardActionError(details.card, request.actionId, request.state);
  if (err) fail(400, err.key, err.params);
  return buildCardActionMessage({ card: details.card, request, input, locale });
}
