// 回复语言提醒（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §16.1）：系统提示词「运行约束」里那一句
// 对有的模型（deepseek）不够——长上下文、工具结果多了以后，第一句常常换成中文 / 英文。transform_context 钩子在每次请求
// 模型前，把一句很短的提醒追加到上下文最后一条消息末尾：「用户在用 X，从第一句起用 X 回复」。只改这次请求，不进会话记录。
// 语言按最后一条用户消息判断（去掉引用、附件、卡片动作、点名、技能正文等给模型的块）：有假名是日文，有汉字是中文，
// 否则有拉丁字母是英文；判断不了（只有数字、只发了附件）时按发送人的界面语言；连界面语言也没有（应用、API 发起）时用一句
// 不指定语言的提醒。
// 第三轮真实模型走查（2026-10-09）：第一次请求里提醒是在的，但 deepseek 在调用工具前写的那句说明（第一句话）仍是英文——
// 第一轮没有它自己先前的中文回复可以跟，系统提示词里又有英文的技能目录说明。所以提醒里点明「调用工具前的那句说明也用 X」。
// 同一轮还查出两处判断错：点名块（<mention>…这一条由「X」回答。</mention>）与技能正文（<skill>…</skill>）都是中文，
// 英文用户点名或用技能时被判成中文——这两种块也不算用户的话。
import type { HookHandler } from "@earendil-works/pi-agent-core";

export type ReplyLanguage = "zh" | "en" | "ja";

// i18n-ignore：给模型看的提醒（每种语言用它自己写，提醒本身不把模型带向别的语言）
export const LANGUAGE_REMINDERS: Record<ReplyLanguage | "unknown", string> = {
  zh: "（提醒：用户在用中文。从第一句起用中文回复，调用工具前的那句说明也用中文。）",
  en: "(Reminder: the user writes in English. Use English from the first line, even before a tool call.)",
  ja: "（リマインダー：ユーザーは日本語で書いています。最初の一文から日本語で返答してください。ツールを呼ぶ前の一言も日本語で。）",
  unknown: "(Reminder: reply in the user's language from the first line, even before a tool call.)",
};

/** 给模型的块：引用、附件、卡片动作、点名、技能正文（它们的语言不代表用户的语言） */
const MODEL_BLOCKS = /<(references|attachments|card_action|file|ref|mention|skill)\b[\s\S]*?<\/\1>/g;

export function detectLanguage(text: string): ReplyLanguage | null {
  const t = text.replace(MODEL_BLOCKS, " ");
  if (/[぀-ヿ]/.test(t)) return "ja";
  const han = (t.match(/[一-鿿]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  if (han > 0 && (han >= 2 || latin < 20)) return "zh";
  if (latin > 0) return "en";
  return null;
}

/** 回复语言：先看用户写的；判断不出时用发送人的界面语言（没有就是 null：用不指定语言的提醒） */
export function replyLanguage(text: string, fallback?: ReplyLanguage | null): ReplyLanguage | null {
  return detectLanguage(text) ?? fallback ?? null;
}

type Msg = { role?: string; content?: unknown };
const textOf = (m: Msg): string =>
  typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("\n") : "";

/** 这次请求的回复语言：按最后一条用户消息判断，判断不出时用 fallback（运行收尾提醒也按它选语言，server/engine/loop-guard.ts） */
export function messagesLanguage(messages: Msg[], fallback?: ReplyLanguage | null): ReplyLanguage | null {
  const user = [...messages].reverse().find((m) => m.role === "user");
  return replyLanguage(user ? textOf(user) : "", fallback);
}

/** 在消息列表最后一条（用户消息或工具结果）末尾追加一段文字；其余消息原样。没有可追加的位置时原样返回 */
export function appendToLastMessage<T extends Msg>(messages: T[], note: string): T[] {
  const last = messages.at(-1);
  if (!last || (last.role !== "user" && last.role !== "toolResult")) return messages;
  const block = { type: "text", text: note };
  const content = typeof last.content === "string" ? [{ type: "text", text: last.content }, block] : Array.isArray(last.content) ? [...last.content, block] : [block];
  return [...messages.slice(0, -1), { ...last, content }];
}

/** 在消息列表最后一条（用户消息或工具结果）末尾追加提醒；其余消息原样。没有可追加的位置时原样返回 */
export function withLanguageReminder<T extends Msg>(messages: T[], fallback?: ReplyLanguage | null): T[] {
  return appendToLastMessage(messages, LANGUAGE_REMINDERS[messagesLanguage(messages, fallback) ?? "unknown"]);
}

/** localeOf：按这次运行（event.runId）查发送人的界面语言，判断不出用户语言时用 */
export function createLanguageReminderHook(localeOf: (runId: string) => ReplyLanguage | null | undefined = () => null): HookHandler<"transform_context"> {
  return (event) => ({ messages: withLanguageReminder(event.messages as Msg[], localeOf(event.runId)) as typeof event.messages });
}
