// 回复语言提醒（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §16.1）：系统提示词「运行约束」里那一句
// 对有的模型（deepseek）不够——长上下文、工具结果多了以后，第一句常常换成中文 / 英文。transform_context 钩子在每次请求
// 模型前，把一句很短的提醒追加到上下文最后一条消息末尾：「用户在用 X，从第一句起用 X 回复」。只改这次请求，不进会话记录。
// 语言按最后一条用户消息判断（去掉引用、附件、卡片动作等给模型的块）：有假名是日文，有汉字是中文，否则有拉丁字母是英文；
// 判断不了时用一句不指定语言的英文提醒。
import type { HookHandler } from "@earendil-works/pi-agent-core";

export type ReplyLanguage = "zh" | "en" | "ja";

// i18n-ignore：给模型看的提醒（每种语言用它自己写，提醒本身不把模型带向别的语言）
export const LANGUAGE_REMINDERS: Record<ReplyLanguage | "unknown", string> = {
  zh: "（提醒：用户在用中文。从第一句起用中文回复。）",
  en: "(Reminder: the user writes in English. Reply in English from the very first sentence.)",
  ja: "（リマインダー：ユーザーは日本語で書いています。最初の一文から日本語で返答してください。）",
  unknown: "(Reminder: reply in the language the user is using, from the very first sentence.)",
};

/** 给模型的块：引用、附件、卡片动作（它们的语言不代表用户的语言） */
const MODEL_BLOCKS = /<(references|attachments|card_action|file|ref)\b[\s\S]*?<\/\1>/g;

export function detectLanguage(text: string): ReplyLanguage | null {
  const t = text.replace(MODEL_BLOCKS, " ");
  if (/[぀-ヿ]/.test(t)) return "ja";
  const han = (t.match(/[一-鿿]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  if (han > 0 && (han >= 2 || latin < 20)) return "zh";
  if (latin > 0) return "en";
  return null;
}

type Msg = { role?: string; content?: unknown };
const textOf = (m: Msg): string =>
  typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("\n") : "";

/** 在消息列表最后一条（用户消息或工具结果）末尾追加提醒；其余消息原样。没有可追加的位置时原样返回 */
export function withLanguageReminder<T extends Msg>(messages: T[]): T[] {
  const last = messages.at(-1);
  if (!last || (last.role !== "user" && last.role !== "toolResult")) return messages;
  const user = [...messages].reverse().find((m) => m.role === "user");
  const lang = user ? detectLanguage(textOf(user)) : null;
  const note = LANGUAGE_REMINDERS[lang ?? "unknown"];
  const block = { type: "text", text: note };
  const content = typeof last.content === "string" ? [{ type: "text", text: last.content }, block] : Array.isArray(last.content) ? [...last.content, block] : [block];
  return [...messages.slice(0, -1), { ...last, content }];
}

export function createLanguageReminderHook(): HookHandler<"transform_context"> {
  return (event) => ({ messages: withLanguageReminder(event.messages as Msg[]) as typeof event.messages });
}
