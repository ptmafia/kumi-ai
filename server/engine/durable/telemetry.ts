// durable 轨道的运行追踪打点（pi-durable 迁移收尾批 E2；span 的写入、层级与读取见 server/engine/telemetry.ts）。
//
// 时间一律用 pi 1.1.0 自带的数据：
//   模型请求   afterResponse 钩子：回答的 timestamp（请求开始）+ durationMs（单调时钟量的响应耗时）
//   工具调用   tool_finished 事件（kumi-run 的 deliver 已按工具任务号补上任务记录的 startedAt / endedAt）：起止 = 任务的
//              startedAt / endedAt（含确认等待），执行耗时 = 工具结果的 durationMs
//   压缩       beforeCompact 钩子记下压缩任务号，摘要条目产出（context_compacted）时读任务记录的 startedAt / endedAt
//   确认等待   审批 port 的 decide 前后（traceApproval）；挂在工具 span 下，确认卡查数挂在它下面
// 钩子只记、不改：都返回 undefined（pi-durable 里钩子抛错会被吞掉，这里也自己兜住）。
import { CompactionTask, GenerationTask, ToolTask, defineExtension, hook, type Extension, type HookApi, type TaskId } from "@earendil-works/pi-durable";
import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import type { Context as ChordContext } from "@earendil-works/chord";
import { runOf } from "../run-context.ts";
import { activeRunId } from "./run-state.ts";
import { recordSpan, rootSpanId, toolSpanId, withSpan, withSpanParent, type SpanMeta } from "../telemetry.ts";
import { repo } from "../../db/data-source.ts";
import { Runs } from "../../db/entities.ts";
import { enqueueRunWrite } from "../../runtime.ts";
import { noteRoundCalls } from "../prefetch.ts";

export const KUMI_TELEMETRY = "kumi-telemetry";

const warn = (what: string, e: unknown) => console.warn(`[telemetry] ${what}：` + (e instanceof Error ? e.message : String(e)));

/** 运行号 → span 的归属（运行登记里的工作空间）；运行已收尾 / 不在本进程时为 undefined */
export function spanMetaOf(runId: string | undefined): SpanMeta | undefined {
  const rec = runId ? runOf(runId) : undefined;
  return rec ? { workspaceId: rec.ctx.workspaceId, runId: rec.runId } : undefined;
}

type TaskTimes = { startedAt?: number; endedAt?: number; state?: { status?: string; outcome?: { status?: string; error?: { message?: string }; reason?: string } } };
export type TaskLookup = (sessionId: string, taskId: TaskId) => Promise<TaskTimes | undefined>;

/** 等着摘要条目产出的压缩任务：sessionId → 任务 */
const compactions = new Map<string, { taskId: TaskId; runId: string; conversationId: string; reason: string; entries: number; at: number }>();

/** 一次模型请求的 span（afterResponse） */
export function modelRequestSpan(meta: SpanMeta, message: AssistantMessage): void {
  const startedAt = Number.isFinite(message.timestamp) ? message.timestamp : Date.now();
  const durationMs = typeof message.durationMs === "number" ? message.durationMs : undefined;
  const failed = message.stopReason === "error";
  recordSpan(meta, {
    parentId: rootSpanId(meta.runId),
    name: "kumi.model.request",
    attributes: {
      provider: String(message.provider ?? ""),
      model: String(message.responseModel ?? message.model ?? ""),
      stopReason: String(message.stopReason ?? ""),
      inputTokens: message.usage?.input ?? 0,
      outputTokens: message.usage?.output ?? 0,
      cacheReadTokens: message.usage?.cacheRead ?? 0,
      cacheWriteTokens: message.usage?.cacheWrite ?? 0,
      ...(durationMs !== undefined ? { durationMs } : {}),
    },
    startedAt,
    endedAt: durationMs !== undefined ? startedAt + durationMs : Date.now(),
    ...(failed ? { status: "error" as const, error: message.errorMessage || "error" } : {}),
  });
}

/** tool_finished 事件的 data（events-map 的映射 + deliver 补的任务起止） */
export type ToolFinishedData = { callId?: unknown; name?: unknown; isError?: unknown; durationMs?: unknown; startedAt?: unknown; endedAt?: unknown; result?: unknown };

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** `${sessionId}\0${callId}` → 工具任务号（beforeTool 记；被拦下的调用不经过 afterTool，tool_finished 里没有任务起止时按它查） */
const toolTaskIds = new Map<string, TaskId>();

/**
 * 一次工具调用的 span（tool_finished）：起止取工具任务记录的 startedAt / endedAt（deliver 已补进 data；没补的——被拦下的调用——
 * 按 beforeTool 记下的任务号自己查），执行耗时取工具结果的 durationMs
 */
export async function toolSpan(meta: SpanMeta, data: ToolFinishedData, sessionId?: string, lookup?: TaskLookup): Promise<void> {
  const callId = String(data.callId ?? "");
  if (!callId) return;
  const key = `${sessionId}\0${callId}`;
  const taskId = toolTaskIds.get(key);
  toolTaskIds.delete(key);
  let started = num(data.startedAt);
  let ended = num(data.endedAt);
  if (started === undefined && taskId && sessionId && lookup) {
    const task = await lookup(sessionId, taskId).catch(() => undefined);
    started = task?.startedAt;
    ended ??= task?.endedAt;
  }
  const durationMs = num(data.durationMs);
  const endedAt = ended ?? Date.now();
  const startedAt = started ?? endedAt - (durationMs ?? 0);
  const isError = data.isError === true;
  const content = (data.result as { content?: { type?: string; text?: string }[] } | undefined)?.content;
  const text = Array.isArray(content) ? content.map((b) => (b?.type === "text" ? (b.text ?? "") : "")).join("\n").trim() : "";
  recordSpan(meta, {
    id: toolSpanId(meta.runId, callId),
    parentId: rootSpanId(meta.runId),
    name: "kumi.tool",
    attributes: { tool: String(data.name ?? ""), toolCallId: callId, ...(durationMs !== undefined ? { durationMs } : {}), ...(isError ? { isError: true } : {}) },
    startedAt,
    endedAt,
    ...(isError ? { status: "error" as const, error: text.slice(0, 300) || "error" } : {}),
  });
}

