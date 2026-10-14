// Kumi 自己的 Agent 运行类型（收尾批 E3：旧 Core 包删除后的落点）。
//
// 运行时是 pi-durable（server/engine/durable/）。这里只放业务代码共用、与运行时无关的几样东西：
//   - 工具的形状 KumiTool：compileTools 编出的工具都是这个形状，server/engine/durable/tools.ts 的 toDurableTool 包成 durable 工具；
//   - 工具结果、消息（AgentMessage = pi-ai 消息 + Kumi 的 custom 消息）；
//   - 技能 / 提示词模板的形状与展开（技能命令、模板命令在提交前展开成普通消息）；
//   - Kumi 内部钩子协议（KumiHookMap / HookHandler）：审批、运行保护、出处、隐藏提示等钩子的实现按它写，
//     durable 扩展（server/engine/durable/kumi-run.ts、extensions.ts）把 beforeTool / afterTool / beforeRequest 适配成这些调用。
// chord 的 Context 与 BACKGROUND_CONTEXT 也从这里转出，业务代码不用分别记 chord 的两个入口。
import type { Static, TSchema } from "typebox";
import type { Context } from "@earendil-works/chord";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Api, ImageContent, JsonValue, Message, Model, TextContent, Usage } from "@earendil-works/pi-ai";

/** 带整份技能说明的工具结果的上限（内置技能接近 50KB，ontology-builder 合流后超过了默认上限、说明整段被截掉） */
export const SKILL_RESULT_LIMITS = { maxBytes: 256 * 1024, maxLines: 20_000 } as const;

export type { Context as ChordContext } from "@earendil-works/chord";
export { BACKGROUND_CONTEXT, createContextKey, withContextValue } from "@earendil-works/chord/context";
export type { JsonValue } from "@earendil-works/pi-ai";

// ---------------------------------------------------------------- 工具

/** 工具结果（给模型的 content + 给界面 / 日志的 details） */
export interface AgentToolResult<T = unknown> {
  content: (TextContent | ImageContent)[];
  details: T;
  /** 不抛错地报告失败：模型把 content 当错误结果看，details 照样留给界面 */
  isError?: boolean;
  usage?: Usage;
}

/** 一次工具调用的稳定身份（崩溃后重跑不变）；memo 是 durable 的 api.memo（首写者胜） */
export interface ToolInvocation {
  readonly invocationId: string;
  /** 运行号（Kumi runId）：审批动作号、HTTP 幂等键按它算 */
  readonly operationId: string;
  readonly turnId: string;
  getMemo(name: string): Promise<JsonValue | undefined>;
  setMemo(name: string, value: JsonValue | undefined): Promise<void>;
}

export type ToolUpdateCallback<T = unknown> = (partialResult: AgentToolResult<T>) => void;

/** Kumi 工具：compileTools 的产物，toDurableTool 包成 pi-durable 的 defineTool */
export type KumiTool<TContext = unknown, TParameters extends TSchema = TSchema, TDetails = unknown> = {
  name: string;
  /** 界面上的名字 */
  label: string;
  description: string;
  parameters: TParameters;
  /** 原始参数在校验前的容错（withJsonArgs） */
  prepareArguments?: (args: unknown) => Static<TParameters>;
  executionMode?: "parallel" | "sequential";
  /** 覆盖按 idempotent / readOnly 登记得出的 replay（call_agent 用 "safe"） */
  durableReplay?: "safe" | "unsafe";
  /** 结果的大小上限（pi-durable 默认 50KB，超出从尾部截掉）：带整份技能说明的结果（start_build、load_skill）要放宽 */
  outputLimits?: { maxBytes?: number; maxLines?: number };
  /**
   * pi-durable 原生工具（沙箱 bash / read / write / edit）：toDurableTool 直接用 registration，只把 api.env 换成
   * env(toolContext) 给的执行环境；给出 { error } 时返回 isError 结果。execute 仍是不经 Harness 的直接执行。
   */
  durable?: { registration: ToolRegistration<any, any>; env(toolContext: TContext): Promise<ExecutionEnv | { error: string }> };
  execute(
    toolCallId: string,
    params: Static<TParameters>,
    onUpdate: ToolUpdateCallback<TDetails>,
    toolContext: TContext,
    invocation: ToolInvocation,
    context: Context,
  ): Promise<AgentToolResult<TDetails>>;
};

// ---------------------------------------------------------------- 消息

/** Kumi 的说明 / 隐藏提示消息（durable 里存成 kumi.note / kumi.hidden 条目，读路径还原成这个形状） */
export interface CustomMessage<T = unknown> {
  role: "custom";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: T;
  timestamp: number;
}

export type AgentMessage = Message | CustomMessage;

