// 线上质量把关（设计 §3.7）：回答写完以后（最后一条助手消息没有工具调用、正常结束）按顺序过一遍检查，第一项命中的决定要不要补一轮隐藏提醒。
// 原来写在 loop-guard 的 askNudgeFor 里的一长串 else-if，拆成有序的注册项（./checks/*.ts）；后面的工作包（WP6 / WP7 / WP14 / WP19）只改各自的检查。
//
// 约束：
//   - 有序：排在前面的先用掉补轮机会；每次运行合计一次（askNudged / toolNudged），正文数字的出处另有一次（RETRY_CHECKS）。
//   - 规则只做「命中即确定」：没命中只是不提醒、回答照常给出。不按用户语言判断「回答有没有说明 X」——认不出就当说了，
//     能由服务端渲染的说明（排除了什么、替你做的选择、缺平台的那一行）由界面渲染，不靠检查模型的文字
//     （原来的 sample 检查按中英日的字眼认「回答说了排除了几个」，别的语言的回答必被重写；排除说明在「我替你做了这些选择」里
//     常显（assumptionView 的 keepWhy），WP15 删掉了这项检查）。
//   - 纯同步、无副作用（除 ungrounded 记下提醒过的数）：askNudgeFor 与测试直接调；记录（span、按天计数）在 ./telemetry.ts，由 onYield 调。
import { harnessCancelReasons } from "../concurrency";
import { withLanguageAnchor } from "../../../shared/run-guard.ts";
import type { RunRecord } from "../run-context";
import type { LoopGuardState } from "../loop-guard.ts";
import type { AskNudge, Finding, Msg, QualityCheck, QualityInput } from "./types.ts";
import { markupCheck, swallowedCheck } from "./checks/delivery.ts";
import { askCheck, confirmCheck, confirmedCardCheck, fetchCheck, intentCheck, phantomCardCheck } from "./checks/follow-through.ts";
import { basisCheck, cardTextCheck, rankOrderCheck, cardValueCheck, claimsCheck, countCheck, currencyCheck, totalCheck, ungroundedCheck, ungroundedRetryCheck } from "./checks/facts.ts";
import { leakCheck } from "./checks/leak.ts";
import { copyRuleCheck } from "./checks/copy.ts";
import { JUDGED_CHECKS } from "./checks/judged.ts";
import { recordChecked, recordQuality, type QualityAction } from "./telemetry.ts";
import type { DecideMode, DecideScope, Decision, DecisionInput, DecisionKind, DecisionValue } from "../decide/index.ts";

/**
 * 确定性检查的顺序（与拆分前的 askNudgeFor 逐项相同；tests/lang-wp15-pipeline.test.ts 核对）。
 * 设计 §3.7 的分组：1 调用没发出（markup、swallowed）→ 2 说了没做（ask … confirm）→ 3/4 数与事实（basis … ungrounded）→
 * 5 内部标识（leak）→ 7 极限词（copy_rule）→ 计数 / 合计（count、total）→ 问数只讲口径（fetch）。
 */
export const RULE_CHECKS: readonly QualityCheck[] = [
  markupCheck,
  swallowedCheck,
  askCheck,
  intentCheck,
  confirmedCardCheck,
  phantomCardCheck,
  confirmCheck,
  basisCheck,
  currencyCheck,
  cardValueCheck,
  rankOrderCheck,
  cardTextCheck,
  claimsCheck,
  ungroundedCheck,
  leakCheck,
  copyRuleCheck,
  countCheck,
  totalCheck,
  fetchCheck,
];
/** 补轮机会已经用过之后还查的（正文数字的出处，单独一次） */
export const RETRY_CHECKS: readonly QualityCheck[] = [ungroundedRetryCheck];

export function assistantText(m: { content?: unknown } | undefined): string {
  if (!m || !Array.isArray(m.content)) return typeof m?.content === "string" ? m.content : "";
  return (m.content as { type?: string; text?: string }[])
    .filter((b) => b?.type === "text")
    .map((b) => b.text ?? "")
    .join("")
    .trim();
}

/** 这次运行里模型可用的工具名（交互卡片按可用性，其余按登记的标签） */
export function availableTools(rec: RunRecord): Set<string> {
  const names = new Set<string>(rec.tc.labels?.keys?.() ?? []);
  if (rec.tc.showCard) names.add("show_card");
  if (rec.tc.askUser && rec.tc.askUser !== "off") names.add("ask_user");
  return names;
}

/** 这一轮要不要查、查的话看什么；retry = 补轮机会已用过，只查 RETRY_CHECKS */
export type QualityRound = { input: QualityInput; retry: boolean };

