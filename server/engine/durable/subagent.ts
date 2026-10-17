// call_agent 的子 Agent 在 durable 轨道下的跑法（迁移计划 §4「call_agent」、§5.3 V3；上游 example 22 / 23）。
//
// 前台（缺省）：任务拥有的子会话。call_agent 这次工具调用的任务（api.taskId）在同一个 Harness 里建一个它拥有的子
// conversation（ownership: { kind: "task", taskId }），把子任务交给它，等它答完把回答交回父 Agent。
//   - 重跑安全（durableReplay: "safe"）：崩溃 / 重启后 call_agent 重跑，按所有权索引找回同一个子 conversation，
//     子运行号存在任务 memo 里（首写者胜），提交带 requestId `subagent:<taskId>`，拿回同一次提交接着等——不会再委派一次。
//   - 取消自下而上：父运行停止时 pi-durable 先中止子 conversation 的工作，再结束 call_agent。
//   - 子 conversation 自己的 Agent：模型、推理深度、工具（子 Agent 的工具集）在建它的那次提交里 configure；系统提示词
//     section、钩子、工具上下文按 api.conversationId 取子运行的登记（run-state.ts 的 setConversationRun）。
//   - 用量各自计量：子 conversation 有自己的 provider sessionId 与计量登记（每次尝试计一次）；子运行行记子 conversation
//     的 pi.usage，父运行不再上卷（父运行详情另给子 Agent 用量汇总，session-read.ts 的 subagentUsage）。
//   - 事件：子 conversation 的事件按子运行号写 events 表，工具开始 / 结束另转发到顶层运行（kumi-run.ts 的 deliver）。
//   - 存储：子 conversation 与父会话同一个 durable Storage，删除父会话时随会话正文一起删掉。
//
// 后台（background: true）：子任务要做很久时用。子 conversation 由一个后台锚任务（Anchor）拥有，父 Agent 的停止与等待都到
// 不了它；投递任务（Reporter，也是后台任务）把子任务交给它、等它答完，再把回答写回会话（kumi.subagent_report 说明，
// requestId 保证只写一次）。call_agent 立即返回「已交给后台」。
import { humanText } from "../../../shared/human-text.ts";
import { humanRunError } from "../../../shared/run-error.ts";
import { finalAnswerText } from "../../../shared/final-answer.ts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Context as ChordContext } from "@earendil-works/chord";
import {
  configure,
  ProviderDoc,
  type Conversation,
  type ConversationId,
  type SettledSubmissionRecord,
  type EntryId,
  type TaskRuntime,
  type ToolExecutionApi,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Events, Runs } from "../../db/entities.ts";
import { emit, eventsFlushed, redactSecrets, streamOptionsFor } from "../../runtime.ts";
import { fail, id, now, resource, type Context } from "../../store.ts";
import type { AgentConfig, Resource } from "../../../shared/types.ts";
import { registerRun, runOf, type RunRecord } from "../run-context.ts";
import { cascadeLanes, cascadeParent, harnessCancelReasons, harnessRuns, MAX_CONCURRENT_RUNS, totalRunCount } from "../concurrency.ts";
import { INSTANCE_ID, RUNNING_STATUSES, noteDrivenHere } from "../instance.ts";
import { initialActiveTools } from "../deferred-tools.ts";
import { summarizeGuard } from "../loop-guard.ts";
import { runMeterFor, type RunMeter } from "../../billing/meter.ts";
import type { SubToolset, ToolContext } from "../tools.ts";
import { currentToolApi } from "./tools.ts";
import { KUMI_TOOLS, noteSourcesTx } from "./extensions.ts";
import { setConversationRun } from "./run-state.ts";
import { addRunTools, kumiHost, runModelFor, setDemoStream, setRunParams, usageOf } from "./kumi-run.ts";
import type { HostedSession } from "./host.ts";
import { conversationLane } from "./lanes.ts";
import { msg } from "../../../shared/i18n/index.ts";
import type { ReportCheckpoint, ReporterInput } from "./subagent-tasks.ts";
import { subagentSpan } from "./telemetry.ts";

const cc = BACKGROUND_CONTEXT;
const warn = (what: string, e: unknown) => console.warn(`[subagent] ${what}：` + (e instanceof Error ? e.message : String(e)));

/** 子运行号的任务 memo（首写者胜：重跑拿到同一个） */
const RUN_MEMO = "kumi:subagent-run";