/** 摘要条目产出（context_compacted）：读压缩任务记录的起止写 span */
export async function compactionSpan(sessionId: string, lookup: TaskLookup): Promise<void> {
  const c = compactions.get(sessionId);
  if (!c) return;
  compactions.delete(sessionId);
  const meta = spanMetaOf(c.runId);
  if (!meta) return;
  const task = await lookup(sessionId, c.taskId).catch(() => undefined);
  const outcome = task?.state?.outcome;
  const failed = outcome && outcome.status !== "completed";
  recordSpan(meta, {
    parentId: rootSpanId(meta.runId),
    name: "kumi.compaction",
    attributes: { reason: c.reason, entries: c.entries, ...(c.conversationId !== "1" ? { conversationId: c.conversationId } : {}) },
    startedAt: task?.startedAt ?? c.at,
    endedAt: task?.endedAt ?? Date.now(),
    ...(failed ? { status: "error" as const, error: outcome?.error?.message ?? outcome?.reason ?? outcome?.status ?? "" } : {}),
  });
}

/**
 * 确认等待：包住审批 port 的 decide，挂在这次工具调用的 span 下；fn 拿到带这个 span 的 Context（确认卡查数挂在它下面）。
 * 不在运行里时照跑、不记。
 */
export function traceApproval<T extends { approved: boolean }>(runId: string, call: { id: string; name: string }, context: ChordContext, fn: (context: ChordContext) => Promise<T>): Promise<T> {
  const meta = spanMetaOf(runId);
  const parent = meta ? { meta, id: toolSpanId(runId, call.id) } : undefined;
  return withSpan(parent, { name: "kumi.approval.wait", attributes: { tool: call.name, toolCallId: call.id } }, async (span) => {
    const d = await fn(span.ref ? withSpanParent(context, span.ref) : context);
    span.setAttributes({ decision: d.approved ? "approved" : "rejected" });
    return d;
  });
}

/** 钩子：模型请求、工具任务号、压缩开始（只记、不改）。排在 kumi-tools 之后、其余扩展之前：beforeTool 在审批拦下之前记到任务号 */
export function kumiTelemetryExtension(sessionId: string): Extension {
  const metaFor = (api: HookApi) => spanMetaOf(activeRunId(sessionId, api.conversationId));
  return defineExtension({
    name: KUMI_TELEMETRY,
    hooks: [
      hook(GenerationTask, {
        afterResponse(message: AssistantMessage, api: HookApi) {
          try {
            const meta = metaFor(api);
            if (meta) modelRequestSpan(meta, message);
            // 同一轮的几次计算一起取（prefetch.ts）：这一轮的 compute_metric 调用在工具开始之前记下
            if (meta) noteRoundCalls(meta.runId, message.content);
          } catch (e) {
            warn("记模型请求失败", e);
          }
        },
      }),
      hook(ToolTask, {
        beforeTool(call: ToolCall, api: HookApi) {
          toolTaskIds.set(`${sessionId}\0${call.id}`, api.taskId);
          return undefined;
        },
      }),
      hook(CompactionTask, {
        beforeCompact(compaction, api: HookApi) {
          try {
            const runId = activeRunId(sessionId, api.conversationId) ?? activeRunId(sessionId);
            if (runId) compactions.set(sessionId, { taskId: api.taskId, runId, conversationId: String(api.conversationId), reason: String(compaction.reason), entries: compaction.entries.length, at: Date.now() });
          } catch (e) {
            warn("记压缩开始失败", e);
          }
          return undefined;
        },
      }),
    ],
  });
}

/**
 * 子运行（call_agent）收尾：写子运行的根 span kumi.subagent（子运行号下，id = rootSpanId(子运行号)，子运行的模型请求 / 工具挂在它下面），
 * 挂在父运行里那次 call_agent 调用的 span 下；起止取子运行行的 createdAt 与收尾时间（重启接着跑也从最初开始算）。
 */
export function subagentSpan(o: { workspaceId: string; childRunId: string; parentRunId: string; agent: { id: string; name: string }; status: string; error?: string }): void {
  const endedAt = Date.now();
  enqueueRunWrite(o.childRunId, "spans.subagent", async () => {
    const row = await repo(Runs).findOne({ where: { id: o.childRunId }, select: { id: true, createdAt: true, parentToolCallId: true } });
    const created = Number(row?.createdAt);
    recordSpan(
      { workspaceId: o.workspaceId, runId: o.childRunId },
      {
        id: rootSpanId(o.childRunId),
        parentId: row?.parentToolCallId ? toolSpanId(o.parentRunId, row.parentToolCallId) : rootSpanId(o.parentRunId),
        name: "kumi.subagent",
        attributes: { runId: o.childRunId, parentRunId: o.parentRunId, agentId: o.agent.id, agentName: o.agent.name, status: o.status },
        startedAt: Number.isFinite(created) && created > 0 ? created : endedAt,
        endedAt,
        ...(o.status === "failed" ? { status: "error" as const, error: o.error || "failed" } : {}),
      },
    );
  });
}
