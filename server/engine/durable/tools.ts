// 适配层：把 Kumi 现有工具（pi-agent-core 0.x 的 AgentHarnessTool 形状：
// execute(toolCallId, params, onUpdate, toolContext, invocation, context)）包成 pi-durable 的 defineTool。
// 迁移计划 docs/superpowers/plans/2026-10-13-pi-durable-migration.md §4、§5.1 B4。业务代码只经 server/engine/durable/ 接触 pi-durable。
//
// 对应关系：
//   - replay：Kumi 的 markIdempotent / markReadOnly 登记（ToolContext.idempotent / readOnly）决定——幂等或只读的是 "safe"
//     （崩溃后重跑），其余一律 "unsafe"（崩溃后模型拿到 interrupted，不重跑）。未登记 = unsafe（与 toolIsIdempotent 的安全默认一致）。
//   - invocation.operationId：conversationId + callId，跨恢复不变（approval.ts 的内容寻址去重、HTTP 工具的幂等键靠它）。
//   - invocation.getMemo / setMemo：durable 的 api.memo 是「首写者胜」、没有删除；Kumi 只用来记一次性决定，够用。
//   - onUpdate(partial)：partial.details 写进 api.details（按 progress 策略合并提交，崩溃后作为 interrupted 结果的一部分）。
//   - executionMode、prepareArguments（withJsonArgs 的参数容错）原样透传；结果的 isError 透传。
//   - toolContext.lane：每次调用给一个 durable 版的「激活名单」（getActiveTools / setActiveTools），
//     deferred-tools 的 activateDeferred、本体动作「打开后马上能用」不用改就能在 durable 下工作：
//     setActiveTools = api.commit(configure(tx, conversationId, { tools }))，下一次请求生效，变化以位置 system 条目进记录，
//     首条 system 在最前（1.1.0），前缀不变、提示缓存保住。
import { configure, defineTool, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

type KumiToolResult = { content: unknown[]; details?: unknown; isError?: boolean };

/** Kumi 工具的最小形状（与 pi-agent-core 0.x 的 AgentHarnessTool 一致，不 import 旧包的类型，避免两套 pi-ai 类型纠缠）。 */
export type KumiToolLike<TToolContext> = {
  name: string;
  label?: string;
  description: string;
  parameters: unknown;
  executionMode?: "parallel" | "sequential";
  prepareArguments?: (args: unknown) => unknown;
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

/** replay 判定要读的登记（ToolContext 的子集） */
export type ReplayMarks = { idempotent?: Map<string, boolean>; readOnly?: Map<string, "local" | "remote"> };

/** 幂等或只读的工具 safe，其余（含未登记）unsafe */
export function replayFor(marks: ReplayMarks | undefined, toolName: string): "safe" | "unsafe" {
  return marks?.idempotent?.get(toolName) === true || marks?.readOnly?.has(toolName) ? "safe" : "unsafe";
}

export type DurableToolOptions = {
  /** 覆盖登记得出的 replay；不填时按 toolContext 的 idempotent / readOnly 登记判定 */
  replay?: "safe" | "unsafe";
};

/** 「激活名单」的 durable 实现：Kumi 工具通过 toolContext.lane 调用（形状与 pi-agent-core 的 AgentLane 这两个方法一致） */
export type DurableLane = {
  getActiveTools(context: Context): Promise<string[]>;
  setActiveTools(names: string[], context: Context): Promise<void>;
};

/** 这次调用所在会话的激活名单：读 = 当前 agent 提供的工具；写 = configure({ tools })，只认注册表里有的工具名 */
export function durableLane(api: Pick<ToolExecutionApi, "agent" | "commit" | "conversationId" | "registry">): DurableLane {
  return {
    async getActiveTools(context) {
      return (await api.agent(context)).tools.map((t) => t.name);
    },
    async setActiveTools(names, context) {
      const installed = new Map(api.registry.tools().map((x) => [x.tool.name, x.tool] as const));
      const tools = [...new Set(names)].map((n) => installed.get(n)).filter((t): t is ToolRegistration => !!t);
      await api.commit((tx) => configure(tx, api.conversationId, { tools }), context);
    },
  };
}

/**
 * 给工具的 toolContext 换上这次调用的 lane：读写其余字段都落到原对象上（工具运行中往 tc 里登记的东西不丢），
 * 只有 lane 是这次调用自己的。toolContext 不是对象时原样返回。
 */
function withLane<T>(toolContext: T, lane: DurableLane): T {
  if (!toolContext || typeof toolContext !== "object") return toolContext;
  return new Proxy(toolContext as object, {
    get: (target, prop) => (prop === "lane" ? lane : Reflect.get(target, prop, target)),
  }) as T;
}

export function toDurableTool<TToolContext>(
  tool: KumiToolLike<TToolContext>,
  toolContext: TToolContext,
  options: DurableToolOptions = {},
): ToolRegistration {
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as any,
    replay: options.replay ?? replayFor(toolContext as ReplayMarks, tool.name),
    ...(tool.executionMode ? { executionMode: tool.executionMode } : {}),
    ...(tool.prepareArguments ? { prepareArguments: tool.prepareArguments as (args: unknown) => any } : {}),
    async execute(args, api, context) {
      const operationId = `${api.conversationId}:${api.callId}`;
      const result = await tool.execute(
        api.callId,
        args,
        (partial) => {
          if (partial.details !== undefined) void api.details(partial.details as JsonValue, context).catch(() => undefined);
        },
        withLane(toolContext, durableLane(api)),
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
        ...(result.isError ? { isError: true } : {}),
      };
    },
  });
}
