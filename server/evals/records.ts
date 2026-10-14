// 运行记录 → 评估输入（docs/superpowers/specs/2026-10-07-agent-eval-design.md §1）：一次顶层运行的用户输入、回答（最后一次取数之后的助手文字）、
// 调用的工具（名字与参数）、工具返回的内容（作为检索上下文）直接组成 deepeval 的测试用例。
import { repo } from "../db/data-source.ts";
import { resultText } from "../../shared/step-marker.ts";
import { Actions, Runs } from "../db/entities.ts";
import { observeUi } from "../../shared/eval-ui.ts";
import { answerTextOf, gateTraceOf, type GateAction } from "../../shared/eval-gate.ts";
import { stripMentionBlock } from "../../shared/mention.ts";
import { fail, type Context } from "../store";
import { readSessionDetail } from "../engine/session-read";
import type { AgentConfig, ChatMessage } from "../../shared/types";
import type { MetricVocab } from "../../shared/ontology/metric-consistency.ts";
import type { EvalCase } from "./metrics";
import type { SourceRef } from "../../shared/sources.ts";

const INPUT_MAX = 20_000;
const OUTPUT_MAX = 60_000;
const TOOL_RESULT_MAX = 3000;
const TOOL_RESULTS_MAX = 12;

const blocks = (m: ChatMessage): any[] => {
  const c = m.data?.content;
  return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : [];
};
const textOf = (m: ChatMessage) =>
  blocks(m)
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n")
    .trim();

const jsonValue = (raw: string | null | undefined): unknown => {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
const jsonObject = (raw: string | null | undefined): Record<string, unknown> | null => {
  const v = jsonValue(raw);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
};

export type RunRecord = EvalCase & { runId: string; sessionId: string; agentId: string; status: string; createdAt: number };

/** 从一组消息（同一次运行的）整理出评估输入。纯函数，便于测试。 */
export function caseFromMessages(messages: ChatMessage[], opts: { preview?: boolean; metrics?: MetricVocab[]; sources?: SourceRef[]; actions?: GateAction[] } = {}): EvalCase {
  const user = messages.find((m) => m.role === "user");
  const assistants = messages.filter((m) => m.role === "assistant");
  const toolsCalled = assistants.flatMap((m) =>
    blocks(m)
      .filter((b) => b?.type === "toolCall" && typeof b.name === "string")
      .map((b) => ({ name: String(b.name), ...(b.arguments && typeof b.arguments === "object" ? { input: b.arguments as Record<string, unknown> } : {}) })),
  );
  const retrievalContext = messages
    .filter((m) => m.role === "toolResult" && !m.data?.isError)
    // 步骤标记（[step:id]）与修改说明是给模型的约定，不算检索到的内容
    .map((m) => (Array.isArray(m.data?.content) ? resultText(m.data.content) : textOf(m)).slice(0, TOOL_RESULT_MAX))
    .filter(Boolean)
    .slice(0, TOOL_RESULTS_MAX);
  return {
    // 点名块（会话里 @ 点名，shared/mention.ts）是给模型的约定，不算用户输入
    input: (user ? stripMentionBlock(textOf(user)).text.trim() : "").slice(0, INPUT_MAX),
    // 回答：最后一次取数之后的全部助手文字（结论写在卡片前时只取最后一条会漏掉；取数前的过程旁白不算回答，门槛 H01）
    actualOutput: answerTextOf(messages).slice(0, OUTPUT_MAX),
    toolsCalled,
    ...(retrievalContext.length ? { retrievalContext } : {}),
    // 实际出的界面（卡片、提问）；预览要查 actions 表，由 recordOfRun 补上
    ui: observeUi(messages, { preview: opts.preview ?? false, ...(opts.metrics?.length ? { metrics: opts.metrics } : {}) }),
    // 门槛指标的运行记录；出处与 actions 行要查库，由 recordOfRun 补上
    trace: gateTraceOf(messages, { ...(opts.sources ? { sources: opts.sources } : {}), ...(opts.actions ? { actions: opts.actions } : {}) }),
  };
}

/**
 * 读一次顶层运行的记录。要能看到那个会话（会话默认私有：评估只能评自己看得到的记录）。
 * 子 Agent 的运行（lane 非空）不单独评估。
 */
export async function recordOfRun(ctx: Context, runId: string): Promise<RunRecord> {
  const run = await repo(Runs).findOne({
    where: { id: runId, workspaceId: ctx.workspaceId },
    select: { id: true, sessionId: true, status: true, lane: true, createdAt: true, snapshot: true },
  });
  if (!run || run.lane) fail(404, "运行不存在");
  const { ownSession } = await import("../store");
  await ownSession(ctx, run!.sessionId, "view");
  let agentId = "";
  let snapshot: { id?: string; data?: Pick<AgentConfig, "ontology"> } = {};
  try {
    snapshot = JSON.parse(run!.snapshot || "{}");
    agentId = snapshot.id ?? "";
  } catch {
    agentId = "";
  }
  // 指标口径一致：运行时绑定的本体的指标叫法（评估人看得到的那部分；装不出来就只认这次运行里 compute_metric 算过的指标）
  let metrics: MetricVocab[] = [];
  if (snapshot.data?.ontology?.ids?.length)
    try {
      const { loadAgentOntology, metricVocab } = await import("../ontology/tools.ts");
      const rt = await loadAgentOntology(ctx, snapshot.data);
      metrics = rt ? metricVocab(rt) : [];
    } catch {
      metrics = [];
    }
  // 对话要交给评判模型：个人记忆一律遮住（安全复审 P，「数据处理说明」与质量页写明了）
  const detail = await readSessionDetail(ctx, run!.sessionId, { maskMemory: true });
  const own = detail.messages.filter((m) => m.runId === runId);
  // 这次运行的 actions 行（确认与提问）：带预览的确认（等人确认、Solo 直接执行、评估里被拒绝的都算：预览已经生成给人看了）、
  // 门槛指标 write_gate 核对每个写调用有没有人确认（参数取库里的原文，不脱敏）
  const rows = await repo(Actions).find({
    where: { runId, workspaceId: ctx.workspaceId },
    select: { id: true, toolCallId: true, name: true, status: true, kind: true, decidedBy: true, args: true, editedArgs: true, preview: true, createdAt: true, updatedAt: true },
    order: { createdAt: "ASC" },
  });
  const preview = rows.filter((a) => a.preview !== null && a.preview !== undefined).length;
  const actions: GateAction[] = rows.map((a) => ({
    id: a.id,
    toolCallId: a.toolCallId ?? null,
    name: a.name,
    status: a.status,
    ...(a.kind ? { kind: a.kind } : {}),
    decidedBy: a.decidedBy ?? null,
    args: jsonObject(a.args) ?? {},
    editedArgs: jsonObject(a.editedArgs),
    ...(a.preview ? { preview: jsonValue(a.preview) } : {}),
    createdAt: Number(a.createdAt),
    updatedAt: Number(a.updatedAt),
  }));
  // 出处：会话详情里这次运行的最后一条 sources_used
  const sources = (detail.runs as { id: string; sources?: SourceRef[] }[]).find((r) => r.id === runId)?.sources ?? [];
  return { ...caseFromMessages(own, { preview: preview > 0, metrics, sources, actions }), runId, sessionId: run!.sessionId, agentId, status: run!.status, createdAt: run!.createdAt };
}
