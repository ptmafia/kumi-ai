// 临时子 Agent 的调度（run_subtasks，设计 docs/superpowers/specs/2026-10-15-temp-subagents-design.md）：复用 call_agent 的 durable 机制
// （server/engine/durable/subagent.ts 的 ensureRunRow / attachChildRun / settledResult / finishChildRun）。
//
//   - 任务拥有：run_subtasks 这次工具调用的任务在同一个 Harness 里一次提交建好 N 个它拥有的子 conversation（新建时复制父 conversation 的
//     模型与推理深度，工具换成这件子任务声明的那几个——只能是 Kumi 当时可用的、且不在 SUBTASK_DENIED 里）。
//   - 重跑安全（durableReplay: "safe"）：崩溃 / kill -9 后 run_subtasks 重跑，按所有权索引找回同一批子 conversation（同一次提交建的，
//     按编号排序即序号），子运行号在任务 memo 里（kumi:subtask-run:<序号>，首写者胜），提交带 requestId `subtask:<任务>:<序号>`——
//     做完的直接拿回结果，没做完的接着等，不会再派一次；子运行行落终态只落一次（状态仍是 running / interrupted 时才写）。
//   - 取消自下而上：父运行停止时 pi-durable 先中止任务拥有的子 conversation，再结束 run_subtasks；排队还没开始的不再开始。
//   - 一件失败不影响其他：每件各自 try / catch，结果里如实写状态与原因。
//   - 上限：同时做 min(设置的并行数, 件数, 实例空闲名额) 件，名额不够时按顺序做（degraded = serial），一个名额都没有时一件都不开始（busy）；
//     每件轮数 / 时长到了先收尾给总结（loop-guard 的收尾轮）；全部子任务合计 tokens 到了预算，在跑的停下、没开始的不再开始（budget）。
//   - 计量：每件有自己的子运行行（lane = conv:<号>、parentToolCallId = 这次调用、snapshot.name = 子任务标题），用量各记各的，
//     父运行详情的 subagents 合计（shared/run-usage.ts）照常算进来。
//   - 事件：subagent_started / subagent_finished 带 subtask（序号、标题、件数、并行数），界面据此画「同时做 N 件事」下面的每一行；
//     子任务的工具开始 / 结束、确认卡转发到顶层运行时名字前缀子任务标题（kumi-run.ts deliver、approval.ts）。
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { configure, type ConversationId, type ToolRegistration, type Tx } from "@earendil-works/pi-durable";
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Runs } from "../../db/entities.ts";
import { emit, redactSecrets } from "../../runtime.ts";
import { id, now } from "../../store.ts";
import type { AgentConfig, Resource } from "../../../shared/types.ts";
import { runOf } from "../run-context.ts";
import { harnessCancelReasons, harnessRuns, MAX_CONCURRENT_RUNS, requestRunCancel, totalRunCount } from "../concurrency.ts";
import { RUNNING_STATUSES } from "../instance.ts";
import { runMeterFor } from "../../billing/meter.ts";
import { canWrapUp, enterFinal } from "../loop-guard.ts";
import { approvalWaitMs, runTimeLeftMs } from "../human-wait.ts";
import type { ToolContext } from "../tools.ts";
import { currentToolApi } from "./tools.ts";
import { kumiHost, usageOf } from "./kumi-run.ts";
import { attachChildRun, ensureRunRow, finishChildRun, settledResult, type Attached, type ChildResult, type ContextAt } from "./subagent.ts";
import { metricNumbersOf, planSubtasks, subtaskPrompt, subtaskResultFor, type SubtaskNumber, type SubtaskPlan, type SubtaskSpec } from "../subtasks.ts";
import type { SubtaskDetails, SubtaskInfo, SubtaskLimits } from "../../../shared/subtasks.ts";

const cc = BACKGROUND_CONTEXT;
const warn = (what: string, e: unknown) => console.warn(`[subtasks] ${what}：` + (e instanceof Error ? e.message : String(e)));

