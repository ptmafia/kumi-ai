// 一次 Kumi 运行在 durable 宿主上的主流程（迁移计划 §5.2 R1 / R3 / R4 / R5 / R6 / R7 / R8）。
//
// wiring.ts 的 driveKumiRun 在编译完工具之后把「建 harness → accept → drive」这一段交给这里的 driveDurableRun；
// 运行前的校验 / 占位、运行后的落库 / run_finished / nextRun 接力仍在 wiring（两条轨道共用）。
//
// 一个进程一个 DurableHost（kumiHost()），一个会话一个 Harness。扩展按会话构造一次（sessionExtensions），被多次运行复用；
// 钩子按 run-state.ts 的 currentRun(sessionId) 拿这次运行的登记（ctx / agent / tc / guard / meter）。安装顺序：
//   kumi-tools      compileAllTools 的结果（toDurableTool）；每次运行 registry.install 同名替换（R1），工具集按会话 configure（R7）
//   kumi-stop-reason afterResponse：带着工具调用却报 stop 的回答（Gemini 等 OpenAI 兼容服务）按 toolUse 算，工具照常执行（排在所有 afterResponse 之前）
//   kumi-guard      beforeTool：运行保护的重复调用判定（排在审批之前）；afterTool：记下工具的原始结果（排在加 [step] 之前）
//   kumi-approval   审批 port → approval.ts 的审批钩子（actions 表、human-wait 等人决定）
//   kumi-edit-note  修改后执行的说明（tool-hooks.ts 登记的），排在 [step] 之后、原内容之前
//   kumi-sources    出处文档 kumi.sources 与 [step:<id>]
//   kumi-prompt     系统提示词 section（prompt.ts）、回复语言 / 日期（beforeRequest）、运行中界面状态的尾巴
//   kumi-run        afterTool：actions 终态；afterTools：轮数与运行保护；beforeRequest：提醒 / 收尾轮；onYield：提问提醒
//
// 运行之间与 cancel / steer / 排队撤回：给 wiring 一个「lane 外形」的把手（DurableLaneShim），登记进 harnessRunLanes /
// cascadeLanes——cancelKumiRun、steerKumiRun、cancelQueuedKumiRun、命令轮询、abortRunCascade、运行保护的 requestRunCancel
// 都不用改就作用在 durable 上（requestAbort → 会话 abort；steer / followUp → inbox；nextRun → 本进程队列，运行结束接力）。
import { offloadPayload } from "../../blobs/payload.ts";
import { TASK_TITLE_TOOL, isFetchTool } from "../../../shared/final-answer.ts";
import { METRIC_CHANGE_TOOLS, isGroupByRefusal, noteModelMoment, type ModelMoment } from "../model-hint.ts";
import { TASK_TITLE_EVENT, autoTaskTitle } from "../../../shared/auto-task-title.ts";
import {
  defineExtension,
  hook,
  GenerationTask,
  ProviderDoc,
  ToolTask,
  type Extension,
  type HookApi,
  type TaskId,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ModelThinkingLevel, ToolCall } from "@earendil-works/pi-ai";
import type { Context as ChordContext } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { msg } from "../../../shared/i18n/index.ts";
import { createProvider, type Api, type Model, type MutableModels, type ProviderStreams } from "@earendil-works/pi-ai";
import { ROOT_CONVERSATION_ID, UsageDoc, type Conversation, type EntryId, type UsageState } from "@earendil-works/pi-durable";

/** 是不是 pi-durable 的根 conversation（主分支不是根时，运行要另登记在主分支上，收尾批 E1） */
const isRootConversation = (id: unknown) => String(id) === String(ROOT_CONVERSATION_ID);
import type { GenerationParamsRegistry } from "./generation-params.ts";
import type { ReplayMarks } from "./tools.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Actions, Runs, UsageEvents } from "../../db/entities.ts";
import { emit, enqueueRunWrite } from "../../runtime.ts";
import { workspaceRedactor, liveRedactor } from "../../redact.ts";
import { id, now, resource, type Context } from "../../store.ts";
import type { AgentConfig, Resource } from "../../../shared/types.ts";
import type { SourceRef } from "../../../shared/sources.ts";
import { workspaceModels } from "../models.ts";
import { modelFor } from "../../runtime.ts";
import { demoStream } from "../../demo.ts";
import { lockedModelId } from "../../provider-inherit.ts";
import { registerRun, runOf, type RunRecord } from "../run-context.ts";
import { rootRunOf } from "../run-tree.ts";
import { toolNeedsApproval, type ToolContext } from "../tools.ts";
import { approvalInfoFromRegistry, runStreamConfig } from "../run-config.ts";
import { computeActionId, createApprovalHook } from "../approval.ts";
import { takeEditNote } from "../tool-hooks.ts";
import { harnessCancelReasons, requestRunCancel } from "../concurrency.ts";
import { deferredToolNames, initialActiveTools } from "../deferred-tools.ts";
import { TOOL_HARD_LIMIT } from "../../../shared/mcp-tools.ts";
import { nextRunQueuers } from "../commands.ts";
import {
  qualityNudgeFor,
  createLoopGuardAfterTool,
  createLoopGuardBeforeTool,
  createLoopGuardTransform,
  FINAL_TURN_MAX_TOKENS,
  guardOf,
  loopGuardTurnEnd,
  markNudged,
  noteAnswerMessage,
} from "../loop-guard.ts";
import { turnLimitReached } from "../generation.ts";
import { withToolHistoryGuard } from "../generation.ts";
import { moveReminderToTail } from "../language-reminder.ts";
import { createAssetHintsBeforeRun } from "../workspace-assets.ts";
import { createChatHistoryBeforeRun } from "../../memory/inject.ts";
import { kumiTurnHint } from "../intent-hints.ts";
import { sourcesFromTool, turnSources } from "../sources.ts";
import { createUiContextBeforeRun, uiContextFor } from "../ui/context.ts";
import { UI_CONTEXT_BLOCK_START } from "../../../shared/ui-context.ts";
import { DurableHost, SessionBusyError, type HostedSession, type HostedSubmission, type KeepLoadedTools, type SessionUse } from "./host.ts";
import type { SettledSubmissionRecord, SubmissionId } from "@earendil-works/pi-durable";
import {
  KUMI_TOOLS,
  initialToolSelection,
  kumiApprovalExtension,
  kumiPromptExtension,
  kumiSourcesExtension,
  kumiStopReasonExtension,
  kumiToolsExtension,
  noteSourcesTx,
  type ApprovalDecision,
  type ApprovalPort,
  type TurnPrelude,
} from "./extensions.ts";
import type { KumiRunEvent } from "./events-map.ts";
import { activeRunId, awaitRun, currentRun, isClaimRewriteText, isNudgeText, isRewriteNudgeText, setActiveRun, setConversationRun, signalOf } from "./run-state.ts";

export { isNudgeText };
import type { RunMeter } from "../../billing/meter.ts";
import { kumiSystemPromptExtension } from "./prompt.ts";
import { subagentTasksExtension } from "./subagent-tasks.ts";
import { kumiExternalContentExtension } from "./external.ts";
import { compactionSpan, kumiTelemetryExtension, toolSpan, traceApproval, type TaskLookup } from "./telemetry.ts";
import { allToolResults, resendNarration, withoutCardClaims } from "./read.ts";
import { assignStepId, forgetStepIds, shortenStepIds, stepIdsReady } from "../step-ids.ts";
import type { StepIdPort } from "./extensions.ts";
import { metaNarration, stripCardClaims } from "../../../shared/claim-text.ts";
import { cardResendRequested, repeatsAnswer } from "../../../shared/run-guard.ts";
import { explainUnavailableTools } from "../tool-unavailable.ts";
import { startupDone, startupStep } from "../run-startup.ts";
import { fastPrefill, noteRunOutput, planFastAnswer } from "../fast-answer.ts";
import { noteTodayOutput } from "../today-answer.ts";

/** 这次事件是不是模型要求高的环节（改本体 / 口径的工具开始、计算指标被退回「不能按 X 分组」）：是就交给 model-hint 判断要不要提示 */
function noteModelMomentOf(runId: string, type: string, data: Record<string, unknown>): void {
  const rec = runOf(runId);
  if (!rec) return;
  const label = (n: string) => rec.tc.labels.get(n) ?? n;
  const name = String(data.name ?? "");
  let moment: ModelMoment | null = null;
  if (type === "tool_started" && METRIC_CHANGE_TOOLS.some((n) => label(n) === name)) moment = "metric_change";
  else if (type === "tool_finished" && data.isError && name === label("compute_metric")) {
    const text = ((data.result as { content?: { text?: string }[] } | undefined)?.content ?? []).map((c) => c.text ?? "").join("");
    if (isGroupByRefusal(text)) moment = "multi_hop";
  }
  if (moment) void noteModelMoment(rec.ctx, { runId, sessionId: rec.sessionId, cfg: rec.tc.effectiveCfg ?? rec.agent.data, parentRunId: rec.parentRunId, moment });
}

const cc = BACKGROUND_CONTEXT;
const warn = (what: string, e: unknown) => console.warn(`[durable-run] ${what}：` + (e instanceof Error ? e.message : String(e)));

// ---------------------------------------------------------------- 演示模型

const DEMO_PROVIDER_ID = "kumi-demo";
/** provider sessionId → 演示流（演示模式的回复按 Agent 绑定的技能 / 指标工具定） */
const demoConfigs = new Map<string, ProviderStreams["stream"]>();
const defaultDemo = demoStream() as unknown as ProviderStreams["stream"];

/** 演示模型由宿主自己注册进工作空间 Models（B3 遗留）：按请求的 provider sessionId 找这个会话的演示流 */
function ensureDemoProvider(models: MutableModels): void {
  if (models.getProvider(DEMO_PROVIDER_ID)) return;
  const stream: ProviderStreams["stream"] = (model, context, options) =>
    (demoConfigs.get(String((options as { sessionId?: string } | undefined)?.sessionId ?? "")) ?? defaultDemo)(model, context, options);
  const demoModel: Model<Api> = {
    id: DEMO_PROVIDER_ID,
    name: "演示模型",
    api: DEMO_PROVIDER_ID,
    provider: DEMO_PROVIDER_ID,
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };
  models.setProvider(
    createProvider({
      id: DEMO_PROVIDER_ID,
      name: "演示模式",
      auth: { apiKey: { name: "演示模式", async resolve() { return { auth: { apiKey: "demo" }, source: "resource-secret" }; } } },
      models: [demoModel],
      api: { [DEMO_PROVIDER_ID]: { stream, streamSimple: stream } },
    }),
  );
}