export type SubagentCall = {
  toolCallId: string;
  toolContext: ToolContext;
  target: Resource<AgentConfig>;
  input: string;
  /** 后台跑（长任务）：立即返回，做完写回会话 */
  background?: boolean;
  /** 编译子 Agent 的工具集（预编译的没有时就地编译） */
  subToolset: () => Promise<SubToolset>;
  /** 子 Agent 的工具上下文（以预编译的子工具集 tc 为底，换成这次委派的运行号 / 深度 / 链） */
  childContext: (sub: SubToolset, childRunId: string) => ToolContext;
};

export type SubagentOutcome = { agent: string; output: string };

/** 子运行的推理深度：按子 Agent 自己的连接与设置（演示模型没有推理） */
export async function levelFor(ctx: Context, target: Resource<AgentConfig>): Promise<ModelThinkingLevel> {
  if (target.data.providerId === "demo") return "off";
  const p = await resource(ctx, target.data.providerId, "provider");
  return (streamOptionsFor(p, target.data).reasoning ?? "off") as ModelThinkingLevel;
}

/** 子运行行：没有就建，重跑时把被打断的放回 running（返回是不是新建的） */
export async function ensureRunRow(o: { ctx: Context; sessionId: string; childRunId: string; target: Resource<AgentConfig>; conversationId: unknown; parentRunId: string; toolCallId: string }): Promise<boolean> {
  const existing = await repo(Runs).findOne({ where: { id: o.childRunId }, select: { id: true, status: true } });
  noteDrivenHere(o.childRunId);
  if (existing) {
    if (existing.status === "interrupted" || RUNNING_STATUSES.includes(existing.status))
      await repo(Runs).update({ id: o.childRunId }, { status: "running", finishedAt: null, error: null, instanceId: INSTANCE_ID, heartbeatAt: now() });
    return false;
  }
  await repo(Runs).insert({
    id: o.childRunId,
    workspaceId: o.ctx.workspaceId,
    sessionId: o.sessionId,
    status: "running",
    mode: o.target.data.providerId === "demo" ? "demo" : "live",
    snapshot: JSON.stringify(o.target),
    inputTokens: 0,
    outputTokens: 0,
    turns: 0,
    toolCalls: 0,
    error: null,
    createdAt: now(),
    finishedAt: null,
    lane: conversationLane(o.conversationId),
    parentRunId: o.parentRunId,
    parentToolCallId: o.toolCallId,
    agentId: o.target.id,
    instanceId: INSTANCE_ID,
    heartbeatAt: now(),
  });
  return true;
}

/** 子 conversation 一开始可用的工具：子 Agent 自己的工具集去掉按需加载的（kumi-tools 里同名的那些注册） */
function initialChildTools(s: HostedSession, sub: SubToolset, childTc: ToolContext): ToolRegistration[] {
  const want = new Set(initialActiveTools(sub.tools, childTc));
  return (s.registry.snapshot().extension(KUMI_TOOLS)?.tools ?? []).filter((t) => want.has(t.name));
}

export type Attached = {
  rec: RunRecord;
  /** 注销运行登记、子 conversation 登记、生成参数、级联中止登记、事件流 */
  detach: () => Promise<void>;
};

/**
 * 把一个子运行接到它的子 conversation 上：运行登记（钩子 / section / 工具上下文按 conversation 找到它）、生成参数与计量、
 * 级联中止（父运行停止 / 运行保护叫停子运行）、事件流（按子运行号写 events 表）。前台的 call_agent 与后台的投递任务共用。
 */
