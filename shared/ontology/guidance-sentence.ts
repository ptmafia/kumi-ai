/**
 * AI 指令（guidance）的「人话」（P1 E3，设计 §12.3）：作用在哪里 + 触发词半句「问到『退款』『净额』时提醒 Agent」。
 * 类型抽屉、指标抽屉、验证规则与 AI 指令页签、评审卡的说明行用它。确定性纯函数；返回 Phrase（源文案 + 参数），
 * 界面用 <Say> 渲染（名字、触发词是用户内容），纯文本用 say()。不依赖 src/、server/。
 */
import { msg, type Locale } from "../i18n/index.ts";
import type { GuidanceDef } from "./types.ts";

type Phrase = { source: string; params: Record<string, string | number> };

/** 一条 AI 指令管的时段（结构字段 from / to，审计 #101；只写一头时按那一天）；没写返回 null。不从说明文字里认日期 */
export function guidancePeriod(g: Pick<GuidanceDef, "from" | "to">): { from: string; to: string } | null {
  const from = g.from || g.to;
  const to = g.to || g.from;
  return from && to ? { from, to } : null;
}

/** 触发词列成「『退款』『净额』」（英文 "refund", "net"）；空时 "" */
export function triggerWords(triggers: string[] | undefined, lang: Locale): string {
  const ws = (triggers ?? []).map((w) => w.trim()).filter(Boolean);
  if (!ws.length) return "";
  return lang === "en" ? ws.map((w) => `"${w}"`).join(", ") : ws.map((w) => `『${w}』`).join("");
}

/** 只有触发词的半句「问到『退款』『净额』时提醒 Agent」；没有触发词时 null（评审卡接在说明正文后面） */
export function triggersPhrase(triggers: string[] | undefined, lang: Locale): Phrase | null {
  const words = triggerWords(triggers, lang);
  return words ? { source: msg("问到{words}时提醒 Agent"), params: { words } } : null;
}

/**
 * 说明作用在哪里，有触发词时加半句：
 * 「整个本体」「作用于广告活动」「用于指标 ROAS」；「作用于广告活动 · 问到『退款』『净额』时提醒 Agent」。
 * titles 把类型 / 指标名换成标题（找不到时原样）。
 */
export function guidanceSentence(g: Pick<GuidanceDef, "on" | "metric" | "triggers">, titles: { type(name: string): string; metric(name: string): string }, lang: Locale): Phrase {
  const words = triggerWords(g.triggers, lang);
  if (g.metric) return words ? { source: msg("用于指标{target} · 问到{words}时提醒 Agent"), params: { target: titles.metric(g.metric), words } } : { source: msg("用于指标{target}"), params: { target: titles.metric(g.metric) } };
  if (g.on) return words ? { source: msg("作用于{target} · 问到{words}时提醒 Agent"), params: { target: titles.type(g.on), words } } : { source: msg("作用于{target}"), params: { target: titles.type(g.on) } };
  return words ? { source: msg("整个本体 · 问到{words}时提醒 Agent"), params: { words } } : { source: msg("整个本体"), params: {} };
}
