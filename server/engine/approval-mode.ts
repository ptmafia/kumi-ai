// 会话的确认方式（shared/approval-mode.ts）在运行里的读取：审批钩子、沙箱工具的确认判定、系统提示词的 Solo 一节
// 每次都读会话行（运行中改了，下一次工具调用 / 下一轮请求就生效）。子 Agent 的运行挂在父会话下，读到的是同一个会话。
import { repo } from "../db/data-source.ts";
import { Runs, Sessions } from "../db/entities.ts";
import { isApprovalMode, type ApprovalMode } from "../../shared/approval-mode.ts";

/** 会话设置的确认方式；没设置（跟随 Agent）或读不到时为 null */
export async function sessionApprovalMode(workspaceId: string, sessionId: string): Promise<ApprovalMode | null> {
  try {
    const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, approvalMode: true } });
    return isApprovalMode(row?.approvalMode) ? row!.approvalMode as ApprovalMode : null;
  } catch {
    return null;
  }
}

/** 这次运行所在会话设置的确认方式（运行行的 sessionId；子运行的运行行挂在父会话下） */
export async function runApprovalMode(workspaceId: string, runId: string): Promise<ApprovalMode | null> {
  try {
    const run = await repo(Runs).findOne({ where: { id: runId, workspaceId }, select: { id: true, sessionId: true } });
    return run ? sessionApprovalMode(workspaceId, run.sessionId) : null;
  } catch {
    return null;
  }
}