export async function attachChildRun(o: {
  s: HostedSession;
  ctx: Context;
  conversationId: ConversationId;
  childRunId: string;
  parentRunId: string;
  target: Resource<AgentConfig>;
  childTc: ToolContext;
  meter?: RunMeter;
  locale?: RunRecord["locale"];
  timeZone?: string;
  noWrapUp?: boolean;
  /** 中止子 conversation 的工作 */
  abort: () => Promise<void>;
}): Promise<Attached> {
  const { s, ctx, conversationId, childRunId, target, childTc } = o;
  const { provider, wm } = await runModelFor(ctx, target.data);
  const conversation = (await s.harness.conversation(conversationId, cc)) as Conversation;
  const providerSid = await conversation.commit(async (tx) => (await tx.doc(ProviderDoc, conversationId)).sessionId, cc);
  const undemo = provider ? () => {} : await setDemoStream(ctx, target.data, childTc, providerSid, o.locale);
  const rec: RunRecord = {
    runId: childRunId,
    ctx,
    agent: target,
    tc: childTc,
    sessionId: s.sessionId,
    turns: 0,
    parentRunId: o.parentRunId,
    ...(o.meter ? { meter: o.meter } : {}),
    ...(o.locale ? { locale: o.locale } : {}),
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
    ...(o.noWrapUp ? { noWrapUp: true } : {}),
    durable: {
      providerSid,
      params: wm.params,
      noteSources: (refs) => void conversation.commit((tx) => noteSourcesTx(tx, conversationId, refs), cc).catch((e) => warn("记出处失败", e)),
      turnResults: [],
      addTools: (tools) => addRunTools(s, childTc, tools as never, conversation),
    },
  };
  setRunParams(wm.params, providerSid, rec, o.meter, o.locale);
  const unregister = registerRun(rec);
  const unsetConversation = setConversationRun(s.sessionId, conversationId, childRunId);
  cascadeParent.set(childRunId, o.parentRunId);
  const lane = { durable: true, requestAbort: () => o.abort().catch((e) => !(e instanceof Error && /abort|ended|closed/i.test(e.message)) && warn("中止子 Agent 失败", e)) };
  cascadeLanes.set(childRunId, lane as never);
  const stopEvents = await s.watchConversation(conversationId, childRunId).catch((e) => {
    warn("跟随子 Agent 事件失败", e);
    return async () => {};
  });
  return {
    rec,
    detach: async () => {
      await stopEvents();
      if (cascadeLanes.get(childRunId) === (lane as unknown)) cascadeLanes.delete(childRunId);
      cascadeParent.delete(childRunId);
      unsetConversation();
      unregister();
      wm.params.delete(providerSid);
      undemo();
    },
  };
}

export type ChildResult = { status: "completed" | "failed" | "cancelled"; error: string; answer: string };

/** 读一个 conversation 到某个条目为止的模型上下文（pi 1.1.0 的 { at } 写法） */
export type ContextAt = (conversationId: ConversationId, at: EntryId) => Promise<{ messages: readonly { role: string; content?: unknown }[] }>;

/** 一次提交落定后：状态、错误、回答（取那次回答为止的上下文，拿最后一条助手消息的文字） */
export async function settledResult(read: ContextAt, conversationId: ConversationId, settled: SettledSubmissionRecord, childRunId: string): Promise<ChildResult> {
  if (settled.status === "done" && settled.type === "input" && settled.answer !== undefined) {
    const view = await read(conversationId, settled.answer);
    return { status: "completed", error: "", answer: answerText(view.messages) };
  }
  const reason = (settled as { reason?: string }).reason;
  if (reason === "aborted" || harnessCancelReasons.has(childRunId)) return { status: "cancelled", error: harnessCancelReasons.get(childRunId) || "运行已停止", answer: "" };
  const detail = (settled as { detail?: unknown }).detail;
  return { status: "failed", error: reason === "model_error" && typeof detail === "string" ? detail : `运行未完成：${reason ?? settled.status}`, answer: "" };
}

/**
 * 子 Agent 这次的回答：这次输入（最后一条用户消息）之后、最后一次取数之后的文字（shared/final-answer.ts），
 * 不带工具调用之间的过程话；一个字都没有时退回最后一条助手消息的文字
 */
function answerText(messages: readonly { role: string; content?: unknown }[]): string {
  const from = messages.map((m) => m.role).lastIndexOf("user");
  // 给人看的文字（shared/human-text.ts）：去掉当文字写出的调用标记、思考过程、步骤标记（稳定性反馈 I9）
  const final = humanText(finalAnswerText(messages.slice(from + 1)));
  if (final) return final;
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  const blocks = Array.isArray(last?.content) ? (last!.content as { type?: string; text?: string }[]) : [];
  return humanText(blocks.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("\n").trim());
}