/** 一条 Kumi 说明 / 隐藏提示 */
export function createCustomMessage(customType: string, content: CustomMessage["content"], display: boolean, details?: unknown, timestamp: number = Date.now()): CustomMessage {
  return { role: "custom", customType, content, display, ...(details !== undefined ? { details } : {}), timestamp };
}

// ---------------------------------------------------------------- 技能与提示词模板

/** 技能：name / description / filePath 进系统提示词的技能目录，content 是正文 */
export interface Skill {
  name: string;
  description: string;
  content: string;
  /** 技能文件路径（沙箱里的真实路径，或资源里的虚拟路径）；正文里的相对引用按它的目录解析 */
  filePath: string;
  /** 不进模型可见的技能目录，只能显式调用 */
  disableModelInvocation?: boolean;
}

export interface PromptTemplate {
  name: string;
  description?: string;
  content: string;
}

function dirnameOf(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const i = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (i === 2 && normalized[1] === ":") return normalized.slice(0, 3);
  return i <= 0 ? "/" : normalized.slice(0, i);
}

/** 技能命令（/技能名 补充要求）展开成的用户消息 */
export function formatSkillInvocation(skill: Skill, additionalInstructions?: string): string {
  const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${dirnameOf(skill.filePath)}.\n\n${skill.content}\n</skill>`;
  return additionalInstructions ? `${block}\n\n${additionalInstructions}` : block;
}

/** 模板占位符替换：$1、$@、$ARGUMENTS、${@:N}、${@:N:L} */
export function substituteArgs(content: string, args: string[]): string {
  let result = content.replace(/\$(\d+)/g, (_, num: string) => args[parseInt(num, 10) - 1] ?? "");
  result = result.replace(/\$\{@:(\d+)(?::(\d+))?\}/g, (_, startStr: string, lengthStr?: string) => {
    const start = Math.max(0, parseInt(startStr, 10) - 1);
    return (lengthStr ? args.slice(start, start + parseInt(lengthStr, 10)) : args.slice(start)).join(" ");
  });
  const all = args.join(" ");
  return result.replace(/\$ARGUMENTS/g, all).replace(/\$@/g, all);
}

/** 模板命令（/模板名 参数…）展开成的用户消息 */
export function formatPromptTemplateInvocation(template: PromptTemplate, args: string[] = []): string {
  return substituteArgs(template.content, args);
}

// ---------------------------------------------------------------- 压缩

/** 压缩阈值（server/engine/mention.ts compactionForRun 算出，kumi-run 换成 durable 的 settings.compaction） */
export interface CompactionSettings {
  enabled: boolean;
  /** 给摘要请求与输出留的 tokens */
  reserveTokens: number;
  /** 压缩后保留的最近上下文 tokens（约数） */
  keepRecentTokens: number;
}

// ---------------------------------------------------------------- Kumi 内部钩子协议

/**
 * 审批、运行保护、出处、隐藏提示、语言提醒等钩子的事件与返回值。durable 扩展在对应时机构造事件调用它们：
 *   before_tool / after_tool ← beforeTool / afterTool；transform_context ← beforeRequest；
 *   before_run ← 提交用户输入前（一次性隐藏提示）；before_run_end ← onYield；before_payload ← provider 层 onPayload。
 */
export interface KumiHookMap {
  before_run: {
    event: { prompt: AgentMessage[]; resources?: { skills?: Skill[]; promptTemplates?: PromptTemplate[] } };
    result: { messages?: AgentMessage[] } | undefined;
  };
  before_run_end: {
    event: { runId: string; messages: AgentMessage[] };
    result: { followUp?: string } | undefined;
  };
  transform_context: {
    event: { messages: AgentMessage[]; systemPrompt: string };
    result: { messages?: AgentMessage[]; systemPrompt?: string } | undefined;
  };
  before_payload: {
    event: { model: Model<Api>; payload: unknown };
    result: { payload: unknown } | undefined;
  };
  before_tool: {
    event: { toolCallId: string; toolName: string; args: Record<string, JsonValue>; actionId?: string; abortSignal?: AbortSignal };
    result: { args?: Record<string, JsonValue>; block?: { reason: string; terminate?: boolean } } | undefined;
  };
  after_tool: {
    event: {
      toolCallId: string;
      toolName: string;
      args: Record<string, JsonValue>;
      content: AgentToolResult["content"];
      details?: JsonValue;
      isError: boolean;
      usage?: Usage;
    };
    result: { content?: AgentToolResult["content"]; details?: JsonValue; isError?: boolean; usage?: Usage; terminate?: boolean } | undefined;
  };
}

export type HookName = keyof KumiHookMap;
export type HookInvocation<TName extends HookName> = KumiHookMap[TName]["event"] & { lane: string; runId: string };
export type HookHandler<TName extends HookName> = (
  event: HookInvocation<TName>,
  context: Context,
) => Promise<KumiHookMap[TName]["result"]> | KumiHookMap[TName]["result"];
