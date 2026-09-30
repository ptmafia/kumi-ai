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
import type { HarnessEvent, HookHandler } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { runOf } from "./run-context";
import { requestRunCancel } from "./concurrency";

export type GenerationConfig = { temperature: number; maxTokens: number };

export const MAX_TURNS_REASON = "已达到最大轮数";

export function patchPayload(payload: unknown, model: Model<Api>, cfg: GenerationConfig): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const p = payload as Record<string, unknown>;
  const compat = ((model as { compat?: Record<string, unknown> }).compat ?? {}) as Record<string, unknown>;
  switch (model.api) {
    case "openai-completions": {
      const field = (compat.maxTokensField as string | undefined) ?? "max_tokens";
      const out: Record<string, unknown> = { ...p, temperature: cfg.temperature };
      if (cfg.maxTokens > 0) out[field] = cfg.maxTokens;
      return out;
    }
    case "anthropic-messages": {
      if (p.thinking !== undefined) return payload;
      if (compat.supportsTemperature === false) return payload;
      return { ...p, temperature: cfg.temperature };
    }
    default:
      return payload;
  }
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

/** turn_end 监听器：达到 maxTurns 时请求中止这次运行。注册到 harness.events.on("turn_end")。 */
export function createTurnGuard(): (event: Extract<HarnessEvent, { type: "turn_end" }>) => void {
  return (event) => {
    const rec = runOf(event.runId);
    if (!rec) return;
    rec.turns += 1;
    // 只在"这一轮还要继续"（有工具结果，模型下一轮还会被调用）时才中止：第 N 轮正常作答
    // 收尾的运行不是超限（评审 I1；旧运行时同样只在最后一条是 toolResult 时判 limited）。
    if (event.toolResults.length > 0 && turnLimitReached(rec.turns, rec.agent.data.maxTurns)) {
      requestRunCancel(event.runId, MAX_TURNS_REASON);
    }
  };
}