/** 子运行收尾：runs 行落终态与用量（子 conversation 的 pi.usage，各自计量、不上卷父运行），发 subagent_finished */
export async function finishChildRun(o: { s: HostedSession; ctx: Context; conversationId: ConversationId; childRunId: string; parentRunId: string; target: Resource<AgentConfig>; result: ChildResult; /** subagent_finished 事件另带的字段（临时子任务的序号、用时） */ extra?: Record<string, unknown> }): Promise<void> {
  const { childRunId } = o;
  const usage = await usageOf(o.s, o.conversationId).catch(() => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }));
  await eventsFlushed(childRunId).catch(() => undefined);
  const rec = runOf(childRunId);
  const toolCalls = await repo(Events).count({ where: { runId: childRunId, type: "tool_started" } });
  const turns = await repo(Events).count({ where: { runId: childRunId, type: "turn_started" } });
  const cost = usage.cost > 0 ? usage.cost : (rec?.meterCostMicros ?? 0) / 1_000_000;
  const done = await repo(Runs).update(
    { id: childRunId, status: In([...RUNNING_STATUSES, "interrupted"]) },
    {
      status: o.result.status,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      cost,
      toolCalls,
      turns,
      credits: rec?.credits ?? 0,
      reasoningMs: Math.round(rec?.reasoningMs ?? 0),
      guard: ((g) => (g ? JSON.stringify(g) : null))(summarizeGuard(rec)),
      error: redactSecrets(o.result.error) || null,
      finishedAt: now(),
    },
  );
  if (done.affected) emit(o.ctx, o.parentRunId, "subagent_finished", { agent: o.target.name, runId: childRunId, status: o.result.status, ...o.extra });
  // 运行追踪：子运行的根 span（挂在父运行那次 call_agent 的 span 下；收尾批 E2）
  if (done.affected) subagentSpan({ workspaceId: o.ctx.workspaceId, childRunId, parentRunId: o.parentRunId, agent: o.target, status: o.result.status, error: o.result.error });
}

// ---------------------------------------------------------------- 前台：任务拥有的子会话

/**
 * call_agent 在 durable 轨道下的执行（只能在 durable 工具调用里：要 api.taskId / api.commit / api.conversation）。
 * 前台返回子 Agent 的回答；后台立即返回「已交给后台」。
 */
