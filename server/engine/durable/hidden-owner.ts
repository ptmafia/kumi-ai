// 隐藏提示的归属（安全复审 F / I1）：资产提示、参考聊天记录、本体意图提示、界面状态这些一次性隐藏条目是按**发起人**算的，
// 可能带着发起人私有的东西（他以往的对话摘要、他看得到的资产名、他的记忆偏好、他的界面）。条目写进会话记录时在那条 user 消息上
// 记下 kumiOwner（发起人的用户号，submitKumiTurn）；会话分享给别人编辑、别人接着发消息时，每次请求前（beforeRequest）
// 去掉不属于这次发起人的隐藏条目——只改这次请求，不改记录，主人回来接着聊仍然带着。
// 没记归属的（这个字段之前写的）按会话创建人算。出错时整类隐藏条目都去掉（宁可少给参考，不漏）。
import { defineExtension, hook, GenerationTask, type Extension, type HookRegistration } from "@earendil-works/pi-durable";
import { repo } from "../../db/data-source.ts";
import { Sessions } from "../../db/entities.ts";
import { currentRun } from "./run-state.ts";
import { CHAT_HISTORY_START } from "../../memory/inject.ts";
import { ASSET_HINTS_START } from "../workspace-assets.ts";
import { ONTOLOGY_HINT_START } from "../../ontology/kumi-scope.ts";
import { UI_CONTEXT_BLOCK_START } from "../../../shared/ui-context.ts";

/** 隐藏条目 user 消息上记归属的字段名（供应商请求不带它：pi-ai 只取 role / content） */
export const HIDDEN_OWNER_FIELD = "kumiOwner";

const HIDDEN_STARTS = [CHAT_HISTORY_START, ASSET_HINTS_START, ONTOLOGY_HINT_START, UI_CONTEXT_BLOCK_START.trim()];

type Msg = { role: string; content?: unknown; [HIDDEN_OWNER_FIELD]?: string };
const textOf = (m: Msg) =>
  typeof m.content === "string" ? m.content : Array.isArray(m.content) ? (m.content as { type?: string; text?: string }[]).map((b) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "";

/** 是不是隐藏条目：记了归属，或正文以隐藏块开头 */
export const isHiddenMessage = (m: Msg): boolean => m.role === "user" && (typeof m[HIDDEN_OWNER_FIELD] === "string" || HIDDEN_STARTS.some((s) => textOf(m).trimStart().startsWith(s)));

/**
 * 去掉不属于 viewer 的隐藏条目。viewer 为空（不知道这次是谁发起的）时全部去掉；
 * 没记归属的按 creator（会话创建人）算，creator 也不知道时去掉。
 */
export function filterHiddenForViewer<M extends Msg>(messages: readonly M[], viewer: string | undefined, creator: string | undefined): readonly M[] {
  let changed = false;
  const out = messages.filter((m) => {
    if (!isHiddenMessage(m)) return true;
    const owner = typeof m[HIDDEN_OWNER_FIELD] === "string" ? m[HIDDEN_OWNER_FIELD] : creator;
    const keep = !!viewer && !!owner && owner === viewer;
    if (!keep) changed = true;
    return keep;
  });
  return changed ? out : messages;
}

const creators = new Map<string, string | null>();
async function creatorOf(workspaceId: string, sessionId: string): Promise<string | undefined> {
  if (!creators.has(sessionId)) {
    if (creators.size > 5000) creators.clear();
    const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, createdBy: true } });
    creators.set(sessionId, row?.createdBy ?? null);
  }
  return creators.get(sessionId) ?? undefined;
}

/** beforeRequest：去掉不属于这次发起人的隐藏条目（子 Agent 的子 conversation 里没有隐藏条目，原样） */
export function hiddenOwnerHook(sessionId: string): HookRegistration {
  return hook(GenerationTask, {
    async beforeRequest(request, api) {
      const messages = request.messages as readonly Msg[];
      if (!messages.some(isHiddenMessage)) return undefined;
      try {
        const rec = currentRun(sessionId, api.conversationId);
        const creator = rec ? await creatorOf(rec.ctx.workspaceId, rec.sessionId) : undefined;
        const out = filterHiddenForViewer(messages, rec?.ctx.userId, creator);
        return out === messages ? undefined : { messages: out as never };
      } catch {
        return { messages: messages.filter((m) => !isHiddenMessage(m)) as never };
      }
    },
  });
}

export function kumiHiddenOwnerExtension(sessionId: string): Extension {
  return defineExtension({ name: "kumi-hidden-owner", hooks: [hiddenOwnerHook(sessionId)] });
}
