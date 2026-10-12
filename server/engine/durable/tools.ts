// pi-durable 原型：把 Kumi 现有工具（pi-agent-core 0.x 的 AgentHarnessTool 形状：
// execute(toolCallId, params, onUpdate, toolContext, invocation, context)）包成 pi-durable 的 defineTool。
// 不接入任何现有运行路径。
//
// 对应关系：
//   - replay：Kumi 的 markIdempotent / markReadOnly 决定 "safe"，其余一律 "unsafe"（崩溃后给模型 interrupted，不重跑）。
//   - invocation.operationId：conversationId + callId，跨恢复不变（approval.ts 的内容寻址去重靠它）。
//   - invocation.getMemo / setMemo：durable 的 api.memo 是"首写者胜"，没有删除；Kumi 只用来记一次性决定，够用。
//   - onUpdate(partial)：partial.details 写进 api.details（每 100ms 合并提交，崩溃后作为 interrupted 结果的一部分）。
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

type KumiToolResult = { content: unknown[]; details?: unknown };

/** Kumi 工具的最小形状（与 pi-agent-core 0.x 的 AgentHarnessTool 一致，不 import 旧包的类型，避免两套 pi-ai 类型纠缠）。 */
export type KumiToolLike<TToolContext> = {
  name: string;
  label?: string;
  description: string;
  parameters: unknown;
  executionMode?: "parallel" | "sequential";
  execute(
    toolCallId: string,
    params: any,
    onUpdate: (partial: KumiToolResult) => void,
    toolContext: TToolContext,
    invocation: {
      invocationId: string;
      operationId: string;
      turnId: string;
      getMemo(name: string): Promise<JsonValue | undefined>;
      setMemo(name: string, value: JsonValue | undefined): Promise<void>;
    },
    context: any,
  ): Promise<KumiToolResult>;
};

export type DurableToolOptions = {
  /** 幂等 / 只读的工具才是 safe；默认 unsafe */
  replay?: "safe" | "unsafe";
};

export function toDurableTool<TToolContext>(
  tool: KumiToolLike<TToolContext>,
  toolContext: TToolContext,
  options: DurableToolOptions = {},
): ToolRegistration {
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as any,
    replay: options.replay ?? "unsafe",
    ...(tool.executionMode ? { executionMode: tool.executionMode } : {}),
    async execute(args, api, context) {
      const operationId = `${api.conversationId}:${api.callId}`;
      const result = await tool.execute(
        api.callId,
        args,
        (partial) => {
          if (partial.details !== undefined) void api.details(partial.details as JsonValue, context).catch(() => undefined);
        },
        toolContext,
        {
          invocationId: String(api.taskId),
          operationId,
          turnId: operationId,
          getMemo: (name) => api.memo<JsonValue>(name, context),
          async setMemo(name, value) {
            if (value !== undefined) await api.memo<JsonValue>(name, value, context);
          },
        },
        context,
      );
      return {
        content: result.content as any,
        ...(result.details !== undefined ? { details: result.details as JsonValue } : {}),
      };
    },
  });
}
