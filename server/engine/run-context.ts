// 运行上下文注册表：runId → 这次运行的 ctx / agent / toolContext / lane。
//
// 为什么需要它：AgentHarness 现在按会话缓存、被多次运行与多条 lane 复用
// （server/engine/registry.ts），hooks 只在构造时注册一次。钩子拿到的只有
// `event.runId`（= drive 的 operationId = 我们的 runId），必须能从 runId 反查出
// "这次运行是谁发起的、用哪份 Agent 配置、工具上下文是什么"。
//
// harness 的 toolContext / systemPrompt 都支持函数形式，函数入参是 lane.accept /
// lane.drive 传入的 Context（已用 spike 实测，见第一部分账本 S2）。我们把 runId 放进
// Context 值里（RUN_KEY），harness 回调时用 runIdOf(context) 取出 runId，再 runOf()
// 拿到整份记录——这就是 per-lane 差异的传递通道。
import {
  BACKGROUND_CONTEXT,
  createContextKey,
  withContextValue,
  type AgentLane,
  type Context as ChordContext,
} from "@earendil-works/pi-agent-core";
import type { Context } from "../store";
import type { AgentConfig, Resource } from "../../shared/types";
import type { ToolContext } from "./tools";
import type { MentionPrompt } from "./mention";
import type { Locale } from "../../shared/i18n/index.ts";

export const RUN_KEY = createContextKey<string>("kumi.runId");

export type RunRecord = {
  runId: string;
  ctx: Context;
  agent: Resource<AgentConfig>;
  tc: ToolContext;
  lane?: AgentLane;
  sessionId: string;
  parentRunId?: string;
  /** turn_end 计数，供 maxTurns 守卫使用（server/engine/generation.ts）。 */
  turns: number;
  /** usage 事件累计的模型费用（美元），运行收尾写进 runs.cost（server/engine/events.ts）。 */
  cost?: number;
  /** 模型推理累计时长（毫秒），运行收尾写进 runs.reasoningMs（server/engine/events.ts）。 */
  reasoningMs?: number;
  /** 会话里 @ 点名（server/engine/mention.ts）：系统提示词里加哪一节；没有点名过的会话为空。只有顶层运行有 */
  mention?: MentionPrompt;
  /** 发送人的界面语言：判断不出用户消息的语言时，回复语言提醒按它写（server/engine/language-reminder.ts） */
  locale?: Locale;
  /** 发送人的时区（浏览器带的 x-time-zone）：系统提示词里「今天」按它算；没有时用服务器时区 */
  timeZone?: string;
  /** 重复调用检测与收尾轮的状态（server/engine/loop-guard.ts）；第一次用到时建 */
  guard?: import("./loop-guard").LoopGuardState;
  /** 到上限时不进收尾轮、直接停（评估运行：照原上限打分；子运行沿用父运行的） */
  noWrapUp?: boolean;
  /** 计量（计费 B2，server/billing/meter.ts 的 runMeterFor）：usage 事件记在谁名下、来源、模型；演示模型没有 */
  meter?: import("../billing/meter").RunMeter;
  /** usage 事件累计的缓存读 / 写 tokens 与毫积分，运行收尾写进 runs.cacheReadTokens / cacheWriteTokens / credits（server/engine/events.ts） */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  credits?: number;
  /** 计量时扣减给出「透支用光」（计费 B3 接收尾轮） */
  creditsOut?: boolean;
  /**
   * 计费 B3：这次运行收到的 usage 事件数 / 已处理完（扣减落库或不用记）的个数、第一次模型请求前上下文里已有的回复条数。
   * 下一次请求前（loop-guard 的 transform_context）等上一次回复的扣减落库，再判积分是否用完（usage 事件经 lane.watch 异步送达）
   */
  usageSeen?: number;
  usageDone?: number;
  usageWaiters?: (() => void)[];
  assistantBase?: number;
  /** durable 轨道：provider 层计量按价目表算出的参考成本（微美元）累计；连接上没填单价时 runs.cost 用它 */
  meterCostMicros?: number;
  /** durable 轨道（KUMI_RUNTIME=durable，server/engine/durable/kumi-run.ts）的运行把手；旧 harness 的运行没有 */
  durable?: DurableRunHandle;
};

/** durable 轨道下钩子 / 工具要用到的这次运行的东西 */
export type DurableRunHandle = {
  /** 这个会话根 conversation 的 provider sessionId（生成参数登记的键） */
  providerSid: string;
  /** 工作空间 Models 的生成参数登记表（收尾轮 wrapUp、积分 deny） */
  params: import("./durable/generation-params.ts").GenerationParamsRegistry;
  /** 记出处：提交进会话文档 kumi.sources（宿主 watch 到变化发 sources_used） */
  noteSources: (refs: import("../../shared/sources.ts").SourceRef[]) => void;
  /** 运行中补装并激活工具（本体动作「打开后这次运行马上能用」）：kumi-tools 同名替换成带上它们的版本，再 configure 进当前工具集 */
  addTools: (tools: unknown[]) => Promise<void>;
  /** call_agent 子运行（含子孙）上卷来的用量：并进本运行的 inputTokens / outputTokens / 成本 */
  childUsage: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
  /** 本轮已结束的工具（afterTool 记下、afterTools 交给运行保护判本轮） */
  turnResults: { toolCallId: string; toolName: string; isError: boolean; content: unknown }[];
};

/** 一次 usage 事件处理完了（扣减落库，或不用记）：叫醒在等的下一次请求（计费 B3） */
export function markUsageDone(rec: RunRecord): void {
  rec.usageDone = (rec.usageDone ?? 0) + 1;
  const waiters = rec.usageWaiters ?? [];
  rec.usageWaiters = [];
  for (const w of waiters) w();
}

const runs = new Map<string, RunRecord>();

/** 登记一次运行；返回注销函数。注销只删除自己那次登记，避免误删同 runId 的后来者。 */
export function registerRun(rec: RunRecord): () => void {
  runs.set(rec.runId, rec);
  return () => {
    if (runs.get(rec.runId) === rec) runs.delete(rec.runId);
  };
}

export function runOf(runId: string): RunRecord | undefined {
  return runs.get(runId);
}

/** 派生一个带 runId 值的 Context，传给 lane.accept / lane.drive / lane.prompt。 */
export function runContext(runId: string, base: ChordContext = BACKGROUND_CONTEXT): ChordContext {
  return withContextValue(RUN_KEY, runId, base);
}

export function runIdOf(context: ChordContext): string | undefined {
  return context.value(RUN_KEY);
}
