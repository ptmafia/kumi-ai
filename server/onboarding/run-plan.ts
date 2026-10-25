// 对话式上手第 ④ 步「以后不用你来问」（server/onboarding/service.ts）：用户点了「好，每天早上 9:00」，界面替他发出那句话；这次运行由服务端代答
// （provider 层 prefill，同 server/engine/connect-first.ts）——直接调 create_rule（条件按角色定好，shared/onboarding.ts todayRulePlan），
// 走现有的规则确认卡（试跑、现在符合的、可改数字 / 时间，create_rule 一律要人确认）；确认 / 拒绝后用固定的一句收尾，不交给模型。
// 只认上手会话里、上手状态记着的那句话（await.kind = today，逐字相同）；create_rule 不在这一轮的工具里、工具报错（试跑没通过）时交给模型。
import { createHash } from "node:crypto";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { RunRecord } from "../engine/run-context.ts";
import type { PrefillReply } from "../engine/durable/generation-params.ts";
import { onRunFinished } from "../engine/run-hooks.ts";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import { todayRulePlan, type OnboardingState } from "../../shared/onboarding.ts";
import { COPY, ruleCondition, trOf } from "./copy.ts";

export type OnboardingRunPlan = { runId: string; input: string; locale: Locale; time: string; args: Record<string, unknown>; callId: string };

const plans = new Map<string, OnboardingRunPlan>();
const callIdOf = (runId: string) => `call_ko${createHash("sha256").update(runId).digest("hex").slice(0, 16)}r`;

type Msg = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
const msgText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "");
const callsOf = (m: Msg): { id?: string; name?: string }[] => (m.role === "assistant" && Array.isArray(m.content) ? (m.content as { type?: string; id?: string; name?: string }[]).filter((b) => b?.type === "toolCall") : []);
const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== "text") return null;
  return String(content[0].text ?? "");
};

/** 这次运行是不是上手里建「今天」规则的那次：是就登记计划。只读；出错一律不走 */
export async function planOnboardingRun(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<OnboardingRunPlan | null> {
  try {
    if (rec.parentRunId || !rec.ctx.userId || !tools.has("create_rule")) return null;
    const text = textOf(content)?.trim();
    if (!text) return null;
    const { repo } = await import("../db/data-source.ts");
    const { Onboarding } = await import("../db/entities.ts");
    const row = await repo(Onboarding).findOneBy({ workspaceId: rec.ctx.workspaceId, userId: rec.ctx.userId });
    if (!row || row.sessionId !== rec.sessionId) return null;
    const s = JSON.parse(row.state) as OnboardingState;
    const w = s.await;
    if (s.current !== "today" || w?.kind !== "today" || w.text.trim() !== text) return null;
    const { loadRuntime } = await import("../ontology/runtime.ts");
    const rt = await loadRuntime(rec.ctx, { ids: ["core"] });
    const p = todayRulePlan(s.role, new Set(rt.core ? rt.metrics.keys() : []));
    if (!p || !rt.core) return null;
    const time = w.check.replace(/^daily@/, "");
    // 规则名用上手里那句条件（按界面语言写；不写时规则按条件生成的中文标题，英文、日文界面上会出中文，诞生记录与自动化列表都显示它）
    const args = { ontology: rt.core.id, title: ruleCondition(p, trOf(rec.locale ?? "zh")), when: { metric: { name: p.metric, period: p.period, op: p.op, value: p.value, ...(p.of ? { of: p.of } : {}) } }, check: w.check, then: [{ notify: ["creator"] }] };
    const plan: OnboardingRunPlan = { runId: rec.runId, input: text, locale: rec.locale ?? "zh", time, args, callId: callIdOf(rec.runId) };
    plans.set(rec.runId, plan);
    return plan;
  } catch (e) {
    console.warn("[onboarding] 判断建「今天」规则失败，照常交给模型：" + (e instanceof Error ? e.message : String(e)));
    return null;
  }
}

/**
 * 代答：只看请求里的消息，同一状态总给同一个答案（崩溃重放一致）。
 *   - 输入之后还没有助手消息：create_rule（出确认卡）；
 *   - 紧跟着是 create_rule 的结果：建好了 / 拒绝了（或确认超时）用固定的一句收尾；别的错交给模型；
 *   - 其余：null，照常发给模型。
 */
export function onboardingPrefill(plan: OnboardingRunPlan): (context: unknown) => PrefillReply | null {
  return (context) => {
    try {
      const messages = (context as { messages?: Msg[] })?.messages;
      if (!Array.isArray(messages)) return null;
      let at = -1;
      for (let i = messages.length - 1; i >= 0; i--)
        if (messages[i]?.role === "user" && msgText(messages[i].content).trim().startsWith(plan.input)) {
          at = i;
          break;
        }
      if (at < 0) return null;
      const after = messages.slice(at + 1).filter((m) => m?.role === "assistant" || m?.role === "toolResult");
      const names = new Set(getCurrentTools(messages as never).map((t) => t?.name));
      if (!after.length) return names.has("create_rule") ? [{ id: plan.callId, name: "create_rule", arguments: plan.args }] : null;
      const [a, t, ...rest] = after;
      if (rest.length || !a || !t || callsOf(a).length !== 1 || callsOf(a)[0].id !== plan.callId || t.toolCallId !== plan.callId) return null;
      const result = msgText(t.content);
      // 确认卡上拒绝了、超时了（审批层写的固定结果）：按确定的说法收尾；工具出别的错（试跑没通过）交给模型
      const declined = !!t.isError && (result.includes("用户拒绝") || result.includes("审批超时"));
      if (t.isError && !declined) return null;
      return { text: translate(plan.locale, declined ? COPY.todayDeclined : COPY.todayDone, { time: plan.time }) };
    } catch (e) {
      console.warn("[onboarding] 代答判断出错，照常交给模型：" + (e instanceof Error ? e.message : String(e)));
      return null;
    }
  };
}

onRunFinished((e) => void plans.delete(e.runId));
/** 测试用 */
export const _onboardingPlans = plans;
