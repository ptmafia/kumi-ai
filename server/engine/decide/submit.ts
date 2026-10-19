// 提交时的那一批判断（设计 §3.4）：Kumi 自己回答的一条新消息，在 compileTools 里目录算出来之后立即发起，和其余启动步骤并行。
//   ontology_pick  目录模式、多个场景、没被点名说中时（条件与结果怎么用见 server/ontology/ontology-pick.ts；提交前 kumi-run 才等）；
//   intent         不在搭建里时（WP13 接进行为：先接后答、搭建 / 自动化 / 子任务 / 今天 / 写文案的强提示、缺平台的那一行；每类按评估集定了阈值，见 kinds/intent.ts）；
//   route          都问（默认 on：Kumi 思考等级「自动」时 deep 的运行升一档，在 durable/kumi-run.ts 提交前等结果；快速通道等代答的运行不等）。
// 三道题都问用户的这句话：ontology_pick + intent 合成一次请求，route 单独一个、同时发出（MERGE_AT_SUBMIT，评估见 run-merge.ts）。
// 结果放在 tc.decisions（get(k)），本模块不改调用方行为。
// 快速通道、首页「今天」、先接后答代答的运行照样问（并行、不等，成本可忽略）；接进行为的包自己决定这几种情况下用不用结论。
import type { ToolContext } from "../tools.ts";
import { actionable, decideAtSubmit, type SubmitDecisionInput } from "./index.ts";
import { attachOntologyPick, ontologyPickRequest } from "../../ontology/ontology-pick.ts";

/** 发起（一次运行只发一次；续跑、子运行、被 @ 的 Agent 没有 tc.pickOntology，不发）；从不抛错、不阻塞 */
export function startSubmitDecisions(tc: ToolContext): void {
  if (!tc.pickOntology || tc.decisions) return;
  tc.pickOntology = false;
  const text = (tc.userText ?? "").trim();
  if (!text) return;
  const pick = ontologyPickRequest(tc);
  const input: SubmitDecisionInput = {
    ...(pick ? { ontology_pick: { input: pick.input, skip: pick.skip } } : {}),
    ...(tc.build?.active ? {} : { intent: { input: { message: tc.userText ?? "" } } }),
    route: { input: { message: tc.userText ?? "" } },
  };
  const cfg = tc.effectiveCfg as { providerId?: string } | undefined;
  const d = decideAtSubmit({ ctx: tc.ctx, runId: tc.runId || undefined, agentId: tc.agentId ?? null, providerId: cfg?.providerId ?? null, signal: tc.abortSignal }, input);
  tc.decisions = d;
  const h = d.handle("ontology_pick");
  if (pick && h) attachOntologyPick(tc, pick, h);
  // 常驻的「已接 / 未接平台」（server/engine/platform-status.ts）：和判断同时开始查，隐藏提示与先接后答要用时通常已经查好
  void import("../platform-status.ts").then((m) => m.platformStatus(tc)).catch(() => {});
}

/** 意图判断的结论：开关 on、过了这一类的阈值（kinds/intent.ts）。拿不准、超时、出错、影子模式、没问都是 null——交给主模型 */
export type IntentNow = { value: string; p: number; probs?: Record<string, number> };

/**
 * 这次运行的意图判断结论。wait = false：只看已经到了的结果（快速通道这类不该为它多等的地方）；
 * 默认等到结果或预算（从发起算 600ms）用完——提交第一条消息前才等，和 route / ontology_pick 是同一时刻发起的。
 */
export async function submitIntent(tc: Pick<ToolContext, "decisions">, o: { wait?: boolean } = {}): Promise<IntentNow | null> {
  const d = tc.decisions;
  if (!d || !d.kinds.includes("intent")) return null;
  const r = o.wait === false ? d.handle("intent")?.result : await d.get("intent");
  return actionable(r) ? { value: r.value, p: r.p ?? 0, ...(r.probs ? { probs: r.probs } : {}) } : null;
}
