// 决策服务的请求编排：几道题能不能合成一次 Jev 请求、合成后怎么按题拆回答案（设计 §3.4 共同约束 1）。
// System One 一次可以问多道题（questions 是一张表，各题独立给概率），所以「同一份 state、题目的键不重名」的几道题合成一个请求，共享一次延迟与一次计量。
// state 不同（例如提交时的题问用户的话、质量把关问回答）或键重名时，各自一个请求、并行发出。
// 合不合由调用方按评估结论定（提交时的三道题：server/evals/multilingual/run-merge.ts，结论见 docs/product-review/stability-lang-wp1/report.md）。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import type { DecisionKind } from "./index.ts";

export type AskedQuestion = { kind: DecisionKind; ctx: ClassifierContext };
/** 一次请求：问哪几道题、合起来的问题、每道题在 questions 里占哪些键 */
export type RequestGroup = { kinds: DecisionKind[]; ctx: ClassifierContext; keys: Partial<Record<DecisionKind, string[]>> };

/** state 的稳定写法（键排序），用来判断两道题问的是不是同一份材料 */
export function stateKey(state: ClassifierContext["state"]): string {
  return JSON.stringify(Object.keys(state).sort().map((k) => [k, state[k]]));
}

/**
 * 分组：可以合问的题（merge = true 时全部；给集合时只有集合里的）里，state 相同、题目键不重名、都不带图片的合成一个请求
 * （按出现顺序，第一道题所在的组在前）；其余一题一个请求。
 */
export function groupRequests(asked: AskedQuestion[], o: { merge: boolean | ReadonlySet<DecisionKind> }): RequestGroup[] {
  const groups: (RequestGroup & { sk: string; open: boolean })[] = [];
  const mergeable = (k: DecisionKind) => (typeof o.merge === "boolean" ? o.merge : o.merge.has(k));
  for (const a of asked) {
    const keys = Object.keys(a.ctx.questions);
    const sk = stateKey(a.ctx.state);
    const open = mergeable(a.kind) && !a.ctx.images?.length;
    const g = open ? groups.find((x) => x.open && x.sk === sk && keys.every((k) => !(k in x.ctx.questions))) : undefined;
    if (g) {
      g.kinds.push(a.kind);
      g.keys[a.kind] = keys;
      g.ctx = { ...g.ctx, questions: { ...g.ctx.questions, ...a.ctx.questions } };
    } else groups.push({ kinds: [a.kind], ctx: a.ctx, keys: { [a.kind]: keys }, sk, open });
  }
  return groups.map(({ sk: _sk, open: _open, ...g }) => g);
}

/** 合并请求的结果拆给一道题：只留它的键（用量、模型、停止原因照抄） */
export function answersFor(result: ClassifierResult, keys: string[]): ClassifierResult {
  const answers: ClassifierResult["answers"] = {};
  for (const k of keys) if (result.answers[k]) answers[k] = result.answers[k];
  return { ...result, answers };
}

/** 计量与 span 里这次请求的写法：几道题用 + 连起来 */
export const requestName = (kinds: DecisionKind[]): string => kinds.join("+");
