// 生成参数与轮数守卫。
//
// 背景（2026-09-30 review 结论）：切到 Harness 后，AgentConfig 里的 temperature、
// maxTokens（OpenAI 协议下）、maxTurns 三项全部失效——AgentHarnessStreamOptions 没有
// temperature / maxTokens 字段，harness 的普通对话轮也不往 options 里塞 maxTokens
// （见 harness.ts 顶部 [T5-A]）；maxTurns 则在删除旧运行时（158b946）时一并丢了。
//
// 修法都用 harness 自己的挂点：
//   - before_payload 钩子：payload 已经是 provider 请求体，按 model.api 直接写字段。
//     openai-completions 的上限字段名由 compat.maxTokensField 决定（pi-ai 探测出来的，
//     见 openai-completions.js buildParams），默认 "max_tokens"。anthropic 的 max_tokens
//     已由 model.maxTokens 决定（harness.ts 的 resolveAgentModel 覆盖过），不重复写；
//     temperature 与 extended thinking 互斥、且 Opus 4.7+ 拒绝非默认值——照抄 pi-ai
//     自己的判定（anthropic-messages.js:828-834）。
//   - turn_end 事件：按 runId 计数，达到 maxTurns 就 requestAbort。before_run_end 不能
//     用：它在运行结束时才触发，救不了正在循环的运行。
import { type HookHandler } from "./agent-types.ts";
import type { HarnessEvent } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { runOf } from "./run-context";
import { requestRunCancel } from "./concurrency";
import { loopGuardTurnEnd, MAX_TURNS_REASON } from "./loop-guard";

/** temperature 为 null / undefined = 不设，请求里不带，模型用自己的默认值（新建 Agent 的默认，走查 11 X1） */
export type GenerationConfig = { temperature: number | null | undefined; maxTokens: number };

export { MAX_TURNS_REASON };

export function patchPayload(payload: unknown, model: Model<Api>, cfg: GenerationConfig): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const p = payload as Record<string, unknown>;
  const compat = ((model as { compat?: Record<string, unknown> }).compat ?? {}) as Record<string, unknown>;
  switch (model.api) {
    case "openai-completions": {
      const field = (compat.maxTokensField as string | undefined) ?? "max_tokens";
      const out: Record<string, unknown> = { ...p };
      // 不设温度、或模型不接受自定义温度（server/engine/sampling.ts 的能力表 / 上游 400 学到的）时不写
      if (typeof cfg.temperature === "number" && compat.supportsTemperature !== false) out.temperature = cfg.temperature;
      if (cfg.maxTokens > 0) out[field] = cfg.maxTokens;
      return out;
    }
    case "anthropic-messages": {
      const out = withToolHistoryGuard(p);
      if (typeof cfg.temperature !== "number") return out;
      if (p.thinking !== undefined) return out;
      if (compat.supportsTemperature === false) return out;
      return { ...out, temperature: cfg.temperature };
    }
    default:
      return payload;
  }
}

/** 历史里有工具块、请求却没有声明工具时补的占位工具（Anthropic 协议） */
export const NO_TOOLS_PLACEHOLDER = "no_tools_available";

/**
 * Anthropic 协议拒绝「历史里有 tool_use / tool_result、请求里却没有 tools」的请求（400：Requests which include `tool_use` or
 * `tool_result` blocks must define tools）。会话里 @ 点名一个没有任何工具的 Agent、或 Agent 解绑了全部工具后，历史里仍留着
 * 之前的工具调用——OpenAI 兼容协议 pi-ai 自己补 `tools: []`，Anthropic 协议不补（A0 验证，at-agent 设计「实现记录」）。
 * 这里补一个不可调用的占位工具并用 tool_choice none 禁止调用：历史原样保留（推理签名、工具块都不改写）。
 */
export function withToolHistoryGuard(p: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(p.tools) && p.tools.length) return p;
  const messages = Array.isArray(p.messages) ? (p.messages as { content?: unknown }[]) : [];
  const hasToolBlocks = messages.some((m) => Array.isArray(m.content) && (m.content as { type?: string }[]).some((b) => b?.type === "tool_use" || b?.type === "tool_result"));
  if (!hasToolBlocks) return p;
  return {
    ...p,
    tools: [{ name: NO_TOOLS_PLACEHOLDER, description: "Placeholder. No tools are available in this turn; do not call it.", input_schema: { type: "object", properties: {} } }],
    tool_choice: { type: "none" },
  };
}

/** before_payload 钩子：从运行注册表拿这次运行的 Agent 配置，改写请求体。 */
export function createPayloadHook(): HookHandler<"before_payload"> {
  return (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const cfg = rec.agent.data;
    return {
      payload: patchPayload(event.payload, event.model, {
        temperature: cfg.temperature,
        maxTokens: cfg.maxTokens,
      }),
    };
  };
}

export function turnLimitReached(turns: number, maxTurns: number): boolean {
  return maxTurns > 0 && turns >= maxTurns;
}

/**
 * turn_end 监听器：计轮数，交给运行保护（server/engine/loop-guard.ts）判重复与上限。注册到 harness.events.on("turn_end")。
 * 达到 maxTurns 时先给一轮不带工具的收尾（评估运行除外），收尾轮仍调工具才中止。
 * 只在"这一轮还要继续"（有工具结果，模型下一轮还会被调用）时才算超限：第 N 轮正常作答
 * 收尾的运行不是超限（评审 I1；旧运行时同样只在最后一条是 toolResult 时判 limited）。
 */
export function createTurnGuard(): (event: Extract<HarnessEvent, { type: "turn_end" }>) => void {
  return (event) => {
    const rec = runOf(event.runId);
    if (!rec) return;
    rec.turns += 1;
    const verdict = loopGuardTurnEnd(rec, event, turnLimitReached(rec.turns, rec.agent.data.maxTurns));
    if (verdict.stop) requestRunCancel(event.runId, verdict.stop);
  };
}
