// 统一的 afterTool（安全复审 H / I）：工具结果出来、写进记录之前——
//   - 外部内容（server/engine/external-content.ts）：记下这次运行读到过（之后写记忆要先确认）；
//   - 个人信息打码（I4）：MCP 工具结果、沙箱 bash / read 的输出、edit 结果里的 diff 过 shared/pii-text.ts（手机号、国际电话、邮箱、身份证号），
//     只改文字块与 details，图片等二进制不动。读资产的工具（read_reference / query_table / search_assets / read_attachment）在工具里已打码。
import { defineExtension, hook, ToolTask, type Extension, type HookApi, type ToolExecutionResult } from "@earendil-works/pi-durable";
import type { ToolCall } from "@earendil-works/pi-ai";
import { currentRun } from "./run-state.ts";
import { isExternalContentTool, markExternalSeen } from "../external-content.ts";
import { maskPersonalText, maskPersonalValues } from "../../../shared/pii-text.ts";

// edit 的结果 details 带 diff / patch（原文的行），同样打码
const SANDBOX_OUTPUT = new Set(["bash", "read", "edit"]);

/** 要打码的工具结果（MCP、沙箱 bash / read）：返回打码后的结果；不用打码或没有变化时 undefined */
export function maskExternalResult(name: string, result: ToolExecutionResult): ToolExecutionResult | undefined {
  if (!name.startsWith("mcp_") && !SANDBOX_OUTPUT.has(name)) return undefined;
  let changed = false;
  const content = (result.output ?? []).map((b) => {
    if ((b as { type?: string }).type !== "text") return b;
    const text = String((b as { text?: unknown }).text ?? "");
    const masked = maskPersonalText(text);
    if (masked === text) return b;
    changed = true;
    return { ...b, text: masked };
  });
  const details = result.details === undefined ? undefined : maskPersonalValues(result.details);
  if (details !== undefined && JSON.stringify(details) !== JSON.stringify(result.details)) changed = true;
  return changed ? ({ ...result, output: content, ...(details !== undefined ? { details } : {}) } as ToolExecutionResult) : undefined;
}

export const KUMI_EXTERNAL = "kumi-external";

export function kumiExternalContentExtension(sessionId: string): Extension {
  return defineExtension({
    name: KUMI_EXTERNAL,
    hooks: [
      hook(ToolTask, {
        afterTool(call: ToolCall, result: ToolExecutionResult, api: HookApi) {
          try {
            const rec = currentRun(sessionId, api.conversationId);
            if (rec && isExternalContentTool(rec.tc, call.name)) markExternalSeen(rec.runId);
          } catch {
            /* 记不下就算了：这里不能抛（pi-durable 会吞掉） */
          }
          try {
            return maskExternalResult(call.name, result);
          } catch {
            return undefined;
          }
        },
      }),
    ],
  });
}
