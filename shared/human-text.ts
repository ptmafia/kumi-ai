// 给人看的文字（稳定性反馈 2026-10-14 第一节「修法分层」第 1 层）：模型 / 工具写出来、要显示给人或交给别处给人看的文字，
// 统一从这里出去——
//   1. 去掉模型当文字写出的工具调用标记、各家原生调用记号、JSON 伪调用、<think> 思考过程、[step:…] 步骤标记（shared/tool-markup.ts）；
//   2. plain：再去掉行内 Markdown（标题 / 引用 / 列表符号、** __ * _ ` 强调与代码、链接留文字、代码块围栏行）——
//      用在只显示纯文字的地方（会话列表预览、过程话、任务标题、通知、确认卡标题、子 Agent 一句话摘要）。
// 代码块、缩进代码块、行内代码里的内容不动（plain 时只去掉围栏与反引号，内容照留）；用户要的代码、命令、标识符原样保留。
// 出口清单见 docs/ARCHITECTURE.md「给人看的文字」。纯函数，前后端共用。
import { plainTitle } from "./session-title.ts";
import { createToolMarkupStream, stripToolMarkup, type MarkupOptions } from "./tool-markup.ts";

export type HumanTextOptions = MarkupOptions & {
  /** 去掉行内 Markdown，只留文字 */
  plain?: boolean;
};

/** Markdown → 纯文字（逐行）：围栏行去掉、内容留着；表格分隔行去掉；每行按 plainTitle 去标记 */
export function plainMarkdown(text: string): string {
  const out: string[] = [];
  for (const line of (text ?? "").split("\n")) {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) continue;
    if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) continue;
    out.push(line.trim() ? plainTitle(line) : "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 给人看的文字：去残缺调用标记 / 思考过程 / 步骤标记；plain 时再去行内 Markdown */
export function humanText(text: unknown, o: HumanTextOptions = {}): string {
  const raw = typeof text === "string" ? text : text == null ? "" : String(text);
  const t = dropStrayEnglishLead(stripToolMarkup(raw, o));
  return o.plain ? plainMarkdown(t) : t;
}

/** 纯文字版（一行摘要、标题、通知）：humanText(text, { plain: true }) */
export const plainHumanText = (text: unknown, o: MarkupOptions = {}): string => humanText(text, { ...o, plain: true });

/** 流式版：push 原文增量，out 收到去掉标记后的增量（Markdown 照留；渲染层负责） */
export const createHumanTextStream = createToolMarkupStream;

/**
 * 表单键名、选项值这类标识符的可读兜底（提问卡没写 title 时，稳定性反馈 I2）：「cost_basis」→「Cost basis」、「perMember」→「Per member」。
 * 只改像标识符的（小写开头，带 _ . - 或驼峰）；普通文字、数字、品牌名原样。
 */
export function readableKey(key: string): string {
  const k = String(key ?? "");
  if (!/^[a-z][a-z0-9]*(?:[_.-][a-z0-9]+)+$|^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(k)) return k;
  const words = k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[_.\-\s]+/).filter(Boolean).map((w) => w.toLowerCase());
  const s = words.join(" ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * 过程话 / 步骤摘要的语言和界面语言不一致（演示主线缺陷 7：中文界面里出现「I'll set up a daily rule…」）：
 * 中文、日文界面里整句是英文（没有汉字、假名，至少两个带小写字母的英文词），英文界面里整句是中文 / 日文，日文界面里没有假名的中文句子、中文界面里带假名的日文句子。
 * 夹在中文里的英文专名（Meta、ROAS）、太短的片段不算。工作卡片按它把这一行改写成步骤的人话标签（src/features/conversation/workLayout.ts）。
 */
export function offLanguage(text: string, lang: "zh" | "en" | "ja"): boolean {
  const s = String(text ?? "")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const han = (s.match(/\p{Script=Han}/gu) ?? []).length;
  const kana = (s.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
  // 普通英文词（带小写字母；ROAS、CPA 这类全大写缩写不算）
  const words = (s.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).filter((w) => /[a-z]/.test(w) && w.length > 1);
  if (lang === "en") return han + kana >= 4;
  if (!han && !kana) return words.length >= 2 && words.join("").length >= 8;
  if (lang === "zh") return kana >= 2;
  return kana === 0 && han >= 6;
}

/**
 * 中文 / 日文回答开头漏出的英文半句（真实复测 r2 q8：「I'll先把两周每天的 ROAS 分别算出来。」）：语言提醒照常加在了请求末尾
 * （按用户的话判成中文），模型第一个词仍偶尔是英文。只认这几个英文开头词、后面紧跟汉字 / 假名的，去掉这个词；「ROAS 下降」「Meta 花费」这类照留。
 */
export function dropStrayEnglishLead(text: string): string {
  return text.replace(/^(\s*)(?:I['’]ll|I['’]m|I will|I am|Let me|Let['’]s|Sure|First|Now)\s*(?=[\u3040-\u30ff\u4e00-\u9fff])/i, "$1");
}