/** Agent 的模型不在工作空间目录里（连接只注册了默认模型）时补一个同连接的 Model */
function ensureAgentModel(models: MutableModels, provider: Resource, cfg: AgentConfig): { provider: string; modelId: string } {
  // 沿用来的连接锁定来源的模型，Agent / 「Kumi 助手」填的别的模型忽略（安全复核 2）
  const modelId = lockedModelId(provider, cfg.model);
  const p = models.getProvider(provider.id);
  if (p && !p.getModels().some((m) => m.id === modelId)) {
    const extra: Model<Api> = { ...(modelFor(provider, modelId, cfg.maxTokens) as Model<Api>), provider: provider.id };
    const base = p.getModels();
    models.setProvider({ ...p, getModels: () => [...base, extra] });
  }
  return { provider: provider.id, modelId };
}

// ---------------------------------------------------------------- 会话扩展

/** 用旧 harness 的钩子（同一份实现）时合成的事件里的运行号；conversationId 是钩子所在的 conversation（子 Agent 的子 conversation 取子运行，恢复批 V3） */
const runIdFor = (sessionId: string, conversationId?: unknown) => activeRunId(sessionId, conversationId) ?? "";
/** 同 runIdFor，子 conversation 的运行还没登记时等它（重启后 call_agent 重跑补登记） */
const runIdAwait = async (sessionId: string, conversationId: unknown, context: unknown) => (await awaitRun(sessionId, conversationId, { signal: signalOf(context) }))?.runId ?? "";

/** 运行保护在审批之前：beforeTool 判重复（收尾轮直接拦下）、afterTool 记原始结果与本轮工具 */
function guardExtension(sessionId: string): Extension {
  const before = createLoopGuardBeforeTool((rec, name, args) => toolNeedsApproval(rec.tc, name, args));
  const after = createLoopGuardAfterTool();
  return defineExtension({
    name: "kumi-guard",
    hooks: [
      hook(ToolTask, {
        async beforeTool(call: ToolCall, api: HookApi, context: ChordContext) {
          const runId = await runIdAwait(sessionId, api.conversationId, context);
          if (!runOf(runId)) return undefined;
          const r = await before({ type: "before_tool", runId, lane: "main", toolCallId: call.id, toolName: call.name, args: call.arguments } as never, cc as never);
          const block = (r as { block?: { reason: string } } | undefined)?.block;
          return block ? { block: block.reason } : undefined;
        },
        afterTool(call: ToolCall, result: ToolExecutionResult, api: HookApi) {
          const runId = runIdFor(sessionId, api.conversationId);
          const rec = runOf(runId);
          if (!rec) return undefined;
          try {
            after({ type: "after_tool", runId, lane: "main", toolCallId: call.id, toolName: call.name, args: call.arguments, isError: !!result.isError, content: result.output ?? [], details: result.details } as never, cc as never);
          } catch (e) {
            warn("运行保护记录失败", e);
          }
          // 工具抛的错在这里还只是诊断（diagnostics），落盘时才渲染进结果文字：一并带上，运行保护才分得清是不是同样的错误
          //（真实复测 r4 q4b：错误文字全是空的，按 handle、product_id 换着试的 6 次不同报错被当成「同样的错误」，第 5 次就收尾了）
          const diags = (result.diagnostics ?? []).map((d) => ({ type: "text" as const, text: `[${d.severity}] ${d.message}` }));
          rec.durable?.turnResults.push({ toolCallId: call.id, toolName: call.name, isError: !!result.isError, content: [...(result.output ?? []), ...diags] });
          // 读过的资产（compute_metric 的 basisAsset 按它核对，审计 #78）
          if (!result.isError)
            for (const ref of sourcesFromTool(call.name, (call.arguments ?? {}) as Record<string, unknown>, result.output ?? []))
              if (ref.kind === "asset") (rec.assetsRead ??= new Set()).add(ref.id);
          return undefined;
        },
      }),
    ],
  });
}

/** 审批 port（B4 遗留）：交给 approval.ts 的审批钩子——actions 表、强制确认、Solo / 免确认、等人（human-wait）、超时 */
function approvalPort(sessionId: string): ApprovalPort {
  const handler = createApprovalHook((runId) => approvalInfoFromRegistry(runId)).handler;
  return {
    async needsApproval(name, args, conversationId) {
      const rec = await awaitRun(sessionId, conversationId);
      if (!rec) return true;
      // 非幂等工具即使平时不用确认，也可能命中「中断后重试」守卫（approval.ts 里判），一并交给它
      return (await toolNeedsApproval(rec.tc, name, args)) || rec.tc.idempotent?.get(name) !== true;
    },
    // 动作号按运行号内容寻址（与旧轨道同一公式），由 kumi-approval 用 api.memo 定下：首个写入者生效，重启后重跑钩子拿到同一个（恢复批 V2）
    actionIdFor: (call, _taskId, conversationId) => computeActionId(runIdFor(sessionId, conversationId), call.id, call.name, call.arguments),
    async decide(req, context) {
      const runId = runIdFor(sessionId, req.conversationId);
      // 等人决定：本进程的唤醒（decideApproval 取走等待方）+ 轮询 actions 表（别的实例 / 重启前做的决定）；钩子被中止（Harness 关闭）时
      // 以中止结束、不落拒绝，重开后重跑钩子接着等同一张卡
      // 运行追踪：确认等待挂在这次工具调用的 span 下，确认卡查数挂在它下面（收尾批 E2）
      return traceApproval(runId, req.call, context, async (traced): Promise<ApprovalDecision> => {
        const r = await handler(
          { type: "before_tool", runId, lane: "main", toolCallId: req.call.id, toolName: req.call.name, args: req.call.arguments, actionId: req.actionId, abortSignal: (context as { abortSignal?: AbortSignal }).abortSignal } as never,
          traced as never,
        );
        const out = r as { block?: { reason: string }; args?: Record<string, unknown> } | undefined;
        if (out?.block) return { approved: false, reason: out.block.reason };
        return out?.args ? { approved: true, arguments: out.args as never } : { approved: true };
      });
    },
  };
}

/** 修改后执行的说明：排在 [step] 之后（kumi-sources 先加 [step]，这里插在它后面） */
function editNoteExtension(sessionId: string): Extension {
  return defineExtension({
    name: "kumi-edit-note",
    hooks: [
      hook(ToolTask, {
        afterTool(call: ToolCall, result: ToolExecutionResult, api: HookApi) {
          const note = takeEditNote(runIdFor(sessionId, api.conversationId), call.id);
          if (!note) return undefined;
          return { ...result, output: [{ type: "text" as const, text: note }, ...(result.output ?? [])] };
        },
      }),
    ],
  });
}

/** 结果前的 [step] 标记与改动说明的顺序：[step] → 说明 → 原内容。kumi-sources 的 [step] 在说明之后加，这里把它挪到最前 */
function stepFirstExtension(): Extension {
  return defineExtension({
    name: "kumi-step-order",
    hooks: [
      hook(ToolTask, {
        afterTool(_call: ToolCall, result: ToolExecutionResult) {
          const c = result.output ?? [];
          const isStep = (b: unknown) => (b as { type?: string; text?: string })?.type === "text" && /^\[step:[^\]]+\]$/.test(String((b as { text?: string }).text ?? "").trim());
          const i = c.findIndex(isStep);
          if (i <= 0) return undefined;
          return { ...result, output: [c[i], ...c.slice(0, i), ...c.slice(i + 1)] };
        },
      }),
    ],
  });
}

/**
 * 界面状态快照（一次性隐藏提示）在记录里排在用户输入前面（write 提交只能放在输入之前），旧运行时它紧跟在用户消息后面：
 * 每次请求把它挪回用户消息后面（只改这次请求，挪法每次相同，前缀稳定、不打掉缓存）。
 */