/** 子运行号的任务 memo（按序号；首写者胜：重跑拿到同一个） */
const runMemo = (i: number) => `kumi:subtask-run:${i}`;
/** 预算检查的间隔 */
const BUDGET_POLL_MS = Math.max(200, Number(process.env.KUMI_SUBTASK_BUDGET_POLL_MS) || 1500);
/** 时长到了、收尾轮之后再宽限多久还没停就强制停 */
const HARD_STOP_GRACE_MS = 60_000;

// i18n-ignore：子任务没做成 / 没开始的原因（给模型与运行行；界面按 reason 代码出三语文案）
const REASON = {
  busy: "现在同时在跑的任务太多，没有空闲名额，这件没有开始",
  budget: "这一批子任务的用量到了上限，这件停下了",
  budgetSkipped: "这一批子任务的用量到了上限，这件没有开始",
  stopped: "运行已停止，这件没有开始",
  timeout: "这件用时到了上限，已停止",
} as const;

export type SubtasksCall = {
  toolCallId: string;
  toolContext: ToolContext;
  tasks: readonly SubtaskSpec[];
  /** 设置里的并行子任务数 */
  parallel: number;
  limits: SubtaskLimits;
};

export type SubtasksOutcome = { text: string; details: SubtaskDetails };

/** Kumi 指令里「团队说明」那一节（server/engine/kumi.ts 拼在产品指令后面）；没有时空串 */
function teamNoteOf(prompt: string | undefined): string {
  const at = String(prompt ?? "").indexOf("## 团队说明");
  return at >= 0 ? "\n\n" + String(prompt).slice(at) : "";
}

/** 子任务的「Agent」：Kumi 这次的有效配置，换成子任务的指令、标题与上限（不能再委派、不写记忆） */
function subtaskAgent(parent: Resource<AgentConfig>, cfg: AgentConfig, plan: SubtaskPlan, o: { total: number; limits: SubtaskLimits }): Resource<AgentConfig> {
  return {
    ...parent,
    name: plan.title,
    data: {
      ...cfg,
      // 团队说明（所有者写的、每次对话都要遵守）照带
      prompt: subtaskPrompt(plan, { total: o.total }) + teamNoteOf(cfg.prompt),
      subAgentIds: [],
      memoryWrite: false,
      maxTurns: o.limits.maxTurns,
      timeoutSeconds: o.limits.timeoutSeconds,
    },
  };
}

/** 子任务的工具上下文：以 Kumi 这次运行的为底（同一个发起人、同一套权限与确认方式），换成子运行号、深度 + 1、没人能回答、不出卡片 */
function subtaskContext(parent: ToolContext, childRunId: string, plan: SubtaskPlan): ToolContext {
  const child: ToolContext = {
    ...parent,
    runId: childRunId,
    depth: parent.depth + 1,
    chain: [...parent.chain, `subtask:${plan.index}`],
    activated: new Map(parent.activated),
    subToolsets: undefined,
    lane: undefined,
    askUser: "off",
    showCard: false,
    noOneToAnswer: true,
    userText: plan.goal.slice(0, 2000),
  };
  // 父运行的沙箱还在后台打开：就绪后子任务也拿到同一个（与 childToolContextFor 同一做法）
  if (parent.sandboxReady)
    child.sandboxReady = parent.sandboxReady.then(() => {
      child.env = parent.env;
      if (parent.sandboxError) child.sandboxError = parent.sandboxError;
    });
  return child;
}

const tokensOf = (u: { input: number; output: number; cacheWrite: number }) => u.input + u.output + u.cacheWrite;

/**
 * run_subtasks 的执行（只能在 durable 工具调用里）。返回给模型的结果与界面用的 details；计划不合规时返回给模型的一句原因。
 */
