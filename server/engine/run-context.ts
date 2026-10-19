// 运行登记：runId → 这次运行的 ctx / agent / toolContext / 计量与运行保护状态。
//
// durable 扩展（server/engine/durable/kumi-run.ts 的钩子、prompt.ts 的 section）拿到的只有会话与 conversation，
// 由 run-state.ts 按会话 / conversation 找到运行号，再 runOf() 拿到整份记录；审批钩子（run-config.ts 的
// approvalInfoFromRegistry）、计量、运行保护都从这里读。
import type { Context } from "../store";
import type { AgentConfig, Resource } from "../../shared/types";
import type { ToolContext } from "./tools";
import type { MentionPrompt } from "./mention";
import type { Locale } from "../../shared/i18n/index.ts";

export type RunRecord = {
  runId: string;
  ctx: Context;
  agent: Resource<AgentConfig>;
  tc: ToolContext;
  /** 用户问到、工作空间里还没接入的平台（隐藏提示算出，门槛 C02）：回答下面固定写一行「X 的数据还没接入」并给「连接 X / 上传表格」 */
  missingPlatforms?: string[];
  /** 这次运行的隐藏提示里给模型看的记忆原文（按记忆里的定义回答，server/engine/intent-hints.ts）：回答照抄原文算外露 */
  hintedMemories?: string[];
  /** 这次运行发过的「连接 X / 上传表格」（connect_offer 事件；server/engine/connect-first.ts 合并用） */
  connectOffer?: import("../../shared/connect-first.ts").ConnectOfferInfo;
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
   * 下一次请求前（loop-guard 的 transform_context）等上一次回复的扣减落库，再判积分是否用完（计量在 provider 层异步落库）
   */
  usageSeen?: number;
  usageDone?: number;
  usageWaiters?: (() => void)[];
  assistantBase?: number;
  /** durable 轨道：provider 层计量按价目表算出的参考成本（微美元）累计；连接上没填单价时 runs.cost 用它 */
  meterCostMicros?: number;
  /** 这次运行成功读过的工作空间资产（read_reference / query_table，durable 的 afterTool 记下）：compute_metric 的 basisAsset 按它核对（审计 #78） */
  assetsRead?: Set<string>;
  /** 运行登记的时间（判断「结束搭建」是不是这次运行中途点的，server/engine/tool-unavailable.ts） */
  startedAt?: number;
  /** 这次运行在 durable 宿主里的把手（server/engine/durable/kumi-run.ts）；只登记不跑的运行（单测手搓）没有 */
  durable?: DurableRunHandle;
};

/** 钩子 / 工具要用到的这次运行的东西 */
export type DurableRunHandle = {
  /** 这次运行所在 conversation 的 provider sessionId（生成参数登记的键；子 Agent 是它的子 conversation 的） */
  providerSid: string;
  /** 工作空间 Models 的生成参数登记表（收尾轮 wrapUp、积分 deny） */
  params: import("./durable/generation-params.ts").GenerationParamsRegistry;
  /** 记出处：提交进会话文档 kumi.sources（宿主 watch 到变化发 sources_used） */
  noteSources: (refs: import("../../shared/sources.ts").SourceRef[]) => void;
  /** 运行中补装并激活工具（本体动作「打开后这次运行马上能用」）：kumi-tools 同名替换成带上它们的版本，再 configure 进当前工具集 */
  addTools: (tools: unknown[]) => Promise<void>;
  /**
   * 搭建模式切换（server/engine/tools.ts applyBuildTools）：重编译出的工具同名替换进 kumi-tools，当前工具集撤掉 remove、加上 add。
   * 可选：只登记不跑的运行没有。
   */
  swapTools?: (tools: unknown[], diff: { add: string[]; remove: string[] }) => Promise<void>;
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
  rec.startedAt ??= Date.now();
  runs.set(rec.runId, rec);
  return () => {
    if (runs.get(rec.runId) === rec) runs.delete(rec.runId);
  };
}

export function runOf(runId: string): RunRecord | undefined {
  return runs.get(runId);
}
