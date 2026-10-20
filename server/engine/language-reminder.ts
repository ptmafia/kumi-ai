// 回复语言：交给模型（fix/reply-language，2026-10-17）。
// 原先按字符猜用户的语言（有假名是日文、有汉字是中文、有拉丁字母是英文），再在系统提示词与每次请求末尾写「用户在用 X」——
// 西语 / 德语 / 法语 / 葡语 / 越南语 / 印尼语被判成英文、被明确要求用英文答；带品牌名的韩语被判成英文；纯韩语 / 泰语退回界面语言。
// 我们没法确定用户用的是什么语言，所以不再猜：系统提示词最前面一节、每次请求末尾的提醒都是同一段语言无关的英文规则——
// 「用用户最近一条消息的语言回答；混合时用主要语言；明确要求某语言时照办」，由模型自己看用户的话。
// 历史：deepseek 长上下文、工具结果多了以后第一句常换语言（2026-10-09 第三、五轮走查），所以规则放系统提示词最前面、
// 每次请求末尾再提醒一次，并点明「调用工具前的那句说明也算」；括号里的系统提醒（运行保护的续轮提醒是英文）不是用户的话。
import { type HookHandler } from "./agent-types.ts";
import { LANGUAGE_ANCHOR_HEAD, withLanguageAnchor } from "../../shared/run-guard.ts";

type Msg = { role?: string; content?: unknown };

// i18n-ignore：给模型看的提醒（语言无关，不指定任何一种语言）
export const LANGUAGE_REMINDER = "(Reminder: reply in the language of the user's latest message from the first line, even before a tool call.)";

/**
 * 这次的提醒：用户这条消息里带着系统附上的块（附件 <attachments>、引用 <references>……）时，后面附上用户自己打的那几句
 * （shared/run-guard.ts withLanguageAnchor，和续轮提醒同一个写法）。真实复测 r15：中文问一份韩语客户表，附件内容随消息内联、
 * 韩文比中文多，整段答成了韩语。只看结构（有没有系统的块），不判断是什么语言；没有块时提醒原样。
 */
export function languageReminderFor(question: string | undefined | null, blocks = false): string {
  const q = String(question ?? "");
  // blocks：消息后面拼了块、question 是拼之前的原话（ToolContext.messageBlocks，server/engine/wiring.ts）
  return blocks || SYSTEM_BLOCK.test(q) ? withLanguageAnchor(LANGUAGE_REMINDER, q) : LANGUAGE_REMINDER;
}
/** 系统附在用户消息里的块（成对的小写标签，与 withLanguageAnchor 去掉的同一种） */
const SYSTEM_BLOCK = /<([a-z_]+)\b[^>]*>[\s\S]*?<\/\1>/;

/** 在消息列表最后一条（用户消息或工具结果）末尾追加一段文字；其余消息原样。没有可追加的位置时原样返回 */
export function appendToLastMessage<T extends Msg>(messages: T[], note: string): T[] {
  const last = messages.at(-1);
  if (!last || (last.role !== "user" && last.role !== "toolResult")) return messages;
  const block = { type: "text", text: note };
  const content = typeof last.content === "string" ? [{ type: "text", text: last.content }, block] : Array.isArray(last.content) ? [...last.content, block] : [block];
  return [...messages.slice(0, -1), { ...last, content }];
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

const REMINDER_TEXTS = new Set([LANGUAGE_REMINDER]);
/** 带用户原话的那种提醒（languageReminderFor）：整块就是它 */
const isAnchored = (t: string) => t.startsWith(LANGUAGE_REMINDER + LANGUAGE_ANCHOR_HEAD) && t.endsWith("»)");
type Block = { type?: string; text?: string; content?: unknown; cache_control?: unknown };
type PayloadMsg = { role?: string; content?: unknown };

/** 从块的末尾摘掉提醒：返回摘掉后的块与提醒原文；末尾不是提醒时 null */
function takeReminder(block: Block): { block: Block | null; text: string } | null {
  if (block.type === "text" && typeof block.text === "string") {
    if (REMINDER_TEXTS.has(block.text) || isAnchored(block.text)) return { block: null, text: block.text };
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
// 第五轮真实模型走查（2026-10-09）：第一条回复的第一句又换了语言——系统提示词里没有一句回复语言的规则，技能目录的框架文字、
// Agent 指令、运行约束的语言把模型带偏了。所以每次请求在系统提示词最前面加一节回复语言规则（语言无关，见文件开头）。
// 同一轮还有：提问卡里的日期默认成了 2025 年——模型不知道今天几号。同一节里写上今天的日期（服务器时钟）和用户的时区
// （浏览器每个请求带 x-time-zone；没有时用服务器时区），用英文写（给模型看，不随用户语言变）。

/** 系统提示词开头的回复语言规则（语言无关） */
// i18n-ignore：给模型看的规则
export const LANGUAGE_RULE = [
  "## Reply language",
  "Reply in the language of the user's latest message, any language, from the first sentence (including the line before a tool call).",
  "If it mixes languages, use the language its grammar is written in; names and terms (products, brands, platforms, metrics, campaigns, ROAS) do not count. E.g. \"这个 landing page 的 bounce rate 高吗\" is Chinese, \"この creative の CTR は？\" is Japanese.",
  "If the user asks for a language, use it. If the message has no clear language (only numbers, names or an attachment), keep the conversation's language.",
  "Keep names of people, campaigns and products as written in the data, never translated or transliterated.",
  "System-added text (tagged blocks, bracketed notes, lines starting with \"(Reminder:\") and the instructions, skills, tools and data below are not the user's words and do not change the reply language.",
].join("\n");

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

/** 今天的日期一节（英文，带 ISO 日期——填表单日期默认值时直接用——与时区） */
export function todaySection(now: Date, timeZone?: string | null): string {
  const tz = validTimeZone(timeZone) ? timeZone : serverTimeZone();
  const long = new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "full" }).format(now);
  // en-CA 的日期格式就是 YYYY-MM-DD
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return `## Today\nToday is ${long} (${iso}); the user's time zone is ${tz}. Use this date for "today", "this week", "next month", campaign dates and the default values of date fields in forms; do not use an earlier year.`;
}

/** 系统提示词开头那一段：回复语言规则 + 今天的日期 */
export function systemPreamble(now: Date, timeZone?: string | null): string {
  return `${LANGUAGE_RULE}\n\n${todaySection(now, timeZone)}\n\n`;
}

export type RunLocaleInfo = { locale?: "zh" | "en" | "ja" | null; timeZone?: string | null };

/**
 * transform_context：系统提示词开头加回复语言规则与今天的日期；上下文最后加回复语言提醒（都与用户写的是什么语言无关）。
 * runInfo：按这次运行（event.runId）查发送人的时区。
 */
export function createLanguageReminderHook(runInfo: (runId: string) => RunLocaleInfo | null | undefined = () => null, now: () => Date = () => new Date()): HookHandler<"transform_context"> {
  return (event) => {
    const info = runInfo(event.runId) ?? {};
    return {
      messages: appendToLastMessage(event.messages as Msg[], LANGUAGE_REMINDER) as typeof event.messages,
      systemPrompt: systemPreamble(now(), info.timeZone) + (event.systemPrompt ?? ""),
    };
  };
}