function uiContextAfterInput<M extends { role: string; content?: unknown }>(messages: readonly M[]): readonly M[] {
  const text = (m: M) => (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? (m.content as { type?: string; text?: string }[]).map((b) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "");
  let out: M[] | null = null;
  const start = UI_CONTEXT_BLOCK_START.trim();
  for (let i = 0; i + 1 < messages.length; i++) {
    const list: readonly M[] = out ?? messages;
    if (list[i].role === "user" && list[i + 1].role === "user" && text(list[i]).trim().startsWith(start)) {
      out = [...list];
      [out[i], out[i + 1]] = [out[i + 1], out[i]];
      i++;
    }
  }
  return out ?? messages;
}

/** kumi-run：actions 终态、轮数与运行保护、提醒 / 收尾轮、提问提醒 */
function runExtension(sessionId: string): Extension {
  const transform = createLoopGuardTransform();
  return defineExtension({
    name: "kumi-run",
    hooks: [
      hook(ToolTask, {
        afterTool(call: ToolCall, result: ToolExecutionResult, api: HookApi) {
          // 工具任务号：tool_finished 事件补任务的 startedAt / endedAt（deliver 里按它查任务记录）
          noteToolTask(sessionId, call.id, api.taskId);
          // 工具执行完：actions 行从 approved 推进到终态（旧 events.ts 的 tool_end 副作用，B5 遗留）
          const runId = runIdFor(sessionId, api.conversationId);
          const rec = runOf(runId);
          if (!rec) return undefined;
          const hide = liveRedactor(rec.ctx.workspaceId);
          const values = { status: result.isError ? "failed" : "completed", result: JSON.stringify(hide({ content: result.output, details: result.details })), updatedAt: now() };
          // 结果超过 64 KB 时先存进对象存储、库里留引用（server/blobs/payload.ts；读的地方还原），在同一条写入队列里按序进行
          enqueueRunWrite(runId, "actions.tool_end", async () => {
            values.result = await offloadPayload(rec.ctx.workspaceId, values.result);
            await repo(Actions).update({ runId, toolCallId: call.id, status: "approved" }, values);
          });
          return undefined;
        },
      }),
      hook(GenerationTask, {
        async afterTools(_assistant, entries, api) {
          const rec = currentRun(sessionId, api.conversationId);
          if (!rec) return;
          rec.turns += 1;
          const results = rec.durable?.turnResults.splice(0) ?? [];
          // 被 beforeTool 拦下的调用（收尾轮、审批拒绝）不经过 afterTool，但同样是本轮的结果：补位，「这一轮还要继续」按结果条目数算
          while (results.length < entries.length) results.push({ toolCallId: "", toolName: "", isError: false, content: [] });
          const verdict = loopGuardTurnEnd(rec, { type: "turn_end", runId: rec.runId, toolResults: results } as never, turnLimitReached(rec.turns, rec.agent.data.maxTurns));
          if (verdict.stop) requestRunCancel(rec.runId, verdict.stop);
        },
        async beforeRequest(request, api, context) {
          const rec = await awaitRun(sessionId, api.conversationId, { signal: signalOf(context) });
          if (!rec) return undefined;
          let messages = uiContextAfterInput(request.messages);
          // 调到这次没有的工具（搭建结束后接着调搭建工具等）：harness 的「Tool x is not available」换成能照着做的说明（只改这次请求）
          messages = explainUnavailableTools(messages, rec.tc.build, rec.startedAt, rec.tc.modulesOn);
          try {
            const r = await transform({ type: "transform_context", runId: rec.runId, lane: "main", messages } as never, cc as never);
            if ((r as { messages?: unknown } | undefined)?.messages) messages = (r as { messages: typeof messages }).messages;
          } catch (e) {
            warn("运行保护提醒失败", e);
          }
          // 收尾轮（轮数 / 时间 / 重复 / 积分）：provider 层不让调工具、输出上限收紧、不过积分闸（照常记账）
          const d = rec.durable;
          if (d && guardOf(rec).phase === "final" && !d.params.get(d.providerSid)?.wrapUp) {
            const limit = rec.agent.data.maxTokens > 0 ? Math.min(rec.agent.data.maxTokens, FINAL_TURN_MAX_TOKENS) : FINAL_TURN_MAX_TOKENS;
            d.params.patch(d.providerSid, { wrapUp: true, maxTokens: limit });
          }
          return messages === request.messages ? undefined : { messages };
        },
        async onYield(answer, api) {
          const rec = currentRun(sessionId, api.conversationId);
          if (!rec) return undefined;
          rec.turns += 1;
          loopGuardTurnEnd(rec, { type: "turn_end", runId: rec.runId, toolResults: [], message: answer } as never, false);
          // 说要提问 / 出卡片 / 调工具却没调，或调用没送达：续一轮隐藏提醒（每次运行最多一次）
          // 质量把关（server/engine/quality/）：规则全部没命中时再问决策服务（on 的题等 ≤ 600ms，shadow 的不等）
          const nudge = await qualityNudgeFor(rec, [answer as never]);
          if (!nudge) return undefined;
          markNudged(rec, nudge.kind, answer);
          return { continue: nudge.content };
        },
      }),
    ],
  });
}

/** 短步骤编号（server/engine/step-ids.ts）：编号表按会话；本进程第一次分配时从会话记录还原 */
function stepIdPort(sessionId: string): StepIdPort {
  const existing = async () => {
    const workspaceId = workspaceOf.get(sessionId);
    return workspaceId ? allToolResults({ workspaceId, sessionId }) : [];
  };
  return {
    assign: (callId, memo) => assignStepId(sessionId, callId, existing, memo),
    shorten: (text) => shortenStepIds(sessionId, text),
    ready: () => stepIdsReady(sessionId, existing),
  };
}

/** 一个会话的扩展（按安装顺序）；kumi-tools 先放空的，每次运行 install 同名替换 */
export function sessionExtensions(sessionId: string, promptExtensions: Extension[]): Extension[] {
  return [
    defineExtension({ name: KUMI_TOOLS, tools: [] }),
    // 带着工具调用却报 stop 的回答按调工具算（Gemini 等 OpenAI 兼容服务）：排在所有 afterResponse 钩子之前
    kumiStopReasonExtension(),
    // 运行追踪：模型请求、工具任务号、压缩（只记、不改；排在审批之前，被拦下的调用也记到任务号；收尾批 E2）
    kumiTelemetryExtension(sessionId),
    guardExtension(sessionId),
    kumiApprovalExtension(approvalPort(sessionId)),
    // 外部内容：记下读到过（之后写记忆要确认，安全复审 H）；排在改动说明、[step] 之前，处理的是工具的原始结果
    kumiExternalContentExtension(sessionId),
    editNoteExtension(sessionId),
    kumiSourcesExtension(stepIdPort(sessionId)),
    stepFirstExtension(),
    ...promptExtensions,
    runExtension(sessionId),
    // 后台子 Agent 的锚任务与投递任务（恢复批 V3，subagent.ts）：任务定义随扩展装上，重启后没跑完的投递任务接着跑
    subagentTasksExtension(),
  ];
}

// ---------------------------------------------------------------- 系统提示词扩展（R2）

type PromptFactory = (sessionId: string) => Extension[];
let promptFactory: PromptFactory = (sessionId) => [
  // R2：系统提示词按 section（只重发变了的）+ 回复语言 / 日期 / 提醒在 beforeRequest（prompt.ts）
  kumiSystemPromptExtension(sessionId),
  // 运行中界面又更新了的状态：每次请求追加在末尾（「关于你」由上面的 section 出，这里不给 aboutYou）
  kumiPromptExtension({
    uiTail: async (conversationId) => {
      const rec = currentRun(sessionId, conversationId);
      // 子 Agent（子 conversation）不带界面状态：界面是给顶层运行的
      return rec && !rec.parentRunId ? ((await uiContextFor(rec.ctx, rec.sessionId))?.text ?? null) : null;
    },
  }),
];
/** prompt.ts 装上自己的 section 与语言钩子 */
export function setPromptExtensions(f: PromptFactory): void {
  promptFactory = f;
}

// ---------------------------------------------------------------- 宿主

const workspaceOf = new Map<string, string>();
/** `${sessionId}\0${callId}` → 工具任务号（afterTool 记、tool_finished 发出时取走） */
const toolTasks = new Map<string, TaskId>();
/** 每个运行最近一次 inbox 的排队项（与本进程 nextRun 队列合在一起发 queue_updated） */
const lastInbox = new Map<string, { entryId: string; kind: string; text: string }[]>();
/** 每个运行这一段回答的助手消息（上一次取数之后起，出卡片不算取数）：要求重写的提醒到来时，界面去掉它们的文字 */
const answerOf = new Map<string, { id: string; calls: boolean; text?: string; hidden?: boolean; saved?: Record<string, unknown> }[]>();
/** 「声称有确认卡」的重写提醒之前的那段回答（运行号 → 条目）：重写稿带元叙述时不用重写稿，重新显示它（删掉声称出卡的那句） */
const claimOrigOf = new Map<string, { id: string; calls: boolean; text?: string; saved?: Record<string, unknown> }[]>();
/** 上一条工具结果是要求重发的 show_card 的运行（重发前只有过程话的文字当场去掉） */
const cardResendOf = new Set<string>();
/** 已经有任务标题（模型调了 set_task_title，或已发过兜底标题）的运行 */
const titledRuns = new Set<string>();

/**
 * 任务标题的兜底（工作卡片）：顶层运行第一次调用取数类工具、同一条回复里没调 set_task_title 时，按这次的用户请求与搭建对象
 * 规则化地给一个标题（shared/auto-task-title.ts，不调模型），发 task_title 事件（落库，会话详情的 runs[].autoTask 从它还原）。
 * 模型之后再调 set_task_title 时界面以模型的为准。
 */
export function noteTaskTitle(ctx: Context, runId: string, content: unknown): void {
  if (titledRuns.has(runId) || !Array.isArray(content)) return;
  const calls = (content as { type?: string; name?: string }[]).filter((b) => b?.type === "toolCall" && typeof b.name === "string");
  if (calls.some((b) => b.name === TASK_TITLE_TOOL)) {
    titledRuns.add(runId);
    return;
  }
  if (!calls.some((b) => isFetchTool(b.name!))) return;
  const rec = runOf(runId);
  if (!rec || rec.parentRunId) return;
  titledRuns.add(runId);
  const auto = autoTaskTitle(rec.tc.userText, rec.tc.build);
  if (auto) emit(ctx, runId, TASK_TITLE_EVENT, auto);
}

/** nextRun（本次运行结束后作为新一轮开始）：inbox 没有这种模式，排在本进程，运行收尾时由 wiring 接力 */
const nextRunQueues = new Map<string, { entryId: string; text: string; by: string }[]>();

function emitQueue(workspaceId: string, runId: string): void {
  const items = [...(lastInbox.get(runId) ?? []), ...(nextRunQueues.get(runId) ?? []).map((q) => ({ entryId: q.entryId, kind: "nextRun", text: liveRedactor(workspaceId)(q.text) as string }))];
  emit({ workspaceId } as Context, runId, "queue_updated", { items });
}

/** tool_started 的参数里 metric 是本体里的名字（不是标题）时换成显示名；找不到或已经是标题时原样 */
export function withMetricTitle(data: Record<string, unknown>, rt: { metrics?: Map<string, { def?: { title?: string } }> } | null | undefined): Record<string, unknown> {
  const args = data.args as Record<string, unknown> | undefined;
  const name = typeof args?.metric === "string" ? args.metric.trim() : "";
  if (!name || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/.test(name) || !rt?.metrics) return data;
  const m = rt.metrics.get(name) ?? [...rt.metrics.entries()].find(([k]) => k.endsWith("." + name))?.[1];
  const title = m?.def?.title;
  return title ? { ...data, args: { ...args, metric: title } } : data;
}

/** afterTool 记下工具任务号（tool_finished 发出时取走；会话关闭时清掉这个会话的） */
export function noteToolTask(sessionId: string, callId: string, taskId: TaskId): void {
  toolTasks.set(`${sessionId}\0${callId}`, taskId);
}

/** 会话关闭：清掉它在本模块进程内表里的项（工作空间、装着的工具、钉住的工具、没取走的工具任务号） */
function forgetSession(sessionId: string): void {
  workspaceOf.delete(sessionId);
  forgetStepIds(sessionId);
  sessionTools.delete(sessionId);
  pinned.delete(sessionId);
  const prefix = `${sessionId}\0`;
  for (const key of toolTasks.keys()) if (key.startsWith(prefix)) toolTasks.delete(key);
}

/** 测试用：进程内表的大小（会话开关之后应回到 0） */
export function _durableRunTableSizes(): { workspaceOf: number; sessionTools: number; pinned: number; toolTasks: number } {
  return { workspaceOf: workspaceOf.size, sessionTools: sessionTools.size, pinned: pinned.size, toolTasks: toolTasks.size };
}

async function deliver(sessionId: string, runId: string, events: KumiRunEvent[]): Promise<void> {
  const workspaceId = workspaceOf.get(sessionId);
  if (!workspaceId || !runId) {
    // 不发事件也要取走 tool_finished 对应的工具任务号，否则留在表里
    for (const ev of events) if (ev.type === "tool_finished") toolTasks.delete(`${sessionId}\0${String(ev.data.callId ?? "")}`);
    return;
  }
  const ctx = { workspaceId } as Context;
  for (const ev of events) {
    if (ev.type === "message_saved") {
      if (ev.data.role === "user" && isNudgeText(String(ev.data.content ?? ""))) {
        // 「重写整段回答」的提醒：重写后的回答替换前面的整段，界面当场去掉（带调用的只去掉文字、卡片照旧；门槛 H01；会话详情由 supersededEntries 同样处理）
        if (isRewriteNudgeText(String(ev.data.content ?? ""))) for (const x of answerOf.get(runId) ?? []) emit(ctx, runId, "message_hidden", x.calls ? { id: x.id, textOnly: true } : { id: x.id });
        if (isClaimRewriteText(String(ev.data.content ?? ""))) claimOrigOf.set(runId, answerOf.get(runId) ?? []);
        else claimOrigOf.delete(runId);
        answerOf.delete(runId);
        cardResendOf.delete(runId);
        continue;
      }
      const msg = ev.data.data as { content?: { type?: string }[]; toolName?: string } | undefined;
      // 这次回答已经写出的文字（收尾时核对「N 个…在 X 以上」看整段，门槛 H01-2）
      const live = runOf(runId);
      if (live) noteAnswerMessage(live, String(ev.data.role ?? ""), msg as never);
      if (ev.data.role === "assistant") {
        const text = Array.isArray(msg?.content) ? (msg.content as { type?: string; text?: string }[]).map((b) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "";
        // 同一段回答里结论又原样写了一遍：前一遍的文字当场去掉（带调用的只去掉文字；会话详情由 supersededEntries 同样处理，门槛重跑 H01-1）
        for (const x of answerOf.get(runId) ?? [])
          if (!x.hidden && repeatsAnswer(x.text, text)) {
            x.hidden = true;
            emit(ctx, runId, "message_hidden", x.calls ? { id: x.id, textOnly: true } : { id: x.id });
          }
        noteTaskTitle(ctx, runId, msg?.content);
        const calls = Array.isArray(msg?.content) && msg.content.some((b) => b?.type === "toolCall");
        // 「声称有确认卡」的重写稿还带元叙述（「我上一条说」）：不用它——去掉它，重新显示原回答（只删声称出卡的那句；会话详情由 supersededEntries 同样处理）
        const orig = claimOrigOf.get(runId);
        claimOrigOf.delete(runId);
        if (orig && metaNarration(text)) {
          emit(ctx, runId, ev.type, ev.data);
          emit(ctx, runId, "message_hidden", calls ? { id: String(ev.data.id), textOnly: true } : { id: String(ev.data.id) });
          for (const x of orig) if (x.saved) emit(ctx, runId, "message_saved", { ...x.saved, content: stripCardClaims(String(x.saved.content ?? "")), data: withoutCardClaims(x.saved.data) });
          continue;
        }
        answerOf.set(runId, [...(answerOf.get(runId) ?? []), { id: String(ev.data.id), calls, text, saved: ev.data as Record<string, unknown> }]);
        // 运行保护要求重发卡片后，重发前只有过程话的那段文字当场去掉（卡片照旧；会话详情由 supersededEntries 同样处理，门槛 H01）
        if (cardResendOf.has(runId) && resendNarration(msg)) emit(ctx, runId, "message_hidden", { id: String(ev.data.id), textOnly: true });
      } else {
        // 展示 / 提问 / 收尾 / 任务标题不算取数（shared/final-answer.ts，与工作卡片同一口径）
        if (!(ev.data.role === "toolResult" && msg?.toolName && !isFetchTool(msg.toolName))) answerOf.delete(runId);
        if (ev.data.role === "toolResult" && cardResendRequested(msg)) cardResendOf.add(runId);
        else cardResendOf.delete(runId);
      }
    }
    // 计算指标的步骤在算的时候就写指标的显示名（模型传的是 platform_roas 这类名字时换成「ROAS（平台口径）」）：只改给界面的事件，模型的参数不变
    if (ev.type === "tool_started") ev.data = withMetricTitle(ev.data, runOf(runId)?.tc.ontology);
    // 改口径、跨层级问数：Kumi 的模型低于推荐水平时提示一句（server/engine/model-hint.ts；只是提示，不等它）
    if (ev.type === "tool_started" || ev.type === "tool_finished") noteModelMomentOf(runId, ev.type, ev.data);
    if (ev.type === "reasoning_finished") {
      const rec = runOf(runId);
      if (rec) rec.reasoningMs = (rec.reasoningMs ?? 0) + (Number(ev.data.ms) || 0);
    }
    if (ev.type === "tool_finished") {
      // 任务的 startedAt / endedAt（pi 1.1.0 任务记录）：运行详情与卡住的任务排查用；查不到就不带
      const key = `${sessionId}\0${String(ev.data.callId ?? "")}`;
      const taskId = toolTasks.get(key);
      toolTasks.delete(key);
      const task = taskId ? await host?.get(sessionId)?.harness.getTask(taskId, cc).catch(() => undefined) : undefined;
      if (task?.startedAt !== undefined) ev.data.startedAt = task.startedAt;
      if (task?.endedAt !== undefined) ev.data.endedAt = task.endedAt;
      // 运行追踪：工具调用的 span（起止取任务记录，执行耗时取工具结果的 durationMs；收尾批 E2）
      void toolSpan({ workspaceId, runId }, ev.data, sessionId, taskLookup).catch((e) => warn("记工具调用失败", e));
    }
    if (ev.type === "context_compacted") void compactionSpan(sessionId, taskLookup).catch((e) => warn("记压缩失败", e));
    // 首张卡片 / 首段文字的时刻（运行速度 span）；快速通道的卡片显示出来时发 fast_answer
    noteRunOutput(workspaceId, runId, ev as never);
    noteTodayOutput(workspaceId, runId, ev as never);
    if (ev.type === "queue_updated") {
      lastInbox.set(runId, (ev.data.items as { entryId: string; kind: string; text: string }[]) ?? []);
      emitQueue(workspaceId, runId);
      continue;
    }
    emit(ctx, runId, ev.type, ev.data);
    // 子运行（call_agent）：工具开始 / 结束转发到顶层运行（前端只跟随那一条流），名字前缀子 Agent 名
    const rec = runOf(runId);
    if (rec?.parentRunId && (ev.type === "tool_started" || ev.type === "tool_finished"))
      emit(ctx, rootRunOf(runId), ev.type, { ...ev.data, name: `${rec.agent.name} · ${String(ev.data.name ?? "")}` });
  }
}

let host: DurableHost | undefined;

/** 任务记录（startedAt / endedAt、结果）：运行追踪按它写压缩的起止 */
const taskLookup: TaskLookup = async (sessionId, taskId) => (await host?.get(sessionId)?.harness.getTask(taskId, cc)) as never;

export function kumiHost(): DurableHost {
  if (host) return host;
  host = new DurableHost({
    // 同时开着的会话上限 / 空闲多久关掉（释放所有权租约，别的实例可以接手）
    maxOpen: Math.max(1, Number(process.env.SESSION_MAX_OPEN) || 200),
    idleMs: Math.max(60_000, Number(process.env.SESSION_IDLE_MS) || 10 * 60_000),
    setup: async (addr) => {
      workspaceOf.set(addr.sessionId, addr.workspaceId);
      suspended.delete(addr.sessionId);
      const wm = await workspaceModels(addr.workspaceId);
      ensureDemoProvider(wm.models);
      return { models: wm.models, extensions: sessionExtensions(addr.sessionId, promptFactory(addr.sessionId)) };
    },
    onEvents: ({ sessionId, runId, events }) => deliver(sessionId, runId, events),
    // 重开后 resume 接着跑的输入：运行号取这个会话还在途的顶层运行（runs 表，B2 遗留）
    resolveRunId: async (sessionId) =>
      (await repo(Runs).findOne({ where: { sessionId, status: In(["running", "awaiting_approval"]), lane: IsNull() }, order: { createdAt: "DESC" }, select: { id: true } }))?.id,
    labelFor: (name, sessionId) => currentRun(sessionId)?.tc.labels.get(name) ?? name,
    redactFor: (addr) => workspaceRedactor(addr.workspaceId),
    onReport: (sessionId, e) => warn(`会话 ${sessionId} 扩展出错`, e),
    onClosed: (sessionId) => forgetSession(sessionId),
  });
  host.startSweeper();
  return host;
}

/** 会话被别的实例占着时，开会话的重试次数（合计约 2.5 秒） */
const OPEN_BUSY_RETRIES = 4;

/**
 * 一次顶层运行结束后：多实例部署（设了 INSTANCE_ID）下，会话空闲就立即关掉、释放所有权租约——用户的下一条消息可能被分到
 * 别的实例，租约留在这里会让那边打不开会话（要等 SESSION_IDLE_MS）。单实例保留缓存，下一轮不用重放提交日志。
 * 还有后台任务（后台子 Agent）在跑的会话不关，等空闲回收。
 */
export async function releaseAfterRun(sessionId: string): Promise<void> {
  if (!process.env.INSTANCE_ID) return;
  await host?.closeIfIdle(sessionId).catch((e) => warn("运行结束后释放会话失败", e));
}

/** 测试用：deliver（会话不在 / 没有运行号时的提前返回） */
export const _deliverForTests = (sessionId: string, runId: string, events: KumiRunEvent[]) => deliver(sessionId, runId, events);

/** 关掉这个会话的 Harness（会话删除 / 归档 / 强制收尾）；没开着时什么也不做 */
export async function closeDurableSession(sessionId: string): Promise<void> {
  await host?.close(sessionId);
}

/** 进程退出 / 测试清理 */
export async function closeKumiHost(): Promise<void> {
  const h = host;
  host = undefined;
  await h?.closeAll();
}

// ---------------------------------------------------------------- lane 外形的把手

/** wiring / commands / concurrency 用到的 AgentLane 方法子集 */
export type DurableLaneShim = {
  readonly durable: true;
  requestAbort(runId?: unknown, context?: unknown): Promise<void>;
  steer(input: string, _?: unknown, __?: unknown): Promise<{ ok: true; value: { entryId: string } } | { ok: false; error: { _tag: string } }>;
  followUp(input: string, _?: unknown, __?: unknown): Promise<{ ok: true; value: { entryId: string } } | { ok: false; error: { _tag: string } }>;
  nextRun(input: string, _?: unknown, __?: unknown): Promise<{ ok: true; value: { entryId: string } } | { ok: false; error: { _tag: string } }>;
  cancelQueued(entryId: string, _?: unknown): Promise<{ ok: true; value: { kind: "cancelled" | "already_consumed" | "not_found" } }>;
};

/**
 * mainPlaced：这次运行自己的那条消息已经进了会话（true）或这次运行在提交之前就结束了（false）。
 * 运行中插话 / 追加要等它：运行登记好（lane 可用）到这条消息真正提交之间还要算隐藏提示（参考聊天记录、本体意图等，
 * 可能要几秒），这期间到达的插话若先提交，会在空闲会话里直接开跑——插话排到了第一条消息前面、被当成孤立消息先回答，
 * 第一条反而变成排队项（会话 session_67f72e70… 的事故）。以提交顺序为准：先放这次运行的消息，再放插话。
 */
function laneShim(s: HostedSession, runId: string, workspaceId: string, by: string, extra: HostedSubmission[], mainPlaced: Promise<boolean>): DurableLaneShim {
  const queue = async (input: string, whenBusy: "steer" | "followUp") => {
    if (!(await mainPlaced)) return { ok: false as const, error: { _tag: "run_ended" } };
    try {
      const sub = await s.submit({ content: input, runId, whenBusy }, { keepSources: true });
      extra.push(sub);
      return { ok: true as const, value: { entryId: String(sub.id) } };
    } catch (e) {
      return { ok: false as const, error: { _tag: e instanceof Error ? e.message : String(e) } };
    }
  };
  return {
    durable: true,
    async requestAbort() {
      await s.abort().catch((e) => warn("中止运行失败", e));
    },
    steer: (input) => queue(input, "steer"),
    followUp: (input) => queue(input, "followUp"),
    async nextRun(input) {
      const entryId = id("q");
      const list = nextRunQueues.get(runId) ?? [];
      list.push({ entryId, text: input, by });
      nextRunQueues.set(runId, list);
      emitQueue(workspaceId, runId);
      return { ok: true, value: { entryId } };
    },
    async cancelQueued(entryId) {
      const list = nextRunQueues.get(runId);
      const i = list?.findIndex((q) => q.entryId === entryId) ?? -1;
      if (list && i >= 0) {
        list.splice(i, 1);
        emitQueue(workspaceId, runId);
        return { ok: true, value: { kind: "cancelled" } };
      }
      // 排队显示里的 entryId 是提交号的十进制字符串；pi-durable 按数字作键取提交，字符串取不到（之前一直返回 not_found）
      const n = /^\d+$/.test(entryId) ? Number(entryId) : NaN;
      if (!Number.isSafeInteger(n)) return { ok: true, value: { kind: "not_found" } };
      const sub = await s.submission(n as SubmissionId).catch(() => undefined);
      if (!sub) return { ok: true, value: { kind: "not_found" } };
      // withdraw 而不是 abort：已经进入运行的不能因为点了「取消排队」就停掉整个运行
      const r = await sub.withdraw().catch(() => "settled" as const);
      return { ok: true, value: { kind: r === "aborted" ? "cancelled" : "already_consumed" } };
    },
  };
}

/** 测试用：这次运行的消息提交之前停一下（模拟隐藏提示算得慢），用来复现「插话先于第一条消息到达」 */
let beforeMainSubmit: ((runId: string) => Promise<void>) | undefined;
export function _setBeforeMainSubmitForTests(fn: ((runId: string) => Promise<void>) | undefined): void {
  beforeMainSubmit = fn;
}

/** 运行收尾：取出并清掉排着的 nextRun（wiring 接力） */
export function drainDurableNextRun(runId: string): { text: string; by: string }[] {
  const list = nextRunQueues.get(runId) ?? [];
  nextRunQueues.delete(runId);
  lastInbox.delete(runId);
  answerOf.delete(runId);
  cardResendOf.delete(runId);
  titledRuns.delete(runId);
  // 排这条的人：命令路径（steerKumiRun → applyRunCommand）把他登记在 nextRunQueuers
  return list.map((q) => {
    const by = nextRunQueuers.get(q.entryId) ?? q.by;
    nextRunQueuers.delete(q.entryId);
    return { text: q.text, by };
  });
}

// ---------------------------------------------------------------- 一次运行

export type DurableRunInput = {
  ctx: Context;
  runId: string;
  sessionId: string;
  agent: Resource<AgentConfig>;
  tc: ToolContext;
  /** 本 Agent 自己的工具（不含子 Agent 工具集），决定首轮可用的工具 */
  tools: { name: string }[];
  /** 装进 kumi-tools 的全部工具（含子 Agent 工具集） */
  allTools: Parameters<typeof kumiToolsExtension>[0];
  /** 发给模型的这条消息（附件 / 引用块已拼好） */
  content: string | ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  reasoningLevel: string;
  /** Kumi 思考等级「自动」（WP21）：提交前按决策服务的 route 结论决定这次升不升档（run-config.ts autoEffortLevel） */
  reasoningAuto?: boolean;
  compaction: { enabled: boolean; reserveTokens: number; keepRecentTokens: number };
  meter?: RunMeter;
  mention?: RunRecord["mention"];
  locale?: RunRecord["locale"];
  timeZone?: string;
  noWrapUp?: boolean;
  requestId?: string;
  /** call_agent 的子运行：父运行号（运行保护的提示、审批卡、工具事件转发到顶层运行） */
  parentRunId?: string;
  /**
   * 收尾批 E1（编辑重发 / 重新生成）：提交之前先从主分支的这个条目 fork 出新分支并切过去，这次的消息提交到新分支上；
   * null = 新建一条空分支（改的是第一条消息）。在会话锁之内、预检都过了之后才 fork：预检失败时分支不变。
   */
  forkAt?: string | null;
  /**
   * 恢复批 V1：不提交新消息，接着跑这次运行上次没跑完的部分（重启 / 接管失联实例）。会话先以 resume: false 打开（所有权已拿到），
   * 登记好运行（钩子要用）后再 resume；按 requestId（缺省 run:<runId>）找到这次运行的那条提交，等它落定。content 不用。
   */
  resume?: boolean;
  /** 登记 lane 外形的把手（harnessRunLanes / cascadeLanes / 命令轮询） */
  onLane: (lane: DurableLaneShim) => void;
};

export type DurableRunResult = {
  /** suspended：会话在运行中途被关闭以便之后接着跑（停机交接、所有权被别的实例接管）——运行没有结束，wiring 不收尾 */
  status: "completed" | "failed" | "aborted" | "suspended";
  error: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
  /** 最后一条助手回答的文字（call_agent 交回给父 Agent） */
  answer?: string;
  /** 收尾时调用（wiring 读完运行登记之后）：注销运行登记、当前运行、生成参数 */
  cleanup: () => void;
  /** 本运行在途的计量写完（provider 层异步记 usage_events、累计积分）：wiring 读 rec.credits 之前等它，否则最后一次响应的积分可能没算进 runs.credits */
  meterSettled?: () => Promise<void>;
};

type UsageSum = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
/**
 * 一个 conversation 的累计用量（pi.usage 的 models 桶）。顶层运行只算根 conversation：子 Agent 的子 conversation 用量记在
 * 子运行自己的 runs 行，父运行不再上卷（恢复批 V3：各自计量，父运行详情另给子 Agent 用量汇总）。
 */
export async function usageOf(s: HostedSession, conversationId: unknown = s.root.id): Promise<UsageSum> {
  const u = (await s.harness.snapshot(UsageDoc, conversationId as never, cc)) as UsageState | undefined;
  const sum: UsageSum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  for (const b of Object.values(u?.models ?? {})) {
    const x = b as { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
    sum.input += x.input || 0;
    sum.output += x.output || 0;
    sum.cacheRead += x.cacheRead || 0;
    sum.cacheWrite += x.cacheWrite || 0;
    sum.cost += x.cost?.total || 0;
  }
  return sum;
}

export type UsageBaseline = UsageSum & { credits: number; costMicros: number };
/**
 * 续跑（resume）的运行被打断前已经记下的用量（计费审查 M-4）：取 runs 行已有的值与按 runId 汇总的 usage_events（模型行）
 * 两者的较大值——运行行通常还没落过（崩溃 / 交接时不落库），usage_events 是被打断前 provider 层逐次记下的。
 * 续跑的运行把它当基线，再加上恢复后的部分（pi.usage 前后对比、provider 层累计的积分）。被打断前已记、恢复后又真实重发的
 * 那次请求：积分靠幂等键只扣一次；tokens 按两次上游请求都算（上游确实收了两次）。
 */
export async function resumeUsageBaseline(runId: string): Promise<UsageBaseline> {
  const run = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, cost: true, credits: true } });
  const rows = await repo(UsageEvents).find({ where: { runId, kind: "model" }, select: { id: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, costMicros: true, credits: true } });
  const sum = (k: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "costMicros" | "credits") => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const costMicros = Math.max(Math.round((Number(run?.cost) || 0) * 1_000_000), sum("costMicros"));
  return {
    input: Math.max(Number(run?.inputTokens) || 0, sum("inputTokens")),
    output: Math.max(Number(run?.outputTokens) || 0, sum("outputTokens")),
    cacheRead: Math.max(Number(run?.cacheReadTokens) || 0, sum("cacheReadTokens")),
    cacheWrite: Math.max(Number(run?.cacheWriteTokens) || 0, sum("cacheWriteTokens")),
    cost: costMicros / 1_000_000,
    costMicros,
    credits: Math.max(Number(run?.credits) || 0, sum("credits")),
  };
}