export function qualityRound(rec: RunRecord, st: LoopGuardState, messages: Msg[]): QualityRound | null {
  if (harnessCancelReasons.has(rec.runId)) return null;
  if (st.phase === "final") return null;
  const last = messages.at(-1);
  if (last?.role !== "assistant" || (last.stopReason && last.stopReason !== "stop")) return null;
  if (Array.isArray(last.content) && (last.content as { type?: string }[]).some((b) => b?.type === "toolCall")) return null;
  const tools = availableTools(rec);
  if (!tools.size) return null;
  const text = assistantText(last);
  const input: QualityInput = {
    rec,
    st,
    last,
    text,
    answer: [...(st.answerTexts ?? []), text].join("\n"),
    question: rec.tc.userText ?? st.question,
    tools,
    wrapUp: !rec.noWrapUp && !harnessCancelReasons.has(rec.runId),
  };
  return { input, retry: !!(st.askNudged || st.toolNudged) };
}

/** 按顺序跑确定性检查，返回第一项命中的 */
export function runRuleChecks(r: QualityRound): { check: QualityCheck; finding: Finding } | null {
  const list = r.retry ? RETRY_CHECKS : RULE_CHECKS;
  for (const check of list) {
    if (check.needsWrapUp && !r.input.wrapUp) continue;
    const finding = check.run(r.input);
    if (finding) return { check, finding };
  }
  return null;
}

/** 命中 → 要补的那一轮（提醒正文附上用户原话：按用户的语言写，不按提醒的语言） */
export function nudgeOf(hit: { check: QualityCheck; finding: Finding }, st: LoopGuardState): AskNudge {
  return { kind: hit.finding.kind, content: withLanguageAnchor(hit.finding.content, st.question), check: hit.check.id };
}

// ---------------------------------------------------------------- 决策服务那一段 + 记录（durable 的 onYield 调）

export type Decider = <K extends DecisionKind>(scope: DecideScope, k: K, input: DecisionInput[K]) => Promise<Decision<DecisionValue[K]>>;
export type QualityOptions = {
  /** 问决策服务（测试换成假的）；默认 decideOnce */
  decide?: Decider;
  /** 这道题的开关（测试指定）；默认 decideMode */
  mode?: (k: DecisionKind) => DecideMode;
};

/**
 * 回答写完以后的整条管线：确定性检查 → 都没命中、补轮机会还在时，再问决策服务（JUDGED_CHECKS，同时发出）。
 * on 的题等结果（各自的预算，600ms），shadow 的不等、只记录；决策服务拿不准 / 超时 / 出错当作没问题。
 * 每条查过的回答、每项命中都写记录（./telemetry.ts）。
 */
export async function qualityNudge(rec: RunRecord, st: LoopGuardState, messages: Msg[], o: QualityOptions = {}): Promise<AskNudge | null> {
  const r = qualityRound(rec, st, messages);
  if (!r) return null;
  const hit = runRuleChecks(r);
  if (hit) {
    recordChecked(rec, hit.check.id, r.retry);
    recordQuality(rec, { check: hit.check.id, action: "hit", via: hit.check.via, severity: hit.check.severity, ...(hit.finding.detail ? { detail: hit.finding.detail } : {}) });
    return nudgeOf(hit, st);
  }
  if (r.retry) {
    recordChecked(rec, null, true);
    return null;
  }
  // 演示模型的运行不发任何网络请求（也不问决策服务）
  const providerId = (rec.tc.effectiveCfg as { providerId?: string } | undefined)?.providerId ?? (rec.agent?.data as { providerId?: string } | undefined)?.providerId ?? null;
  if (providerId === "demo") {
    recordChecked(rec, null, false);
    return null;
  }
  const d = o.decide && o.mode ? null : await import("../decide/index.ts");
  const decide: Decider = o.decide ?? (d!.decideOnce as Decider);
  const modeOf = o.mode ?? d!.decideMode;
  const scope: DecideScope = { ctx: rec.ctx, runId: rec.runId, agentId: rec.agent?.id ?? null, providerId, ...(rec.tc.abortSignal ? { signal: rec.tc.abortSignal } : {}) };
  const asked = JUDGED_CHECKS.flatMap((check) => {
    const mode = modeOf(check.kind);
    if (mode === "off" || !check.applies(r.input)) return [];
    const t0 = performance.now();
    const done = decide(scope, check.kind, check.input(r.input) as never).then((dec) => {
      const f = check.finding(dec as never, r.input);
      const action: QualityAction = f ? (mode === "on" ? "hit" : "shadow") : check.logOnly?.(dec as never) ? "log" : dec.status === "decided" ? "miss" : "failed";
      recordQuality(rec, { check: check.id, action, via: "decide", severity: check.severity, mode, status: dec.status, ...(dec.p !== undefined ? { p: dec.p } : {}), ms: performance.now() - t0 });
      return mode === "on" ? f : null;
    });
    return [{ check, mode, done }];
  });
  // shadow 的不等（不改回答、不拖慢收尾）；on 的按顺序取第一项命中的
  for (const a of asked) {
    if (a.mode !== "on") continue;
    const f = await a.done.catch(() => null);
    if (f) {
      recordChecked(rec, a.check.id, false);
      return { kind: f.kind, content: withLanguageAnchor(f.content, st.question), check: a.check.id };
    }
  }
  recordChecked(rec, null, false);
  return null;
}