export async function callSubagent(call: SubagentCall): Promise<SubagentOutcome> {
  const cur = currentToolApi();
  if (!cur) throw new Error("call_agent 只能在运行中调用");
  const { api, context } = cur;
  const tc = call.toolContext;
  const parentRunId = tc.runId;
  const s = kumiHost().get(tc.sessionId);
  if (!s) throw new Error("这个会话没有在运行");
  if (call.background) return startBackground(call, s, api, context);

  // 子运行号：首写者胜，重跑拿到同一个
  const childRunId = await api.memo<string>(RUN_MEMO, id("run"), context);
  // 父运行已被停止（委派还没开始时到达的取消）：不再开始
  if (harnessCancelReasons.has(parentRunId) || tc.abortSignal?.aborted) fail(409, "运行已终止，子 Agent 没有开始");
  // 并发上限：子运行与顶层运行共用一个上限（检查与占位同一 tick，之间没有 await）
  if (!harnessRuns.has(childRunId) && totalRunCount() >= MAX_CONCURRENT_RUNS) fail(429, "当前运行数量已达上限，请稍后重试");
  let releaseSlot: () => void = () => {};
  harnessRuns.set(childRunId, new Promise<void>((resolve) => (releaseSlot = resolve)));
  let attached: Attached | undefined;
  let conversationId: ConversationId | undefined;
  const parentRec = runOf(parentRunId);
  try {
    const sub = await call.subToolset();
    const childTc = call.childContext(sub, childRunId);
    const { model } = await runModelFor(tc.ctx, call.target.data);
    const level = await levelFor(tc.ctx, call.target);
    const initial = initialChildTools(s, sub, childTc);
    // 子 conversation：所有权索引记着它，重跑时找回同一个；新建时在同一次提交里配好子 Agent 的模型、推理深度、工具
    conversationId = await api.commit(async (tx: Tx) => {
      const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
      if (existing !== undefined) return existing.id;
      const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
      await configure(tx, created.id, { model, thinkingLevel: level, tools: initial });
      return created.id;
    }, context);
    const fresh = await ensureRunRow({ ctx: tc.ctx, sessionId: tc.sessionId, childRunId, target: call.target, conversationId, parentRunId, toolCallId: call.toolCallId });
    const meter = await runMeterFor(tc.ctx, call.target, tc.sessionId, parentRec?.meter ? { parent: parentRec.meter } : {}).catch(() => undefined);
    const handle = (await api.conversation(conversationId, context))!;
    attached = await attachChildRun({
      s,
      ctx: tc.ctx,
      conversationId,
      childRunId,
      parentRunId,
      target: call.target,
      childTc,
      ...(meter ? { meter } : {}),
      ...(parentRec?.locale ? { locale: parentRec.locale } : {}),
      ...(parentRec?.timeZone ? { timeZone: parentRec.timeZone } : {}),
      ...(parentRec?.noWrapUp ? { noWrapUp: true } : {}),
      // 调用自己的 context 可能已被中止（父运行停止时 pi-durable 先中止子 conversation），用后台 context 发中止
      abort: () => handle.abort(cc),
    });
    // 界面按调用的 details 找到子 conversation 与子运行
    await api.details({ conversationId: Number(conversationId), runId: childRunId }, context).catch(() => undefined);
    if (fresh) emit(tc.ctx, parentRunId, "subagent_started", { agent: call.target.name, runId: childRunId });
    // requestId：重跑拿回同一次提交，子 Agent 只收到一次
    const submission = await handle.submit({ type: "input", content: call.input, requestId: `subagent:${api.taskId}` }, context);
    let result: ChildResult;
    try {
      // 工具里没有 TaskRuntime：用宿主的 Conversation.context(ctx, { at })
      const read: ContextAt = async (id, at) => (await s.harness.conversation(id, cc))!.context(cc, { at });
      result = await settledResult(read, conversationId, await submission.wait(context), childRunId);
    } catch (e) {
      // 父运行停止：call_agent 的调用被中止，子 conversation 由 pi-durable 先行中止
      if ((context as { abortSignal?: AbortSignal }).abortSignal?.aborted || harnessCancelReasons.has(parentRunId) || harnessCancelReasons.has(childRunId))
        result = { status: "cancelled", error: harnessCancelReasons.get(childRunId) || harnessCancelReasons.get(parentRunId) || "运行已停止", answer: "" };
      else result = { status: "failed", error: e instanceof Error ? e.message : String(e), answer: "" };
    }
    await finishChildRun({ s, ctx: tc.ctx, conversationId, childRunId, parentRunId, target: call.target, result });
    if (result.status !== "completed") {
      // 步骤行给人看第一句（人话，shared/run-error.ts）；服务商原文跟在后面（模型据此判断、详情里能看到；稳定性反馈 I9）
      const raw = redactSecrets(result.error) || result.status;
      const human = humanRunError(raw);
      if (human !== raw) fail(409, "子 Agent「{name}」未能完成：{error}。原始信息：{raw}", { name: call.target.name, error: human, raw });
      fail(409, "子 Agent「{name}」未能完成：{error}", { name: call.target.name, error: raw });
    }
    return { agent: call.target.name, output: result.answer };
  } catch (e) {
    const changed = await repo(Runs).update({ id: childRunId, status: In(RUNNING_STATUSES) }, { status: "failed", error: redactSecrets(e instanceof Error ? e.message : String(e)), finishedAt: now() });
    if (changed.affected) emit(tc.ctx, parentRunId, "subagent_finished", { agent: call.target.name, runId: childRunId, status: "failed" });
    throw e;
  } finally {
    await attached?.detach().catch((e) => warn("子运行收尾失败", e));
    harnessRuns.delete(childRunId);
    releaseSlot();
    harnessCancelReasons.delete(childRunId);
  }
}

// ---------------------------------------------------------------- 后台：锚任务 + 投递任务（example 23）

/**
 * 后台委派（call_agent background: true）：在 call_agent 这次调用里一次提交建好锚任务、它拥有的子 conversation、投递任务，
 * 记进会话文档 kumi.subagents（按工具任务号；重跑时找回，不再建一份），建子运行行，立即返回。子 Agent 由投递任务驱动。
 */