/** 旧 before_run 钩子（同一份实现）→ 一次性隐藏提示的文字 */
function hint(handler: (event: never, context: never) => unknown, runId: string): (text: string) => Promise<string | undefined> {
  return async (text) => {
    const r = (await handler({ type: "before_run", runId, prompt: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }] } as never, cc as never)) as { messages?: { content?: unknown }[] } | undefined;
    const c = r?.messages?.[0]?.content;
    return typeof c === "string" ? c : undefined;
  };
}

type KumiTool = DurableRunInput["allTools"][number];

/** 工具的 replay 登记：本运行的 tc 加上预编译的子 Agent 工具集（子 Agent 独有的工具按它自己的登记），同名以父为准 */
function toolMarks(tc: ToolContext): ReplayMarks {
  const idempotent = new Map<string, boolean>();
  const readOnly = new Map<string, "local" | "remote">();
  for (const sub of tc.subToolsets?.values() ?? []) {
    for (const [k, v] of sub.tc.idempotent ?? []) idempotent.set(k, v);
    for (const [k, v] of sub.tc.readOnly ?? []) readOnly.set(k, v);
  }
  for (const [k, v] of tc.idempotent ?? []) idempotent.set(k, v);
  for (const [k, v] of tc.readOnly ?? []) readOnly.set(k, v);
  return { idempotent, readOnly };
}