export async function runSubtasks(call: SubtasksCall): Promise<SubtasksOutcome | string> {
  const cur = currentToolApi();
  if (!cur) throw new Error("run_subtasks 只能在运行中调用");
  const { api, context } = cur;
  const tc = call.toolContext;
  const parentRunId = tc.runId;
  const s = kumiHost().get(tc.sessionId);
  if (!s) throw new Error("这个会话没有在运行");
  const parentRec = runOf(parentRunId);
  if (!parentRec) throw new Error("运行上下文缺失");

  // Kumi 这次运行当时可用的工具（含按需加载后激活的）：子任务的能力只能从这里面选
  const parentTools = (await api.agent(context)).tools as readonly ToolRegistration[];
  const plans = planSubtasks(call.tasks, new Set(parentTools.map((t) => t.name)), call.limits.maxTasks);
  if (typeof plans === "string") return plans;
  const total = plans.length;
  const cfg = (tc.effectiveCfg ?? parentRec.agent.data) as AgentConfig;

  const infos: SubtaskInfo[] = plans.map((p) => ({ index: p.index, title: p.title, goal: p.goal, status: "queued", tools: p.tools, ...(p.denied.length ? { denied: p.denied } : {}) }));
  const answers = new Map<number, string>();
  const numbers = new Map<number, SubtaskNumber[]>();
  const details = (): SubtaskDetails => ({ subtasks: infos, parallel, budget: { tokens: call.limits.tokenBudget, used: usedTokens }, ...(degraded ? { degraded } : {}) });
  const publish = () => void api.details(JSON.parse(JSON.stringify(details())), context).catch(() => undefined);

  // 子运行号：首写者胜，重跑拿到同一个
  const runIds: string[] = [];
  for (const p of plans) runIds.push(await api.memo<string>(runMemo(p.index), id("run"), context));

  // 同时做几件：设置的并行数、件数、实例空闲名额取小的（重跑时自己这批已占的名额不算别人的）
  const mine = runIds.filter((r) => harnessRuns.has(r)).length;
  const free = MAX_CONCURRENT_RUNS - totalRunCount() + mine;
  let parallel = Math.max(0, Math.min(call.parallel, total, free));
  let degraded: SubtaskDetails["degraded"] = parallel === 0 ? "busy" : parallel < Math.min(call.parallel, total) ? "serial" : undefined;
  let usedTokens = 0;

  const stopped = () => !!(context as { abortSignal?: AbortSignal }).abortSignal?.aborted || harnessCancelReasons.has(parentRunId) || !!tc.abortSignal?.aborted;
  if (stopped()) {
    for (const x of infos) Object.assign(x, { status: "skipped", error: REASON.stopped });
    return { text: subtaskResultFor(details(), answers, numbers), details: details() };
  }
  if (parallel === 0) {
    for (const x of infos) Object.assign(x, { status: "skipped", error: REASON.busy });
    publish();
    return { text: subtaskResultFor(details(), answers, numbers), details: details() };
  }

  // 子 conversation：一次提交建好全部（重跑时按所有权索引找回同一批，按编号排序就是序号）；新建时工具换成这件声明的那几个
  const convIds = await api.commit(async (tx: Tx) => {
    const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 64)).items.map((c) => c.id);
    if (existing.length) return [...existing].sort((a, b) => Number(a) - Number(b));
    const out: ConversationId[] = [];
    for (const p of plans) {
      const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
      await configure(tx, created.id, { tools: parentTools.filter((t) => p.tools.includes(t.name)) });
      out.push(created.id);
    }
    return out;
  }, context);
  if (convIds.length < total) throw new Error("子任务的会话没有建全");

  // 预算：定时合计各件子 conversation 的用量（输入 + 输出 + 缓存写入）；到了上限，在跑的停下、没开始的不再开始
  let overBudget = false;
  const started = new Set<number>();
  const running = new Map<number, string>();
  const checkBudget = async () => {
    let sum = 0;
    for (const i of started) sum += tokensOf(await usageOf(s, convIds[i]).catch(() => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0 })));
    usedTokens = sum;
    if (sum < call.limits.tokenBudget || overBudget) return;
    overBudget = true;
    degraded = "budget";
    for (const [, childRunId] of running) requestRunCancel(childRunId, REASON.budget);
  };
  const budgetTimer = setInterval(() => void checkBudget().catch((e) => warn("合计用量失败", e)), BUDGET_POLL_MS);
  budgetTimer.unref?.();

  const runOne = async (plan: SubtaskPlan): Promise<void> => {
    const i = plan.index;
    const info = infos[i];
    const childRunId = runIds[i];
    const conversationId = convIds[i];
    const agent = subtaskAgent(parentRec.agent, cfg, plan, { total, limits: call.limits });
    const childTc = subtaskContext(tc, childRunId, plan);
    let releaseSlot: () => void = () => {};
    harnessRuns.set(childRunId, new Promise<void>((resolve) => (releaseSlot = resolve)));
    let attached: Attached | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const subtask = { callId: call.toolCallId, index: i, title: plan.title, total, parallel };
    try {
      started.add(i);
      running.set(i, childRunId);
      Object.assign(info, { status: "running", runId: childRunId, startedAt });
      publish();
      const fresh = await ensureRunRow({ ctx: tc.ctx, sessionId: tc.sessionId, childRunId, target: agent, conversationId, parentRunId, toolCallId: call.toolCallId });
      const meter = await runMeterFor(tc.ctx, agent, tc.sessionId, parentRec.meter ? { parent: parentRec.meter } : {}).catch(() => undefined);
      const handle = (await api.conversation(conversationId, context))!;
      attached = await attachChildRun({
        s,
        ctx: tc.ctx,
        conversationId,
        childRunId,
        parentRunId,
        target: agent,
        childTc,
        ...(meter ? { meter } : {}),
        ...(parentRec.locale ? { locale: parentRec.locale } : {}),
        ...(parentRec.timeZone ? { timeZone: parentRec.timeZone } : {}),
        // 调用自己的 context 可能已被中止（父运行停止时 pi-durable 先中止子 conversation），用后台 context 发中止
        abort: () => handle.abort(cc),
      });
      if (fresh) emit(tc.ctx, parentRunId, "subagent_started", { agent: plan.title, runId: childRunId, subtask });
      // 时长上限（不算等人确认的时间）：先收尾给总结，收尾轮自己有时限；进不了收尾轮的直接停
      const limitMs = call.limits.timeoutSeconds * 1000;
      const arm = (ms: number) => {
        timer = setTimeout(() => {
          const left = runTimeLeftMs({ startedAt, limitMs, waitedMs: approvalWaitMs(childRunId), now: Date.now() });
          if (left > 0) return arm(left);
          const rec = runOf(childRunId);
          if (rec && rec.guard?.phase !== "final" && canWrapUp(rec)) {
            enterFinal(rec, "timeout");
            timer = setTimeout(() => requestRunCancel(childRunId, REASON.timeout), HARD_STOP_GRACE_MS);
            timer.unref?.();
          } else if (!rec || rec.guard?.phase !== "final") requestRunCancel(childRunId, REASON.timeout);
        }, ms);
        timer.unref?.();
      };
      arm(limitMs);
      // requestId：重跑拿回同一次提交，子任务只收到一次
      const submission = await handle.submit({ type: "input", content: plan.goal, requestId: `subtask:${api.taskId}:${i}` }, context);
      let result: ChildResult;
      try {
        const read: ContextAt = async (cid, at) => (await s.harness.conversation(cid, cc))!.context(cc, { at });
        result = await settledResult(read, conversationId, await submission.wait(context), childRunId);
      } catch (e) {
        if (stopped() || harnessCancelReasons.has(childRunId))
          result = { status: "cancelled", error: harnessCancelReasons.get(childRunId) || harnessCancelReasons.get(parentRunId) || "运行已停止", answer: "" };
        else result = { status: "failed", error: e instanceof Error ? e.message : String(e), answer: "" };
      }
      const finishedAt = Date.now();
      await finishChildRun({ s, ctx: tc.ctx, conversationId, childRunId, parentRunId, target: agent, result, extra: { subtask: { ...subtask, durationMs: finishedAt - startedAt } } });
      if (result.status === "completed") answers.set(i, result.answer);
      // 它算出的指标数：交回给 Kumi（卡片 $ref 引用，不用再算一遍）
      const view = await (await s.harness.conversation(conversationId, cc))?.context(cc).catch(() => null);
      const nums = view ? metricNumbersOf(view.messages as never) : [];
      if (nums.length) numbers.set(i, nums);
      Object.assign(info, { status: result.status, finishedAt, durationMs: finishedAt - startedAt, ...(result.status !== "completed" ? { error: redactSecrets(result.error) || result.status } : {}) });
    } catch (e) {
      // 这一件出错（建子运行、接计量、提交）：只影响它自己
      const error = redactSecrets(e instanceof Error ? e.message : String(e));
      const changed = await repo(Runs).update({ id: childRunId, status: In([...RUNNING_STATUSES, "interrupted"]) }, { status: "failed", error, finishedAt: now() }).catch(() => ({ affected: 0 }));
      if (changed.affected) emit(tc.ctx, parentRunId, "subagent_finished", { agent: plan.title, runId: childRunId, status: "failed", subtask });
      Object.assign(info, { status: stopped() ? "cancelled" : "failed", error, finishedAt: Date.now(), durationMs: Date.now() - startedAt });
    } finally {
      if (timer) clearTimeout(timer);
      running.delete(i);
      await attached?.detach().catch((e) => warn("子任务收尾失败", e));
      harnessRuns.delete(childRunId);
      releaseSlot();
      harnessCancelReasons.delete(childRunId);
      await usageInto(info, childRunId);
      publish();
    }
  };

  // 并行：parallel 个工人按序号取下一件；父运行停了、预算到了，没开始的不再开始
  let next = 0;
  const worker = async () => {
    while (next < plans.length) {
      const plan = plans[next++];
      const info = infos[plan.index];
      if (stopped()) {
        Object.assign(info, { status: "skipped", error: REASON.stopped });
        continue;
      }
      // 开始下一件之前先合计一次（不等定时检查）
      if (started.size) await checkBudget().catch((e) => warn("合计用量失败", e));
      if (overBudget) {
        Object.assign(info, { status: "skipped", error: REASON.budgetSkipped });
        continue;
      }
      await runOne(plan);
    }
  };
  try {
    await Promise.all(Array.from({ length: parallel }, worker));
    await checkBudget().catch(() => undefined);
  } finally {
    clearInterval(budgetTimer);
  }
  publish();
  return { text: subtaskResultFor(details(), answers, numbers), details: details() };
}

/** 子运行行落定后的用量（界面按子任务列出） */
async function usageInto(info: SubtaskInfo, childRunId: string): Promise<void> {
  const r = await repo(Runs)
    .findOne({ where: { id: childRunId }, select: { id: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, credits: true, createdAt: true, finishedAt: true } })
    .catch(() => null);
  if (!r) return;
  const n = (v: unknown) => Number(v) || 0;
  info.usage = { inputTokens: n(r.inputTokens), outputTokens: n(r.outputTokens), cacheReadTokens: n(r.cacheReadTokens), cacheWriteTokens: n(r.cacheWriteTokens), credits: n(r.credits) };
  // 用时按子运行行（重启后续跑的也从第一次开始算）
  if (n(r.createdAt) && n(r.finishedAt)) Object.assign(info, { startedAt: n(r.createdAt), finishedAt: n(r.finishedAt), durationMs: Math.max(0, n(r.finishedAt) - n(r.createdAt)) });
}
