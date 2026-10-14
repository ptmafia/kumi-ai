// 统一的 afterTool（安全复审 H / I）：工具结果出来、写进记录之前——
//   - 外部内容（server/engine/external-content.ts）：记下这次运行读到过（之后写记忆要先确认）。
import { defineExtension, hook, ToolTask, type Extension, type HookApi, type ToolExecutionResult } from "@earendil-works/pi-durable";
import type { ToolCall } from "@earendil-works/pi-ai";
import { currentRun } from "./run-state.ts";
import { isExternalContentTool, markExternalSeen } from "../external-content.ts";

export const KUMI_EXTERNAL = "kumi-external";

export function kumiExternalContentExtension(sessionId: string): Extension {
  return defineExtension({
    name: KUMI_EXTERNAL,
    hooks: [
      hook(ToolTask, {
        afterTool(call: ToolCall, _result: ToolExecutionResult, api: HookApi) {
          try {
            const rec = currentRun(sessionId, api.conversationId);
            if (rec && isExternalContentTool(rec.tc, call.name)) markExternalSeen(rec.runId);
          } catch {
            /* 记不下就算了：这里不能抛（pi-durable 会吞掉），也不改结果 */
          }
          return undefined;
        },
      }),
    ],
  });
}
