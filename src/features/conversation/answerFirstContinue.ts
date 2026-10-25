/**
 * 对话里的集成卡片接好后下一步做什么（POST /ontology/answer-first 的结果 → 一步）：代码复核 Important 2——
 * 不看 state 是不是 choose：别的平台早就生成过默认本体（state = default）时，刚接的这个平台要选账户 / 填编号照样先在卡片上做；
 * 填的编号没通过也留在卡片上。只认这个集成平台的选择（forPlatform），别的平台的不挡这张卡。
 */
import type { AnswerFirstBlock, AnswerFirstChoice, AnswerFirstState, FirstAnswer } from "../../../shared/ontology/answer-first.ts";

export type ContinueStep = { kind: "choose"; choices: AnswerFirstChoice[] } | { kind: "blocked"; blocked: AnswerFirstBlock[] } | { kind: "say"; answer: FirstAnswer | null };

export function continueStep(s: AnswerFirstState): ContinueStep {
  const mine = <T extends { platform: string }>(xs: T[] | undefined) => (xs ?? []).filter((x) => !s.forPlatform || x.platform === s.forPlatform);
  const choices = mine(s.choices);
  if (choices.length) return { kind: "choose", choices };
  const blocked = mine(s.blocked);
  if (s.state === "blocked" && blocked.length) return { kind: "blocked", blocked };
  return { kind: "say", answer: s.answer ?? null };
}