/** 会话里装着的 Kumi 工具（kumi-tools 的来源）：运行中补装（addTools）在它上面追加 */
const sessionTools = new Map<string, { tools: KumiTool[]; tc: ToolContext }>();

/**
 * 装 kumi-tools（同名替换）：工具按调用所在的 conversation 取工具上下文——根 conversation 是本运行的 tc，子 Agent 的子
 * conversation 是子运行的 tc（恢复批 V3，子运行可能要等 call_agent 重跑补登记）；取不到时用编译时的 tc。
 */
export function installKumiTools(s: HostedSession, tools: KumiTool[], tc: ToolContext): Extension {
  sessionTools.set(s.sessionId, { tools: [...tools], tc });
  // 后台子 Agent（恢复批 V3）钉住的工具：父运行换了工具也留着，后台的子 conversation 还要用（同名以这次运行的为准）
  const all = [...tools];
  for (const extra of pinned.get(s.sessionId)?.values() ?? []) for (const t of extra) if (!all.some((x) => x.name === t.name)) all.push(t);
  tools = all;
  const ext = kumiToolsExtension(tools, tc, {
    marks: toolMarks(tc),
    contextFor: async (conversationId, context) => (await awaitRun(s.sessionId, conversationId, { signal: signalOf(context) }))?.tc,
  });
  s.registry.install(ext);
  return ext;
}

