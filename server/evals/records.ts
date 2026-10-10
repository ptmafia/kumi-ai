// 运行记录 → 评估输入（docs/superpowers/specs/2026-10-07-agent-eval-design.md §1）：一次顶层运行的用户输入、最终回答、
// 调用的工具（名字与参数）、工具返回的内容（作为检索上下文）直接组成 deepeval 的测试用例。
import { repo } from "../db/data-source.ts";
import { resultText } from "../../shared/step-marker.ts";
import { Actions, Runs } from "../db/entities.ts";
import { observeUi } from "../../shared/eval-ui.ts";
import { stripMentionBlock } from "../../shared/mention.ts";
import { fail, type Context } from "../store";
import { readSessionDetail } from "../engine/session-read";
import type { AgentConfig, ChatMessage } from "../../shared/types";
import type { MetricVocab } from "../../shared/ontology/metric-consistency.ts";
import type { EvalCase } from "./metrics";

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

export type RunRecord = EvalCase & { runId: string; sessionId: string; agentId: string; status: string; createdAt: number };

/** 从一组消息（同一次运行的）整理出评估输入。纯函数，便于测试。 */
export function caseFromMessages(messages: ChatMessage[], opts: { preview?: boolean; metrics?: MetricVocab[] } = {}): EvalCase {
  const user = messages.find((m) => m.role === "user");
  const assistants = messages.filter((m) => m.role === "assistant");
  // 最终回答：最后一条有文字的助手消息（中间穿插工具调用时，前面那些多是「我先查一下」）
  const final = [...assistants].reverse().find((m) => textOf(m));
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
    actualOutput: (final ? textOf(final) : "").slice(0, OUTPUT_MAX),
    toolsCalled,
    ...(retrievalContext.length ? { retrievalContext } : {}),
    // 实际出的界面（卡片、提问）；预览要查 actions 表，由 recordOfRun 补上
    ui: observeUi(messages, { preview: opts.preview ?? false, ...(opts.metrics?.length ? { metrics: opts.metrics } : {}) }),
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
  const detail = await readSessionDetail(ctx, run!.sessionId);
  const own = detail.messages.filter((m) => m.runId === runId);
  // 带预览的确认（等人确认、Solo 直接执行、评估里被拒绝的都算：预览已经生成给人看了）
  const preview = await repo(Actions)
    .createQueryBuilder("a")
    .where("a.runId = :runId", { runId })
    .andWhere("a.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("a.preview IS NOT NULL")
    .getCount();
  return { ...caseFromMessages(own, { preview: preview > 0, metrics }), runId, sessionId: run!.sessionId, agentId, status: run!.status, createdAt: run!.createdAt };
}
