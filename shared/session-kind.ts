// 会话的类型（feat/sidebar）：后端没有类型列，各类会话靠下面的约定标记——
// - 调试会话：Agent 编辑页的调试面板建的，名称以「调试 · 」开头（spec §15.3；认三种语言的前缀，换了界面语言照样认得）；
// - 评估会话：评估任务为每条用例建的，名称以「[评估] 」开头（server/evals/service.ts），跑完就归档；
// - 应用会话：应用经 agents.chat 发起的，带 appRef；
// - 其余是真实会话（侧边栏「最近」只列这一类）。
// 用户把调试会话改了名，标记就没了（spec §15.3 接受这一点）。
import { LOCALES, msg, translate } from "./i18n/index.ts";

export type SessionKind = "chat" | "debug" | "eval" | "app";

export const DEBUG_SESSION_SOURCE = msg("调试 · ");
const DEBUG_PREFIXES = LOCALES.map((l) => translate(l, DEBUG_SESSION_SOURCE));
/** 评估会话的名称前缀：只给人认，不翻译 */
export const EVAL_SESSION_PREFIX = "[评估] ";

export const isDebugSessionName = (name: string): boolean => DEBUG_PREFIXES.some((p) => name.startsWith(p));

export function sessionKind(s: { name: string; appRef?: string | null }): SessionKind {
  if (s.appRef) return "app";
  if (isDebugSessionName(s.name)) return "debug";
  if (s.name.startsWith(EVAL_SESSION_PREFIX.trim())) return "eval";
  return "chat";
}
