// 轮数上限判定与 Anthropic 请求体的工具历史守卫。
//
// 生成参数（温度、maxTokens、收尾轮的 toolChoice: none）在 provider 层登记（server/engine/durable/generation-params.ts，
// pi-ai 1.x 的 StreamOptions 各协议自己落到请求体的正确字段）；这里只剩两样：
//   - turnLimitReached：运行保护（kumi-run.ts 的 afterTools）判是否到了 Agent 的 maxTurns；
//   - withToolHistoryGuard：provider 层 onPayload 用（历史里有工具块、本轮没有工具时补占位工具）。
import { MAX_TURNS_REASON } from "./loop-guard";

export { MAX_TURNS_REASON };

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

export function turnLimitReached(turns: number, maxTurns: number): boolean {
  return maxTurns > 0 && turns >= maxTurns;
}
