// 匿名 A/B 裁判（本体 P1 E2「变更前后」，设计 §12.2；调研 docs/research/2026-10-11-evoontology.md 第 2 节）：
// - 只给裁判看问题、两个回答、各自用到的工具结果摘要（数字与出处）；不告诉它哪个是新版（提示词里没有任何版本信息）；
// - 四条判据：答对问题了吗、结论自洽吗、依据可核查吗（数字有出处）、覆盖到关键维度了吗；要求忽略长度与语气；
// - 问两次，第二次交换 A / B；两次总胜方不一致记 tie（防位置偏好）。
// - 用评估设置里的评判模型（judgeCompleter），不用原搭建 Agent的会话，不带任何构建上下文。
// 提示词是给模型看的英文（不进 i18n）。
import type { Completer } from "./deepeval";

export const PAIRWISE_CRITERIA = ["answers_question", "self_consistent", "verifiable", "covers_key_dimensions"] as const;
export type PairwiseSide = { answer: string; evidence: string };
export type PairwiseVerdict = "a" | "b" | "tie";

const ANSWER_MAX = 6000;
const EVIDENCE_MAX = 3000;
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + " …(truncated)" : s);

const PICK = { type: "string", enum: ["A", "B", "tie"] };
const SCHEMA = {
  type: "object",
  properties: {
    criteria: { type: "object", properties: Object.fromEntries(PAIRWISE_CRITERIA.map((k) => [k, PICK])), required: [...PAIRWISE_CRITERIA], additionalProperties: false },
    winner: PICK,
    reason: { type: "string" },
  },
  required: ["criteria", "winner"],
  additionalProperties: false,
};

function prompt(input: string, first: PairwiseSide, second: PairwiseSide): string {
  const side = (label: string, s: PairwiseSide) =>
    [`### Response ${label}`, cut(s.answer.trim() || "(empty response)", ANSWER_MAX), `#### Tool results Response ${label} relied on`, cut(s.evidence.trim() || "(none)", EVIDENCE_MAX)].join("\n");
  return [
    "Two assistants answered the same business question using the same data tools. Compare the two responses.",
    "Judge each of these four criteria independently, then pick an overall winner:",
    "1. answers_question — Whether the response answers the question that was asked.",
    "2. self_consistent — Is the conclusion self-consistent (no contradictions between numbers, statements and the conclusion)?",
    "3. verifiable — Is the evidence verifiable: do the numbers in the response come from the tool results shown, with their source?",
    "4. covers_key_dimensions — Does it cover the key dimensions the question needs (period, breakdown, scope)?",
    "Ignore length, formatting, politeness and tone. Do not prefer a response because of its position. Use \"tie\" when they are equally good or equally bad on a criterion.",
    "",
    "## Question",
    cut(input, 2000),
    "",
    side("A", first),
    "",
    side("B", second),
    "",
    'Reply with one JSON object: {"criteria": {"answers_question": "A"|"B"|"tie", "self_consistent": …, "verifiable": …, "covers_key_dimensions": …}, "winner": "A"|"B"|"tie", "reason": "<one sentence>"}',
  ].join("\n");
}

async function ask(complete: Completer, input: string, first: PairwiseSide, second: PairwiseSide): Promise<"A" | "B" | "tie"> {
  const raw = await complete(prompt(input, first, second), SCHEMA);
  let v: { winner?: unknown };
  try {
    v = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new Error("pairwise judge: reply is not JSON");
  }
  if (v.winner !== "A" && v.winner !== "B" && v.winner !== "tie") throw new Error("pairwise judge: invalid winner");
  return v.winner;
}

/**
 * 比较 a、b 两个回答：先 a 在前问一次，再交换顺序问一次；两次总胜方（换算回 a / b）一致才算，否则 tie。
 * 调用方决定谁是 a（按 hash(caseId + draftHash) 定，裁判看不出哪个是新版）。回复不合格式时抛错。
 */
export async function pairwiseJudge(complete: Completer, o: { input: string; a: PairwiseSide; b: PairwiseSide }): Promise<PairwiseVerdict> {
  const first = await ask(complete, o.input, o.a, o.b);
  const second = await ask(complete, o.input, o.b, o.a);
  const one: PairwiseVerdict = first === "A" ? "a" : first === "B" ? "b" : "tie";
  const two: PairwiseVerdict = second === "A" ? "b" : second === "B" ? "a" : "tie";
  return one === two ? one : "tie";
}