/** 后台子 Agent 钉住的工具：sessionId → 子运行号 → 工具 */
const pinned = new Map<string, Map<string, KumiTool[]>>();

/** 钉住一批工具（后台子 Agent 的工具集），直到返回的函数被调用；钉上时立即装进 kumi-tools */
export function pinSessionTools(s: HostedSession, key: string, tools: KumiTool[], tc: ToolContext): () => void {
  const m = pinned.get(s.sessionId) ?? new Map<string, KumiTool[]>();
  m.set(key, tools);
  pinned.set(s.sessionId, m);
  const cur = sessionTools.get(s.sessionId);
  installKumiTools(s, cur?.tools ?? [], cur?.tc ?? tc);
  return () => {
    const mm = pinned.get(s.sessionId);
    mm?.delete(key);
    if (mm && !mm.size) pinned.delete(s.sessionId);
  };
}

/** 运行中补装并激活工具（本体动作「打开后马上能用」）：没装过的追加进 kumi-tools，再加进这个 conversation 当前的工具集 */
export async function addRunTools(s: HostedSession, tc: ToolContext, tools: KumiTool[], conversation: Conversation): Promise<void> {
  const cur = sessionTools.get(s.sessionId) ?? { tools: [], tc };
  const fresh = tools.filter((t) => !cur.tools.some((x) => x.name === t.name));
  if (fresh.length) installKumiTools(s, [...cur.tools, ...fresh], cur.tc);
  // 激活：在当前工具集后面追加（下一次请求生效；运行结束复位时撤掉）
  const ext = s.registry.snapshot().extension(KUMI_TOOLS);
  const want = new Set(tools.map((t) => t.name));
  const add = (ext?.tools ?? []).filter((t) => want.has(t.name));
  const agentNow = await conversation.agent(cc);
  const have = new Set(agentNow.tools.map((t) => t.name));
  const missing = add.filter((t) => !have.has(t.name));
  if (missing.length) await conversation.configure({ tools: [...agentNow.tools, ...missing] }, cc);
}

/**
 * 搭建模式切换（server/engine/build-modes.ts）：重编译出的工具同名替换进 kumi-tools（没装过的追加），再改这个 conversation 当前的
 * 工具集——撤掉 remove、加上 add，其余（含已经按需加载的）原样保留。下一次请求生效；运行结束照旧复位到首轮工具集
 * （下一次运行按会话的搭建标记重新编译）。
 */
export async function swapRunTools(s: HostedSession, tc: ToolContext, tools: KumiTool[], diff: { add: string[]; remove: string[] }, conversation: Conversation): Promise<void> {
  const cur = sessionTools.get(s.sessionId) ?? { tools: [], tc };
  const by = new Map(tools.map((t) => [t.name, t] as const));
  const merged = [...cur.tools.map((t) => by.get(t.name) ?? t), ...tools.filter((t) => !cur.tools.some((x) => x.name === t.name))];
  installKumiTools(s, merged, cur.tc);
  const installed = new Map((s.registry.snapshot().extension(KUMI_TOOLS)?.tools ?? []).map((t) => [t.name, t] as const));
  const agentNow = await conversation.agent(cc);
  const remove = new Set(diff.remove);
  const keep = agentNow.tools.filter((t) => !remove.has(t.name)).map((t) => installed.get(t.name) ?? t);
  const have = new Set(keep.map((t) => t.name));
  const add = diff.add.filter((n) => !have.has(n)).map((n) => installed.get(n)).filter((t): t is ToolRegistration => !!t);
  await conversation.configure({ tools: [...keep, ...add] }, cc);
}

/**
 * 运行之间留着的按需加载工具（host.ts resetTools）：这次运行编译出的、属于按需加载分组的工具（发起人这次可用的）；
 * 留下后还要给任何一组按需加载留出位置——合计不超过 TOOL_HARD_LIMIT 减最大一组的工具数，否则这次运行加载不进新的一组。
 */
export function keepLoadedTools(toolsExt: Extension, tc: Pick<ToolContext, "deferred">): KeepLoadedTools | undefined {
  const deferred = deferredToolNames(tc);
  if (!deferred.size) return undefined;
  const largest = Math.max(0, ...(tc.deferred ?? []).map((g) => g.tools.length));
  const tools = new Map((toolsExt.tools ?? []).filter((t) => deferred.has(t.name)).map((t) => [t.name, t as ToolRegistration] as const));
  return { tools, limit: TOOL_HARD_LIMIT - largest };
}

/** R5：生成参数与计量登记在 provider sessionId 上（provider 层并参数、Kumi 模型过积分闸、每次尝试计一次）；子 Agent 的子 conversation 各有自己的 */
export function setRunParams(params: GenerationParamsRegistry, providerSid: string, rec: RunRecord, meter: RunMeter | undefined, locale: RunRecord["locale"] | undefined): void {
  const cfg = rec.agent.data;
  params.set(providerSid, {
    temperature: cfg.temperature,
    maxTokens: cfg.maxTokens,
    maxTurns: cfg.maxTurns,
    ...(locale ? { locale } : {}),
    // Anthropic：历史里有工具块、本轮没有工具时补占位工具（旧 before_payload 的 withToolHistoryGuard）；回复语言提醒挪出工具结果、
    // 单独成块放到请求末尾，缓存断点留在它前面（language-reminder.ts moveReminderToTail）
    onPayload: (payload, m) =>
      (m as { api?: string })?.api === "anthropic-messages" && payload && typeof payload === "object" ? moveReminderToTail(withToolHistoryGuard(payload as Record<string, unknown>)) : payload,
    ...(meter
      ? {
          meter: {
            workspaceId: meter.workspaceId,
            userId: meter.userId,
            source: meter.source,
            sourceRef: meter.sourceRef,
            runId: rec.runId,
            agentId: meter.agentId,
            onOut: () => void (rec.creditsOut = true),
            onMetered: (r) => {
              rec.credits = (rec.credits ?? 0) + r.credits;
              if (r.costMicros) rec.meterCostMicros = (rec.meterCostMicros ?? 0) + r.costMicros;
            },
          },
        }
      : {}),
  });
}

/** 运行要用的模型：连接按发起人权限读（工作空间 Models 是系统身份注册的，B3 遗留）；演示模型由宿主自己注册 */
export async function runModelFor(ctx: Context, cfg: AgentConfig): Promise<{ provider: Resource | null; wm: Awaited<ReturnType<typeof workspaceModels>>; model: { provider: string; modelId: string } }> {
  const provider = cfg.providerId === "demo" ? null : await resource(ctx, cfg.providerId, "provider");
  const wm = await workspaceModels(ctx.workspaceId);
  ensureDemoProvider(wm.models);
  const model = provider ? ensureAgentModel(wm.models, provider, cfg) : { provider: DEMO_PROVIDER_ID, modelId: DEMO_PROVIDER_ID };
  return { provider, wm, model };
}

/** 演示模式的回复：按 Agent 绑定的第一个技能与指标工具（与旧 harness 的 skills[0] 同口径），文字按发送人的界面语言；返回清理函数 */
export async function setDemoStream(ctx: Context, cfg: AgentConfig, tc: ToolContext, providerSid: string, locale?: RunRecord["locale"]): Promise<() => void> {
  // Kumi 落到演示模型 = 工作空间还没有可用的模型（乔布斯评审 P0-2）：不演示技能与示例工具，只回一句人话和一个下一步（server/demo.ts NO_MODEL）。
  // 显式选了演示模型的自建 Agent 照旧走演示流程
  if (cfg.system === "kumi") {
    demoConfigs.set(providerSid, demoStream(undefined, undefined, { noModel: true, locale }) as unknown as ProviderStreams["stream"]);
    return () => void demoConfigs.delete(providerSid);
  }
  let metricsTool: string | undefined;
  for (const tid of cfg.toolIds ?? []) {
    const r = await resource(ctx, tid, "tool").catch(() => null);
    if (r?.data.builtin === "metrics_demo") metricsTool = "tool_" + tid.slice(-12);
  }
  const firstSkill = tc.skills.find((x) => (cfg.skillIds ?? [])[0] === x.id)?.name;
  demoConfigs.set(providerSid, demoStream(firstSkill, metricsTool, { locale }) as unknown as ProviderStreams["stream"]);
  return () => void demoConfigs.delete(providerSid);
}

