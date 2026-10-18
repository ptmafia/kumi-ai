// 质量把关第 6、7 组里交给决策服务（Jev，server/engine/decide/）的两项：规则全部没命中时才问，补召回。
//   leak_judged（d2，设计 §3.7 第 6 项）：回答里有没有写给助手 / 系统、不是写给读者的话（≥ 0.6 重写）。任何语言都问，不按语言挑。
//   copy_judged（第 7 项）：营销文案里的绝对化用语（≥ 0.7 重写，0.5–0.7 只记录）。只在提交时的意图判断认出「写文案」时问。
// 只用于「重写一次」，不做硬拒绝；拿不准、超时、出错都当作没问题（设计 §3.5）。开关在决策服务：KUMI_DECIDE_LEAK / KUMI_DECIDE_COPY_ABSOLUTE
// = on | shadow | off；shadow 照常问、只记录「本来会不会命中」，不等结果、不改回答。
import { humanText } from "../../../../shared/human-text.ts";
import { TOOL_REMINDERS } from "../../../../shared/run-guard.ts";
import type { Decision, DecisionInput, DecisionKind, DecisionValue } from "../../decide/index.ts";
import type { Finding, QualityInput, Severity } from "../types.ts";
import { technicalBuild } from "./leak.ts";
import { NOTE_LANG } from "./lang.ts";

export type JudgedCheck<K extends DecisionKind = DecisionKind> = {
  id: string;
  severity: Severity;
  /** 问决策服务的哪道题 */
  kind: K;
  /** 这条回答要不要问 */
  applies(x: QualityInput): boolean;
  input(x: QualityInput): DecisionInput[K];
  /** 判定会命中时的发现（不看开关：shadow 时只记录） */
  finding(d: Decision<DecisionValue[K]>, x: QualityInput): Finding | null;
  /** 判定落在「只记录」那一档 */
  logOnly?(d: Decision<DecisionValue[K]>): boolean;
};

const hasText = (x: QualityInput) => humanText(x.answer).trim().length > 0;

export const leakJudgedCheck: JudgedCheck<"leak"> = {
  id: "leak_judged",
  severity: "rewrite",
  kind: "leak",
  // 接入数据、建应用 / 技能、接 MCP 时，工具名、参数名就是用户在建的东西
  applies: (x) => x.wrapUp && hasText(x) && !technicalBuild(x.rec),
  input: (x) => ({ question: x.question ?? "", answer: humanText(x.answer) }),
  finding: (d) => (d.status === "decided" && d.value === true ? { kind: "leak", content: TOOL_REMINDERS.leakJudged[NOTE_LANG], detail: { p: d.p ?? 0 } } : null),
};

/** 提交时的意图判断认出了「写文案」（任何开关下都只用来决定要不要问这一题；结论没出来不等） */
function writingCopy(x: QualityInput): boolean {
  const r = x.rec.tc.decisions?.handle?.("intent")?.result;
  return r?.status === "decided" && r.value === "copywriting";
}

export const copyJudgedCheck: JudgedCheck<"copy_absolute"> = {
  id: "copy_judged",
  severity: "rewrite",
  kind: "copy_absolute",
  applies: (x) => x.wrapUp && hasText(x) && writingCopy(x),
  input: (x) => ({ copy: humanText(x.answer) }),
  finding: (d) => (d.status === "decided" && d.value === "rewrite" ? { kind: "copyRule", content: TOOL_REMINDERS.copyRule[NOTE_LANG], detail: { p: d.p ?? 0 } } : null),
  logOnly: (d) => d.status === "decided" && d.value === "log",
};

/** 决策服务那一段的顺序：d2 在前（两项都在规则全部没命中之后才问；同时发出，按顺序取第一项命中的） */
export const JUDGED_CHECKS: readonly JudgedCheck[] = [leakJudgedCheck as JudgedCheck, copyJudgedCheck as JudgedCheck];
