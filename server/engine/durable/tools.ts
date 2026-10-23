// 适配层：把 Kumi 工具（KumiTool，server/engine/agent-types.ts：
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
//   - 原生工具（KumiTool.durable，沙箱 bash / read / write / edit）：直接用 pi-durable 的注册（outputLimits、api.output 流式输出、
//     诊断都是原生的），只把 api.env 换成工具上下文给的沙箱；replay 仍按登记（read safe，其余 unsafe）。
import { AsyncLocalStorage } from "node:async_hooks";
import { configure, defineTool, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { toolSpanContext } from "../telemetry.ts";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

type KumiToolResult = { content: unknown[]; details?: unknown; isError?: boolean };

/** Kumi 工具的最小形状（KumiTool 的结构子集，这里不 import 它，免得 durable 适配层反过来依赖业务类型）。 */
export type KumiToolLike<TToolContext> = {
  name: string;
  /**
   * durable 下崩溃后重跑的方式，覆盖按 idempotent / readOnly 登记得出的值。call_agent 用 "safe"：它本身不幂等，
   * 但重跑会按任务拥有的子会话与 requestId 找回同一个子运行（恢复批 V3），不会再委派一次。
   */
  durableReplay?: "safe" | "unsafe";
  /** 结果的大小上限（pi-durable 默认 50KB，超出从尾部截掉）：带整份技能说明的结果（start_build、load_skill）要放宽 */
  outputLimits?: { maxBytes?: number; maxLines?: number };
  /** pi-durable 原生工具：用 registration，api.env 换成 env(toolContext)（{ error } 时返回 isError 结果） */
  durable?: { registration: ToolRegistration<any, any>; env(toolContext: TToolContext): Promise<ExecutionEnv | { error: string }> };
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

export type DurableToolOptions<TToolContext = unknown> = {
  /** 覆盖登记得出的 replay；不填时按工具的 durableReplay、再按 toolContext 的 idempotent / readOnly 登记判定 */
  replay?: "safe" | "unsafe";
  /**
   * 按这次调用所在的 conversation 取工具上下文（恢复批 V3：子 Agent 跑在同一个 Harness 的子 conversation 上，同名工具
   * 要拿子运行自己的 tc）。返回 undefined 时用编译时的 toolContext。
   */
  contextFor?: (conversationId: string, context: Context) => TToolContext | undefined | Promise<TToolContext | undefined>;
  /** replay 判定读的登记；不给时读 toolContext 的（合并了子 Agent 工具集的登记时用，子 Agent 独有的工具也按它自己的登记） */
  marks?: ReplayMarks;
};

/** 正在执行的 durable 工具调用的 api（call_agent 要用 api.commit / api.conversation / api.taskId 建任务拥有的子会话） */
const currentApi = new AsyncLocalStorage<{ api: ToolExecutionApi; context: Context }>();

/** 当前 durable 工具调用的 api 与 context；不在 durable 工具调用里（旧运行时、单测直接调 execute）时为 undefined */
export function currentToolApi(): { api: ToolExecutionApi; context: Context } | undefined {
  return currentApi.getStore();
}

/** 「激活名单」的 durable 实现：Kumi 工具通过 toolContext.lane 调用（getActiveTools / setActiveTools） */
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
 * 只有 lane 是这次调用自己的。代理对象按 toolContext 缓存、身份稳定（工具里以 tc 为键的 WeakMap——提问退回计数等——
 * 跨调用仍认得同一个运行）；lane 按当前调用（AsyncLocalStorage）取，并行的调用互不串。toolContext 不是对象时原样返回。
 */
const currentLane = new AsyncLocalStorage<DurableLane>();
const proxies = new WeakMap<object, object>();
function withLane<T>(toolContext: T): T {
  if (!toolContext || typeof toolContext !== "object") return toolContext;
  const target = toolContext as object;
  let p = proxies.get(target);
  if (!p) {
    p = new Proxy(target, {
      get: (t, prop) => (prop === "lane" ? (currentLane.getStore() ?? Reflect.get(t, prop, t)) : Reflect.get(t, prop, t)),
    });
    proxies.set(target, p);
  }
  return p as T;
}

export function toDurableTool<TToolContext>(
  tool: KumiToolLike<TToolContext>,
  toolContext: TToolContext,
  options: DurableToolOptions<TToolContext> = {},
): ToolRegistration {
  const replay = options.replay ?? tool.durableReplay ?? replayFor(options.marks ?? (toolContext as ReplayMarks), tool.name);
  if (tool.durable) return nativeTool(tool, tool.durable, toolContext, replay, options);
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as any,
    replay,
    ...(tool.executionMode ? { executionMode: tool.executionMode } : {}),
    ...(tool.outputLimits ? { outputLimits: tool.outputLimits } : {}),
    ...(tool.prepareArguments ? { prepareArguments: tool.prepareArguments as (args: unknown) => any } : {}),
    async execute(args, api, context) {
      const tc = (options.contextFor ? await options.contextFor(String(api.conversationId), context) : undefined) ?? toolContext;
      // 运行号（Kumi 的 runId，跨恢复不变）：与旧 harness 的 drive.operationId 同值——审批动作号、HTTP 幂等键、
      // 运行保护的复用都按它反查这次运行；工具上下文没有运行号（单测手搓）时退回 conversationId:callId
      const runId = (tc as { runId?: unknown } | undefined)?.runId;
      const operationId = typeof runId === "string" && runId ? runId : `${api.conversationId}:${api.callId}`;
      const result = await currentApi.run({ api, context }, () => currentLane.run(durableLane(api), () => tool.execute(
        api.callId,
        args,
        (partial) => {
          if (partial.details !== undefined) void api.details(partial.details as JsonValue, context).catch(() => undefined);
        },
        withLane(tc),
        {
          invocationId: String(api.taskId),
          operationId,
          turnId: `${api.conversationId}:${api.callId}`,
          getMemo: (name) => api.memo<JsonValue>(name, context),
          async setMemo(name, value) {
            if (value !== undefined) await api.memo<JsonValue>(name, value, context);
          },
        },
        // 运行追踪：工具内部的子 span（卡片核对、本体查询…）挂在这次调用的 span 下（收尾批 E2）
        toolSpanContext(context, tc, api.callId),
      )));
      return {
        output: result.content as any,
        ...(result.details !== undefined ? { details: result.details as JsonValue } : {}),
        ...(result.isError ? { isError: true } : {}),
      };
    },
  });
}