const THINKING: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export async function driveDurableRun(o: DurableRunInput): Promise<DurableRunResult> {
  const { ctx, sessionId } = o;
  const cfg = o.agent.data;
  // 选模型按发起人权限（与旧路径同一个 ctx 读连接；工作空间 Models 是系统身份注册的，B3 遗留）
  const provider = cfg.providerId === "demo" ? null : await startupStep("provider", () => resource(ctx, cfg.providerId, "provider"));
  let use: SessionUse;
  // 别的实例刚跑完这个会话、正在交出所有权（多实例下运行结束就释放，见 releaseAfterRun）：短暂重试，不直接失败
  for (let attempt = 0; ; attempt++) {
    try {
      // 持有到运行结束：期间空闲回收 / 驱逐 / closeIfIdle 不会把它关掉（host.ts 使用计数）
      use = await startupStep("sessionOpen", () => kumiHost().use({ workspaceId: ctx.workspaceId, sessionId }, o.resume ? { resume: false } : {}));
      break;
    } catch (e) {
      if (!(e instanceof SessionBusyError)) throw e;
      if (attempt >= OPEN_BUSY_RETRIES) throw new Error("这个会话正由另一个服务实例处理，请稍后重试");
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  try {
    return await driveOnSession(o, use.session, provider);
  } finally {
    use.release();
  }
}

/**
 * 自动升档（WP21）：等 route 的结论（decideAtSubmit 按 500ms 预算收尾），deep 就把会话的推理深度改成 AUTO_DEEP_LEVEL。
 * 记一个 span kumi.run.effort（route、结论、升到的档位、等了多久）与计数 auto_effort_total{level}；从不抛错（出错按原档）。
 * 下一次运行开始时按那次的设置重新写（driveOnSession 的 configureModel 只在变了时写），不会把这次的升档带过去。
 */
async function applyAutoEffort(o: DurableRunInput, s: HostedSession, model: { provider: string; modelId: string }, c: typeof cc): Promise<void> {
  const t0 = Date.now();
  try {
    const d = await o.tc.decisions!.get("route");
    const { autoEffortLevel } = await import("../run-config.ts");
    const level = autoEffortLevel(d);
    if (level) await s.root.configure({ model: model as never, thinkingLevel: level as ModelThinkingLevel }, c);
    const [{ inc }, { recordSpan, rootSpanId }] = await Promise.all([import("../../metrics.ts"), import("../telemetry.ts")]);
    inc("auto_effort_total", { level: level ?? "off", route: d.status === "decided" ? String(d.value) : d.status });
    recordSpan(
      { workspaceId: o.ctx.workspaceId, runId: o.runId },
      { parentId: rootSpanId(o.runId), name: "kumi.run.effort", attributes: { route: d.status === "decided" ? String(d.value) : d.status, mode: d.mode, p: d.p ?? 0, level: level ?? "off", waitMs: Date.now() - t0 }, startedAt: t0, endedAt: Date.now() },
    );
  } catch (e) {
    warn("自动升档没生效，按原档", e);
  }
}

async function driveOnSession(o: DurableRunInput, s: HostedSession, provider: Resource | null): Promise<DurableRunResult> {
  const { ctx, runId, sessionId, agent, tc } = o;
  const cfg = agent.data;
  const wm = await startupStep("workspaceModels", () => workspaceModels(ctx.workspaceId));
  ensureDemoProvider(wm.models);
  const model = provider ? ensureAgentModel(wm.models, provider, cfg) : { provider: DEMO_PROVIDER_ID, modelId: DEMO_PROVIDER_ID };

  // 收尾批 E1：编辑重发 / 重新生成——先 fork 出新分支当主分支，下面的模型配置、出处、提交都落在它上面
  if (o.forkAt !== undefined && !o.resume) await s.forkMain(o.forkAt === null ? null : (Number(o.forkAt) as unknown as EntryId));

  // R1：这次编译出的工具整体替换 kumi-tools；R7：首轮可用的工具（按需加载的不在内），运行结束复位到它
  const toolsExt = installKumiTools(s, o.allTools, tc);
  const want = new Set(initialActiveTools(o.tools, tc));
  const initial: ToolRegistration[] = initialToolSelection(toolsExt, tc).filter((t) => want.has(t.name));
  s.setInitialTools(initial, keepLoadedTools(toolsExt, tc));

  // Agent：模型、推理深度（只在变了时写）
  const level = (THINKING.includes(o.reasoningLevel) ? o.reasoningLevel : "off") as ModelThinkingLevel;
  const cur = await s.root.agent(cc);
  // 恢复时沿用上次运行写下的模型与推理深度（这条消息当时指定的深度只有记录里有）
  if (!o.resume && (cur.model?.provider !== model.provider || cur.model?.modelId !== model.modelId || cur.thinkingLevel !== level))
    await startupStep("configureModel", () => s.root.configure({ model, thinkingLevel: level }, cc));

  // R8：压缩按这次运行的 Agent（getter 现读），后台压缩打开；请求选项 / 重试跟连接走
  const stream = runStreamConfig(provider, cfg);
  s.settings.set({
    compaction: { ...o.compaction, backgroundTokens: Math.max(1024, Math.round(o.compaction.keepRecentTokens / 2)) },
    retry: stream.retry,
    stream: stream.streamOptions as never,
  });

  // R5：生成参数与计量登记在 provider sessionId 上（provider 层并参数、Kumi 模型过积分闸、每次尝试计一次）
  const providerSid = await startupStep("providerSid", () => s.root.commit(async (tx) => (await tx.doc(ProviderDoc, s.root.id)).sessionId, cc));
  // 演示流按 Agent 绑定的第一个技能（与旧 harness 的 skills[0] 同口径：只看 cfg.skillIds，不含内置 / 临时技能）
  if (!provider) await setDemoStream(ctx, cfg, tc, providerSid, o.locale);
  const rec: RunRecord = {
    runId,
    ctx,
    agent,
    tc,
    sessionId,
    turns: 0,
    ...(o.meter ? { meter: o.meter } : {}),
    ...(o.mention ? { mention: o.mention } : {}),
    ...(o.locale ? { locale: o.locale } : {}),
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
    ...(o.noWrapUp ? { noWrapUp: true } : {}),
    ...(o.parentRunId ? { parentRunId: o.parentRunId } : {}),
    durable: {
      providerSid,
      params: wm.params,
      noteSources: (refs: SourceRef[]) =>
        void s.root.commit((tx) => noteSourcesTx(tx, s.root.id, refs), cc).catch((e) => warn("记出处失败", e)),
      turnResults: [],
      addTools: (tools) => addRunTools(s, tc, tools as KumiTool[], s.root),
      swapTools: (tools, diff) => swapRunTools(s, tc, tools as KumiTool[], diff, s.root),
    },
  };
  // 续跑：积分 / 成本 / tokens 以被打断前已记的为基线（计费审查 M-4）
  const base = o.resume ? await resumeUsageBaseline(runId).catch((e) => (warn("读续跑基线失败", e), undefined)) : undefined;
  if (base?.credits) rec.credits = base.credits;
  if (base?.costMicros) rec.meterCostMicros = base.costMicros;
  setRunParams(wm.params, providerSid, rec, o.meter, o.locale);
  const unregister = registerRun(rec);
  const unsetActive = setActiveRun(sessionId, runId);
  // 主分支是 fork 出来的 conversation（不是根）时，钩子 / section / 工具按 api.conversationId 取运行登记，也要登记在它上面
  const unsetMain = isRootConversation(s.root.id) ? () => {} : setConversationRun(sessionId, s.root.id, runId);
  const extra: HostedSubmission[] = [];
  let markPlaced!: (placed: boolean) => void;
  const mainPlaced = new Promise<boolean>((r) => (markPlaced = r));
  o.onLane(laneShim(s, runId, ctx.workspaceId, ctx.userId, extra, mainPlaced));
  const cleanup = () => {
    unregister();
    unsetActive();
    unsetMain();
    wm.params.delete(providerSid);
    demoConfigs.delete(providerSid);
  };

  const before = await startupStep("usageBefore", () => usageOf(s)).catch(() => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }));
  const result = (status: DurableRunResult["status"], error: string, after: UsageSum): DurableRunResult => ({
    status,
    error,
    // 只算根 conversation（usageOf）：子 Agent 的用量各记在子运行行，不上卷（恢复批 V3）；续跑的加上被打断前的基线
    inputTokens: (base?.input ?? 0) + Math.max(0, after.input - before.input),
    outputTokens: (base?.output ?? 0) + Math.max(0, after.output - before.output),
    cacheReadTokens: (base?.cacheRead ?? 0) + Math.max(0, after.cacheRead - before.cacheRead),
    cacheWriteTokens: (base?.cacheWrite ?? 0) + Math.max(0, after.cacheWrite - before.cacheWrite),
    // 连接没填单价（pi.usage 成本 0）时给 0：wiring 改用计量的参考成本 meterCostMicros（已含基线）
    cost: after.cost - before.cost > 0 ? (base?.cost ?? 0) + (after.cost - before.cost) : 0,
    cleanup,
    meterSettled: () => wm.params.settled(providerSid),
  });
  // 停止 / 超时发生在提交之前：不提交（与旧路径「拿到 lane 之前就有取消原因」一致）
  if (harnessCancelReasons.has(runId)) {
    markPlaced(false);
    return result("aborted", "", before);
  }

  // 一次性隐藏提示（第一类，进记录、前端不显示）：资产提示 → 参考聊天记录 → 本体意图 → 出处 → 界面状态
  const prelude: TurnPrelude = {
    assetHints: hint(createAssetHintsBeforeRun() as never, runId),
    chatHistory: hint(createChatHistoryBeforeRun() as never, runId),
    // 本体意图 + 先问（场景 / 口径）+ 搭建意图（server/engine/intent-hints.ts，发布门槛 A / D / J 类）
    ontologyHint: kumiTurnHint(runId),
    sources: async (text) => turnSources(rec, text),
    uiContext: hint(createUiContextBeforeRun() as never, runId),
    // 隐藏提示记在发起人名下：会话分享给别人编辑后，别人的运行里不带（安全复审 F，hidden-owner.ts）
    owner: rec.ctx.userId,
  };
  let status: DurableRunResult["status"] = "failed";
  let error = "";
  // 这次运行的提交用 requestId 标记（缺省 run:<runId>）：重启 / 接管后按它找回同一条提交接着等（恢复批 V1）
  const requestId = o.requestId ?? runRequestId(runId);
  try {
    let rec2: SettledSubmissionRecord;
    if (o.resume) {
      const found = await s.storage.submissionByRequest(s.root.id, requestId, cc);
      if (!found) {
        // 运行行建好了、消息还没提交进会话就退出了：没有可接着跑的，如实告诉用户
        s.resume();
        markPlaced(false);
        return result("failed", "服务在这条消息开始处理之前退出，消息没有发出，请重新发送。", before);
      }
      // 执行中被打断、不能重跑的工具调用：resume 后模型会拿到 interrupted 结果。先记下（审批记录改「结果未知」、中断记录给重试守卫）
      await noteInterruptedCalls(s, rec).catch((e) => warn("记录被打断的工具调用失败", e));
      // 运行中排着的插话（steer / followUp）各自是一次提交，与这次运行一起等它们落定
      const live = (await s.harness.inspect(cc)).submissions.filter((x) => x.type === "input" && x.conversationId === s.root.id && x.id !== found.id);
      s.resume();
      markPlaced(true);
      for (const x of live) {
        const h = await s.submission(x.id, runId).catch(() => undefined);
        if (h) extra.push(h);
      }
      if (found.status === "done" || found.status === "unanswered") rec2 = found as SettledSubmissionRecord;
      else {
        const h = await s.submission(found.id, runId);
        if (!h) throw new Error("找不到这次运行的提交");
        rec2 = await h.wait();
      }
    } else {
      await beforeMainSubmit?.(runId);
      // 多个场景本体时的意图判断（server/ontology/ontology-pick.ts）：目录算出来时就发起了，这里才等结果、按它改相关场景
      // （快速通道与隐藏提示都读改过的；没发起过时立即返回，最多等到 600ms 预算用完）
      if (rec.tc.ontologyCatalog?.pick) await startupStep("ontologyPick", async () => (await import("../../ontology/ontology-pick.ts")).settleOntologyPick(rec.tc));
      // 首页「今天」（server/engine/today-answer.ts）：问今天要注意什么、从首页「看看 / 准备暂停」点进来——头一两轮系统代答（today_brief → 卡片 / 批量暂停）
      const { planTodayAnswer, todayPrefill } = await import("../today-answer.ts");
      const today = await startupStep("todayAnswer", () => planTodayAnswer(rec, o.content, new Set(initial.map((t) => t.name))));
      // 先接后答（server/engine/connect-first.ts）：问到的数要的平台在空间里没有可用的集成，按确定规则直接发起接入，不交给模型决定要不要反问。
      // 先于快速通道判断（r13：本体里有花费指标、但集成已经不可用时，快速通道代算只会失败、再交给模型）
      const { planConnectFirst, connectPrefill } = await import("../connect-first.ts");
      const connect = today ? null : await startupStep("connectFirst", () => planConnectFirst(rec, o.content, new Set(initial.map((t) => t.name))));
      // 对话式上手里点了「好，每天早上 9:00」（server/onboarding/run-plan.ts）：直接调 create_rule 出确认卡，确认后固定一句收尾
      const { planOnboardingRun, onboardingPrefill } = await import("../../onboarding/run-plan.ts");
      const onboard = today || connect ? null : await startupStep("onboarding", () => planOnboardingRun(rec, o.content, new Set(initial.map((t) => t.name))));
      // 单指标问数的快速通道（server/engine/fast-answer.ts）：认出来就让 provider 层代答头两轮（compute_metric → show_card），之后照常交给模型
      const fast = today || connect || onboard ? null : await startupStep("fastAnswer", () => planFastAnswer(rec, o.content, new Set(initial.map((t) => t.name))));
      if (today) wm.params.patch(providerSid, { prefill: todayPrefill(today) });
      else if (connect) wm.params.patch(providerSid, { prefill: connectPrefill(connect) });
      else if (onboard) wm.params.patch(providerSid, { prefill: onboardingPrefill(onboard) });
      else if (fast) wm.params.patch(providerSid, { prefill: fastPrefill(fast) });
      // 边想边取（server/engine/prefetch.ts）：上面都没代答时，模型第一轮还在想，按这句话推测要取的数先在后台取起来（只读；不等它）
      else void import("../prefetch.ts").then((m) => m.startSpeculation(rec, o.content, new Set(initial.map((t) => t.name)))).catch((e) => warn("推测取数没发起", e));
      // 自动升档（WP21）：思考等级「自动」、没有系统代答（快速通道 / 今天 / 先接后答都不等）时，等 route 的结论（从发起算最多 500ms，
      // 和上面的 ontologyPick 同时在等，通常已经到了）；判成 deep 就把这次运行升到 AUTO_DEEP_LEVEL，其余按原档
      if (o.reasoningAuto && level === "off" && !today && !connect && !onboard && !fast && rec.tc.decisions) await startupStep("autoEffort", () => applyAutoEffort(o, s, model, cc));
      const sub = await startupStep("submit", () => s.submit({ content: o.content as never, runId, requestId }, prelude)).catch((e) => {
        markPlaced(false);
        throw e;
      });
      markPlaced(true);
      startupDone();
      rec2 = await sub.wait();
    }
    // 运行中插话（steer / followUp）各自是一次提交：等它们都落定，最后一个的结果就是这次运行的结果
    for (let i = 0; i < extra.length; i++) {
      const r = await extra[i].wait().catch(() => undefined);
      if (r && r.status === "done") rec2 = r;
      else if (r && r.reason !== "aborted") rec2 = r;
    }
    if (rec2.status === "done") status = "completed";
    else if (rec2.reason === "aborted" || harnessCancelReasons.has(runId)) status = "aborted";
    else {
      status = "failed";
      error = rec2.reason === "model_error" && typeof rec2.detail === "string" ? rec2.detail : rec2.reason === "no_model" ? msg("这个模型连接不可用，请检查配置后重试") : `运行未完成：${rec2.reason}`;
    }
  } catch (e) {
    markPlaced(false);
    status = harnessCancelReasons.has(runId) ? "aborted" : "failed";
    error = e instanceof Error ? e.message : String(e);
  }
  // 会话在运行中途被关闭以便之后接着跑（停机交接 suspendDurableHost、所有权被别的实例接管）：运行没有结束，不收尾
  if (s.closed === "lost" || (s.closed && suspended.has(sessionId))) {
    suspended.delete(sessionId);
    return result("suspended", "", before);
  }
  const after = await usageOf(s).catch(() => before);
  const out = result(status, error, after);
  try {
    const view = await s.root.context(cc);
    const last = [...view.messages].reverse().find((m) => m.role === "assistant") as { content?: unknown } | undefined;
    const blocks = Array.isArray(last?.content) ? (last!.content as { type?: string; text?: string }[]) : [];
    out.answer = blocks.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("\n").trim();
  } catch (e) {
    warn("读最后的回答失败", e);
  }
  return out;
}

