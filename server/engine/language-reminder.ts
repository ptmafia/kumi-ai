// 回复语言提醒（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §16.1）：系统提示词「运行约束」里那一句
// 对有的模型（deepseek）不够——长上下文、工具结果多了以后，第一句常常换成中文 / 英文。transform_context 钩子在每次请求
// 模型前，把一句很短的提醒追加到上下文最后一条消息末尾：「用户在用 X，从第一句起用 X 回复」。只改这次请求，不进会话记录。
// 语言按最后一条用户消息判断（去掉引用、附件、卡片动作、点名、技能正文等给模型的块）：日文句子（平假名等，中文里夹的日文商品名不算）是日文，有汉字是中文，
// 否则有拉丁字母是英文；判断不了（只有数字、只发了附件）时按发送人的界面语言；连界面语言也没有（应用、API 发起）时用一句
// 不指定语言的提醒。
// 第三轮真实模型走查（2026-10-09）：第一次请求里提醒是在的，但 deepseek 在调用工具前写的那句说明（第一句话）仍是英文——
// 第一轮没有它自己先前的中文回复可以跟，系统提示词里又有英文的技能目录说明。所以提醒里点明「调用工具前的那句说明也用 X」。
// 同一轮还查出两处判断错：点名块（<mention>…这一条由「X」回答。</mention>）与技能正文（<skill>…</skill>）都是中文，
// 英文用户点名或用技能时被判成中文——这两种块也不算用户的话。
import { type HookHandler } from "./agent-types.ts";
import { localizeSkillDirectory } from "./skills-resources";
import { cjkLanguage } from "../../shared/cjk-language.ts";

export type ReplyLanguage = "zh" | "en" | "ja";

// i18n-ignore：给模型看的提醒（每种语言用它自己写，提醒本身不把模型带向别的语言）
export const LANGUAGE_REMINDERS: Record<ReplyLanguage | "unknown", string> = {
  zh: "（提醒：用户在用中文。从第一句起用中文回复，调用工具前的那句说明也用中文。）",
  en: "(Reminder: the user writes in English. Use English from the first line, even before a tool call.)",
  ja: "（リマインダー：ユーザーは日本語で書いています。最初の一文から日本語で返答してください。ツールを呼ぶ前の一言も日本語で。）",
  unknown: "(Reminder: reply in the user's language from the first line, even before a tool call.)",
};

/** 给模型的块：引用、附件、卡片动作、点名、技能正文（它们的语言不代表用户的语言） */
const MODEL_BLOCKS = /<(references|attachments|card_action|file|ref|mention|skill|asset_hints|chat_history|ontology_hint)\b[\s\S]*?<\/\1>/g;