async function startBackground(call: SubagentCall, s: HostedSession, api: ToolExecutionApi, context: ChordContext): Promise<SubagentOutcome> {
  const tc = call.toolContext;
  const parentRunId = tc.runId;
  const childRunId = await api.memo<string>(RUN_MEMO, id("run"), context);
  if (harnessCancelReasons.has(parentRunId) || tc.abortSignal?.aborted) fail(409, "运行已终止，子 Agent 没有开始");
  const sub = await call.subToolset();
  const childTc = call.childContext(sub, childRunId);
  const { model } = await runModelFor(tc.ctx, call.target.data);
  const level = await levelFor(tc.ctx, call.target);
  const initial = initialChildTools(s, sub, childTc);
  const parentRec = runOf(parentRunId);
  const { SubagentAnchor, SubagentReporter, KumiSubagentsDoc } = await import("./subagent-tasks.ts");
  const conversationId = await api.commit(async (tx: Tx) => {
    const doc = await tx.doc(KumiSubagentsDoc, api.conversationId);
    const known = doc.byTask[String(api.taskId)];
    if (known) return known.conversationId;
    // 锚任务与投递任务都是后台任务：父运行的停止、等待到不了它们
    const background = { ownership: { kind: "conversation" as const }, background: true };
    const anchor = await tx.createTask(SubagentAnchor, null, background);
    const created = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
    await configure(tx, created.id, { model, thinkingLevel: level, tools: initial });
    const reporter = await tx.createTask(
      SubagentReporter,
      {
        workspaceId: tc.ctx.workspaceId,
        userId: tc.ctx.userId,
        sessionId: tc.sessionId,
        parentRunId,
        agentId: call.target.id,
        childRunId,
        conversationId: Number(created.id),
        input: call.input,
        chain: [...tc.chain],
        depth: tc.depth,
        ...(parentRec?.locale ? { locale: parentRec.locale } : {}),
        ...(parentRec?.timeZone ? { timeZone: parentRec.timeZone } : {}),
      },
      background,
    );
    doc.byTask[String(api.taskId)] = { conversationId: Number(created.id), reporter: String(reporter), childRunId };
    return Number(created.id);
  }, context);
  const fresh = await ensureRunRow({ ctx: tc.ctx, sessionId: tc.sessionId, childRunId, target: call.target, conversationId, parentRunId, toolCallId: call.toolCallId });
  await api.details({ conversationId, runId: childRunId, background: true }, context).catch(() => undefined);
  if (fresh) emit(tc.ctx, parentRunId, "subagent_started", { agent: call.target.name, runId: childRunId, background: true });
  return {
    agent: call.target.name,
    // i18n-ignore：给模型看的工具结果
    output: `已交给子 Agent「${call.target.name}」在后台处理。它做完后，结果会作为一条消息写回这个会话；现在可以先回复用户。`,
  };
}

/** 后台子运行的 Kumi 上下文（投递任务每次进 deliver 阶段重建：重启后也一样） */
async function backgroundContext(input: ReporterInput): Promise<{ ctx: Context; target: Resource<AgentConfig>; sub: SubToolset; childTc: ToolContext } | string> {
  const { authorize } = await import("../../store.ts");
  const ctx = await authorize(input.userId, input.workspaceId).catch(() => null);
  if (!ctx) return msg("发起人已不在这个工作空间，子 Agent 没有继续");
  const target = (await resource(ctx, input.agentId, "agent").catch(() => null)) as Resource<AgentConfig> | null;
  if (!target) return msg("这个子 Agent 已不可用");
  const { compileSubToolsetFor, childToolContextFor } = await import("../tools.ts");
  // 子 Agent 自己的工具集（MCP 连接随这次后台运行开关）；父运行可能早已结束，这里按发起人的权限单独编译
  const root = { ctx, sessionId: input.sessionId, mcpConnections: [] } as unknown as ToolContext;
  const sub = await compileSubToolsetFor(root, target);
  const parent = { ...sub.tc, runId: input.parentRunId, sessionId: input.sessionId, depth: input.depth, chain: input.chain, subToolsets: undefined, env: undefined } as unknown as ToolContext;
  const childTc = childToolContextFor(parent, sub.tc, { childRunId: input.childRunId, targetId: target.id });
  return { ctx, target, sub, childTc };
}