/** api 的代理：只换 env，其余成员落到原 api（方法 bind 回原对象） */
function withEnv(api: ToolExecutionApi<any>, env: ExecutionEnv): ToolExecutionApi<any> {
  return new Proxy(api, {
    get(target, prop) {
      if (prop === "env") return env;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/** 原生工具的同名包装注册：先按这次调用的工具上下文取执行环境，再调原生 execute */
function nativeTool<TToolContext>(
  tool: KumiToolLike<TToolContext>,
  native: NonNullable<KumiToolLike<TToolContext>["durable"]>,
  toolContext: TToolContext,
  replay: "safe" | "unsafe",
  options: DurableToolOptions<TToolContext>,
): ToolRegistration {
  const reg = native.registration;
  return {
    ...reg,
    name: tool.name,
    // Kumi 给原生工具补的说明（server/engine/sandbox.ts：bash 不是取数工具）
    description: tool.description || reg.description,
    replay,
    // 参数容错（withJsonArgs）照旧：原生注册没有自己的才用 Kumi 的
    ...(!reg.prepareArguments && tool.prepareArguments ? { prepareArguments: tool.prepareArguments as (args: unknown) => any } : {}),
    async execute(args, api, context) {
      const tc = (options.contextFor ? await options.contextFor(String(api.conversationId), context) : undefined) ?? toolContext;
      const env = await native.env(tc);
      if ("error" in env) return { output: [{ type: "text", text: env.error }], isError: true };
      return reg.execute(args, withEnv(api, env), toolSpanContext(context, tc, api.callId));
    },
  };
}

type Diagnostic = { severity: string; message: string; code?: string };

/**
 * 不经 Harness 直接跑一个原生工具（单测、非 durable 调用方）：api 只给 env / now / output / retainedOutput / diagnostic / details，
 * 结果形状与 Harness 落盘的一致——没给 output 时用收集到的输出，诊断渲染成末尾的 <harness> 段，抛错转成 isError。
 */
export async function executeNativeTool(
  reg: ToolRegistration<any, any>,
  args: unknown,
  env: ExecutionEnv,
  context: Context,
): Promise<{ content: { type: "text"; text: string }[] | any[]; details: any; isError?: boolean }> {
  let output = "";
  let details: unknown;
  const diagnostics: Diagnostic[] = [];
  const decoder = new TextDecoder();
  const api = {
    env,
    callId: "direct",
    outputWindow: undefined,
    now: () => Date.now(),
    output: (chunk: string | Uint8Array) => void (output += typeof chunk === "string" ? chunk : decoder.decode(chunk)),
    retainedOutput: () => ({ text: output, truncated: false }),
    diagnostic: (d: Diagnostic) => void diagnostics.push(d),
    details: async (v: unknown) => void (details = v),
  } as unknown as ToolExecutionApi<any>;
  let result: { output?: unknown[]; details?: unknown; isError?: boolean; diagnostics?: readonly Diagnostic[] };
  try {
    result = await reg.execute(args as never, api, context);
  } catch (e) {
    result = { isError: true, diagnostics: [{ severity: "error", code: "tool_error", message: e instanceof Error ? e.message : String(e) }] };
  }
  const content: any[] = [...(result.output ?? (output ? [{ type: "text", text: output }] : []))];
  const all = [...diagnostics, ...(result.diagnostics ?? [])];
  if (all.length) content.push({ type: "text", text: `<harness>\n${all.map((d) => `[${d.severity}] ${d.message}`).join("\n")}\n</harness>` });
  return { content, details: result.details ?? details, ...(result.isError ? { isError: true } : {}) };
}
