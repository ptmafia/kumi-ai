/**
 * 从一次运行里记一笔「建议补上」（流 g）：report_ontology_gap 的新种类、回答下面「X 的数据还没接入」、本体动作缺写动作被拦下。
 * 评估 / 调试会话、搭建模式、基准问题评估（与本体改进建议同一条，gaps.ts recordingSkipped）和自动化会话不记；失败只记日志，不影响回答。
 */
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { log } from "../log.ts";
import type { ToolContext } from "../engine/tools.ts";
import { recordSuggestion, type SuggestionEvent } from "./service.ts";

type RunLike = Pick<ToolContext, "ctx" | "sessionId" | "runId"> & Partial<ToolContext>;

export async function recordFromRun(tc: RunLike, e: SuggestionEvent): Promise<{ id: string; status: string } | null> {
  try {
    const { recordingSkipped } = await import("../ontology/gaps.ts");
    if (await recordingSkipped(tc as ToolContext)) return null;
    const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
    if (!s || s.kind === "automation") return null;
    return await recordSuggestion({ workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId, sessionId: tc.sessionId, runId: tc.runId }, e);
  } catch (err) {
    log.warn("记建议补上失败", { err });
    return null;
  }
}
