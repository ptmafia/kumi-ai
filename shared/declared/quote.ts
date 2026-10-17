/**
 * userQuote 匹配（设计 3.1，与语言无关）：
 * 1. 两边都 fold()：NFKC、大小写折叠、拉丁字母去重音（泰文等的组合符号不去）、空白合并；
 * 2. 片段必须是某一条用户消息的子串（不跨消息拼），长度至少 MIN_QUOTE_GRAPHEMES 个字素；
 * 3. 只核对「用户确实说过这件事」，不核对模型从片段到取值的翻译（「서울」→ Seoul 交给模型，确认卡上看得到）。
 * userTexts 由调用方给：本会话用户消息的原文，不含 Kumi 注入的块。
 */
import { fold } from "../text/fold.ts";
import { graphemeLength } from "../text/segment.ts";
import { MIN_QUOTE_GRAPHEMES, type DeclaredError } from "./types.ts";
import { declaredError } from "./validate.ts";

export function verifyQuote(quote: string, userTexts: string[]): boolean {
  const q = fold(quote);
  if (graphemeLength(q) < MIN_QUOTE_GRAPHEMES) return false;
  return (userTexts ?? []).some((t) => fold(t).includes(q));
}

/** 带原因码的版本：没写 → missing；不在原话里（或太短）→ quote_not_found */
export function checkQuote(field: string, quote: unknown, userTexts: string[]): DeclaredError | null {
  if (typeof quote !== "string" || !quote.trim()) return declaredError("missing", field, `Declare ${field}: copy the user's exact words (at least ${MIN_QUOTE_GRAPHEMES} characters).`);
  return verifyQuote(quote, userTexts)
    ? null
    : declaredError("quote_not_found", field, `${field} must be the user's exact words from this conversation (at least ${MIN_QUOTE_GRAPHEMES} characters), copied in their language — not a translation or paraphrase.`);
}