export function detectLanguage(text: string): ReplyLanguage | null {
  const t = text.replace(MODEL_BLOCKS, " ");
  // 中文里夹日文商品名不算日文；片假名 + 汉字分不出时返回 null，按发送人的界面语言（shared/cjk-language.ts）
  const cjk = cjkLanguage(t);
  if (cjk === "ja") return "ja";
  if (cjk === "mixed") return null;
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
  // 「可能相关的资产」提示（server/engine/workspace-assets.ts）、参考聊天记录（server/memory/inject.ts）是写在用户消息后面的隐藏消息，不是用户的话：跳过它们
  const user = [...messages].reverse().find((m) => m.role === "user" && !/^<(asset_hints|chat_history|ontology_hint)>/.test(textOf(m)));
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

// ---------------------------------------------------------------- Anthropic 请求体：提醒单独成块放到最后（性能报告 2026-10-13 §2 提示缓存）
//
// 提醒是逐次请求加的：这次在末尾，下一次请求里那条消息已不是最后一条、提醒被拿掉。pi-ai 把它拼进最后一条工具结果的正文
// （tool_result.content），并把缓存断点（cache_control）打在最后一个块上——下一次请求里这条 tool_result 变了，它以及后面
// 按需加载写进来的工具定义（inline-tools 的 tool_addition）全部不再命中缓存。Anthropic 的请求体里把提醒挪出来：
// 作为一个单独的 text 块放到请求的最末尾（最后是 inline-tools 的系统消息时放进它的末尾，否则放在最后一条用户消息的末尾，
// 与 tool_result 平级），缓存断点留在它前面那个块上。这样每次请求在提醒之前的部分与下一次请求逐块相同，缓存前缀保住。
// OpenAI 协议的工具结果是单独的 tool 消息，没有可以平级追加的位置；另起一条用户消息会被模型当成新问题（prompt.ts
// appendRequestTail 的说明），所以不动。

const REMINDER_TEXTS = new Set(Object.values(LANGUAGE_REMINDERS));
type Block = { type?: string; text?: string; content?: unknown; cache_control?: unknown };
type PayloadMsg = { role?: string; content?: unknown };

/** 从块的末尾摘掉提醒：返回摘掉后的块与提醒原文；末尾不是提醒时 null */
function takeReminder(block: Block): { block: Block | null; text: string } | null {
  if (block.type === "text" && typeof block.text === "string") {
    if (REMINDER_TEXTS.has(block.text)) return { block: null, text: block.text };
    // pi-ai 把用户消息里的提醒单独成块；兼容拼在同一段文字末尾的写法
    for (const r of REMINDER_TEXTS) if (block.text.endsWith("\n" + r)) return { block: { ...block, text: block.text.slice(0, -(r.length + 1)) }, text: r };
    return null;
  }
  if (block.type === "tool_result") {
    const c = block.content;
    if (typeof c === "string") {
      for (const r of REMINDER_TEXTS) if (c.endsWith("\n" + r)) return { block: { ...block, content: c.slice(0, -(r.length + 1)) }, text: r };
      return null;
    }
    if (Array.isArray(c) && c.length > 1) {
      const last = c.at(-1) as Block;
      if (last?.type === "text" && typeof last.text === "string" && REMINDER_TEXTS.has(last.text)) return { block: { ...block, content: c.slice(0, -1) }, text: last.text };
    }
  }
  return null;
}

/**
 * Anthropic 请求体（onPayload）：把回复语言提醒从最后一条用户消息里挪出来，单独成块放到请求末尾，缓存断点留在它前面的块上。
 * 不是 Anthropic 形状、或末尾没有提醒时原样返回。
 */
export function moveReminderToTail<P>(payload: P): P {
  const msgs = (payload as { messages?: PayloadMsg[] } | null)?.messages;
  if (!Array.isArray(msgs) || !msgs.length) return payload;
  let ui = msgs.length - 1;
  while (ui >= 0 && msgs[ui].role === "system") ui--;
  const user = msgs[ui];
  if (!user || user.role !== "user" || !Array.isArray(user.content) || !user.content.length) return payload;
  const blocks = user.content as Block[];
  const taken = takeReminder(blocks.at(-1)!);
  if (!taken) return payload;
  const cache = blocks.at(-1)!.cache_control;
  const rest = taken.block ? [...blocks.slice(0, -1), taken.block] : blocks.slice(0, -1);
  if (!rest.length) return payload;
  // 断点：原来在提醒（或带提醒的块）上的，挪到它前面那个稳定的块上
  if (cache !== undefined) rest[rest.length - 1] = { ...rest[rest.length - 1], cache_control: cache };
  const reminder: Block = { type: "text", text: taken.text };
  const out = msgs.slice();
  const tail = msgs.length - 1 > ui ? msgs.at(-1)! : undefined;
  if (tail && Array.isArray(tail.content) && tail.content.length) {
    out[ui] = { ...user, content: rest };
    out[out.length - 1] = { ...tail, content: [...(tail.content as Block[]), reminder] };
  } else out[ui] = { ...user, content: [...rest, reminder] };
  return { ...(payload as object), messages: out } as P;
}

// ---------------------------------------------------------------- 系统提示词开头的回复语言与今天的日期
//
// 第五轮真实模型走查（2026-10-09）：第一条回复的第一句又是英文（「I'll load the campaign brief skill first…」）。第一次请求的末尾
// 有中文提醒，但系统提示词从头到尾没有一句用户语言写的规则——Agent 指令、运行约束是中文，技能目录的框架文字是 harness 自带的
// 英文（formatSkillsForSystemPrompt 的「The following skills provide…」），模型在调用 load_skill 前那句说明跟着英文走了。
// 所以每次请求在系统提示词最前面加一节用用户语言写的「回复语言」规则，技能目录的框架文字换成用户的语言（Kumi 自己的格式，
// server/engine/skills-resources.ts）；末尾的提醒照旧。
// 同一轮还有：提问卡里的日期默认成了 2025 年（今天是 2026 年）——模型不知道今天几号。同一节里写上今天的日期（服务器时钟）
// 和用户的时区（浏览器每个请求带 x-time-zone；没有时用服务器时区），按用户的语言写。

/** 系统提示词开头的回复语言规则（每种语言用它自己写） */
// i18n-ignore：给模型看的规则
export const LANGUAGE_RULES: Record<ReplyLanguage | "unknown", string> = {
  zh: "## 回复语言\n用户在用中文。从第一句起全部用中文回复，调用工具前的那句说明也用中文；下面的说明、技能或工具里有英文，也照样用中文回复。",
  en: "## Reply language\nThe user writes in English. Reply in English from the first sentence, including the line before a tool call, even though some instructions, skills or tools below are written in Chinese.",
  ja: "## 返答の言語\nユーザーは日本語で書いています。最初の一文から日本語で返答してください。ツールを呼ぶ前の一言も日本語です。以下の説明・スキル・ツールが中国語や英語で書かれていても、返答は日本語で。",
  unknown: "## Reply language\nReply in the user's language from the first sentence, including the line before a tool call.",
};

/** 一个时区名能不能用（Intl 认得） */
export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
/** 服务器时区（用户没有带时区时用） */
export const serverTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const DATE_LOCALE: Record<ReplyLanguage, string> = { zh: "zh-CN", en: "en-US", ja: "ja-JP" };

/** 今天的日期一节：按用户的语言写，带 ISO 日期（填表单日期默认值时直接用）与时区 */
export function todaySection(lang: ReplyLanguage | null, now: Date, timeZone?: string | null): string {
  const tz = validTimeZone(timeZone) ? timeZone : serverTimeZone();
  const l = lang ?? "en";
  const long = new Intl.DateTimeFormat(DATE_LOCALE[l], { timeZone: tz, dateStyle: "full" }).format(now);
  // en-CA 的日期格式就是 YYYY-MM-DD
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (l === "zh") return `## 今天\n今天是 ${long}（${iso}），用户所在时区 ${tz}。说到「今天」「本周」「下个月」、推算活动时间、填表单里日期的默认值时，都以这个日期为准，不要用更早的年份。`;
  if (l === "ja") return `## 今日\n今日は ${long}（${iso}）、ユーザーのタイムゾーンは ${tz} です。「今日」「今週」「来月」、キャンペーン期間の推定、フォームの日付の初期値は、この日付を基準にしてください。過去の年を使わないでください。`;
  return `## Today\nToday is ${long} (${iso}); the user's time zone is ${tz}. Use this date for "today", "this week", "next month", campaign dates and the default values of date fields in forms; do not use an earlier year.`;
}

/** 系统提示词开头那一段：回复语言规则 + 今天的日期 */
export function systemPreamble(lang: ReplyLanguage | null, now: Date, timeZone?: string | null): string {
  return `${LANGUAGE_RULES[lang ?? "unknown"]}\n\n${todaySection(lang, now, timeZone)}\n\n`;
}

export type RunLocaleInfo = { locale?: ReplyLanguage | null; timeZone?: string | null };

/**
 * transform_context：系统提示词开头加回复语言规则与今天的日期、技能目录的框架文字换成用户的语言；上下文最后加回复语言提醒。
 * runInfo：按这次运行（event.runId）查发送人的界面语言（判断不出用户语言时用）与时区。
 */
export function createLanguageReminderHook(runInfo: (runId: string) => RunLocaleInfo | null | undefined = () => null, now: () => Date = () => new Date()): HookHandler<"transform_context"> {
  return (event) => {
    const info = runInfo(event.runId) ?? {};
    const lang = messagesLanguage(event.messages as Msg[], info.locale ?? null);
    return {
      messages: appendToLastMessage(event.messages as Msg[], LANGUAGE_REMINDERS[lang ?? "unknown"]) as typeof event.messages,
      systemPrompt: systemPreamble(lang, now(), info.timeZone) + localizeSkillDirectory(event.systemPrompt ?? "", lang ?? "en"),
    };
  };
}