/** 投递任务 deliver 阶段：接上子运行、把子任务交给子 conversation（requestId 防重）、等它答完、收尾子运行行 */
export async function deliverBackground(input: ReporterInput, reporterId: string, runtime: TaskRuntime<unknown, unknown, unknown, object>, context: ChordContext): Promise<Omit<ReportCheckpoint, "phase">> {
  const s = kumiHost().get(input.sessionId);
  if (!s) throw new Error("这个会话没有打开");
  const conversationId = input.conversationId as unknown as ConversationId;
  const prepared = await backgroundContext(input);
  if (typeof prepared === "string") {
    await repo(Runs).update({ id: input.childRunId, status: In([...RUNNING_STATUSES, "interrupted"]) }, { status: "failed", error: prepared, finishedAt: now() });
    return { status: "failed", agent: "", text: prepared };
  }
  const { ctx, target, sub, childTc } = prepared;
  const { pinSessionTools } = await import("./kumi-run.ts");
  const unpin = pinSessionTools(s, input.childRunId, sub.tools as never, childTc);
  let releaseSlot: () => void = () => {};
  harnessRuns.set(input.childRunId, new Promise<void>((resolve) => (releaseSlot = resolve)));
  let attached: Attached | undefined;
  try {
    await ensureRunRow({ ctx, sessionId: input.sessionId, childRunId: input.childRunId, target, conversationId, parentRunId: input.parentRunId, toolCallId: "" });
    const meter = await runMeterFor(ctx, target, input.sessionId).catch(() => undefined);
    const conversation = (await s.harness.conversation(conversationId, cc))!;
    attached = await attachChildRun({
      s,
      ctx,
      conversationId,
      childRunId: input.childRunId,
      parentRunId: input.parentRunId,
      target,
      childTc,
      ...(meter ? { meter } : {}),
      ...(input.locale ? { locale: input.locale as RunRecord["locale"] } : {}),
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      abort: () => conversation.abort(cc),
    });
    const handle = (await runtime.conversation(conversationId, context))!;
    let result: ChildResult;
    try {
      const submission = await handle.submit({ type: "input", content: input.input, requestId: `subagent:${reporterId}` }, context);
      // 自定义任务按 1.1.0 的写法读上下文：runtime.context(id, context, { at })（恢复批 V4）
      result = await settledResult((id, at) => runtime.context(id, context, { at }), conversationId, await submission.wait(context), input.childRunId);
    } catch (e) {
      // 投递任务被中止（Harness 关闭 / 会话删除）：交给 pi-durable（关闭时重启后重跑这一阶段，中止时走 abort）
      if ((context as { abortSignal?: AbortSignal }).abortSignal?.aborted) throw e;
      result = { status: "failed", error: e instanceof Error ? e.message : String(e), answer: "" };
    }
    await finishChildRun({ s, ctx, conversationId, childRunId: input.childRunId, parentRunId: input.parentRunId, target, result });
    return { status: result.status, agent: target.name, text: result.status === "completed" ? result.answer : redactSecrets(result.error) };
  } finally {
    await attached?.detach().catch((e) => warn("后台子运行收尾失败", e));
    for (const conn of sub.tc.mcpConnections ?? []) await conn.close().catch(() => undefined);
    unpin();
    harnessRuns.delete(input.childRunId);
    releaseSlot();
    harnessCancelReasons.delete(input.childRunId);
  }
}

/** 投递任务 report 阶段：结果写回会话（kumi.subagent_report 说明；requestId 防重，空闲时立即落进记录，运行中排到下一个边界） */
export async function writeBackgroundReport(input: ReporterInput, r: ReportCheckpoint, reporterId: string): Promise<void> {
  const s = kumiHost().get(input.sessionId);
  if (!s) throw new Error("这个会话没有打开");
  const { noteEntry } = await import("./write.ts");
  const { SUBAGENT_REPORT_TYPE } = await import("../../../shared/subagent-report.ts");
  // i18n-ignore：给模型看的正文（界面按 details 显示）
  const content = r.status === "completed" ? `[子 Agent「${r.agent}」在后台完成了任务]\n${r.text}` : `[子 Agent「${r.agent}」没能完成后台任务] ${r.text}`;
  const message = { role: "custom" as const, customType: SUBAGENT_REPORT_TYPE, content, display: true, details: { agent: r.agent, status: r.status, runId: input.childRunId, text: r.text } };
  await s.root.submit({ type: "write", entry: noteEntry(message), requestId: `subagent-report:${reporterId}` } as never, cc);
}

/** 投递任务被中止（root.abort({ background: true })、会话删除）：子运行行落 cancelled */
export async function abortBackground(input: ReporterInput): Promise<void> {
  await repo(Runs).update({ id: input.childRunId, status: In([...RUNNING_STATUSES, "interrupted"]) }, { status: "cancelled", error: "运行已停止", finishedAt: now() });
}