export type { ChordContext };

// ---------------------------------------------------------------- 恢复（恢复批 V1）

/** 这次运行那条提交的 requestId：重启后按它找回同一条提交 */
export const runRequestId = (runId: string): string => `run:${runId}`;

/** 停机交接时关掉的会话：它们正在等的运行落成 suspended（不收尾），重启后接着跑 */
const suspended = new Set<string>();

/**
 * 停机交接（durable 轨道的排空第二阶段）：不中止运行，关掉进程内宿主——每个会话的 Harness 落盘、释放所有权；等审批的钩子
 * 随关闭中止（不落拒绝）。在途的运行落成 suspended（wiring 不收尾、会话锁保留），下次启动（或别的实例接管）时 resume 接着跑。
 */
export async function suspendDurableHost(): Promise<void> {
  const h = host;
  if (!h) return;
  for (const sid of h.sessionIds()) suspended.add(sid);
  await closeKumiHost();
}

/**
 * 恢复前记下会被打断的工具调用：执行到一半（任务停在 execute 阶段）、不能重跑（登记的 replay 或现在的工具不是 safe）的调用，
 * resume 后 pi-durable 直接给模型 interrupted 结果、不再执行，也不经过 afterTool。这里补上旧轨道收尾做的那几件事：
 * 审批记录改「结果未知」、非幂等调用记进中断记录（同参数重调先问人）、在这次运行上提示一次。
 */
async function noteInterruptedCalls(s: HostedSession, rec: RunRecord): Promise<void> {
  const tasks = (await s.harness.inspect(cc)).tasks.filter((t) => t.record.kind === "pi.tool" && t.record.conversationId === s.root.id);
  const pending = tasks
    .map((t) => ({ input: t.record.input as { callId?: string }, cp: (t.record.state as { checkpoint?: { phase?: string; replay?: string; arguments?: unknown } }).checkpoint }))
    .filter((t) => t.cp?.phase === "execute" && t.input.callId);
  if (!pending.length) return;
  const tools = s.registry.snapshot().extension(KUMI_TOOLS)?.tools ?? [];
  const calls = new Map<string, ToolCall>();
  for (const m of (await s.root.context(cc)).messages)
    if (m.role === "assistant") for (const b of m.content) if (b.type === "toolCall") calls.set(b.id, b);
  const interrupted = pending
    .filter((t) => !(t.cp!.replay === "safe" && tools.find((x) => x.name === calls.get(t.input.callId!)?.name)?.replay === "safe"))
    .map((t) => {
      const call = calls.get(t.input.callId!);
      const toolName = call?.name ?? "";
      return { toolName, label: rec.tc.labels.get(toolName) ?? toolName, args: t.cp!.arguments ?? call?.arguments ?? {}, toolCallId: t.input.callId! };
    })
    .filter((t) => t.toolName);
  if (!interrupted.length) return;
  const { recordResumedInterruptions } = await import("../recovery.ts");
  await recordResumedInterruptions(rec.ctx, rec.sessionId, rec.runId, interrupted, (name) => rec.tc.idempotent?.get(name) === true);
}
