// 会话的确认方式（shared/approval-mode.ts）在运行里的读取：审批钩子、沙箱工具的确认判定、系统提示词的 Solo 一节
// 每次都读会话行（运行中改了，下一次工具调用 / 下一轮请求就生效）。子 Agent 的运行挂在父会话下，读到的是同一个会话。
//
// Kumi 会话（会话的主 Agent 是工作空间的 Kumi）：确认方式不能比所有者在「Kumi 助手 → 权限与执行」里设的默认更宽松
// （ask < sandbox < solo）。会话没设 = 跟设置；设了更宽松的（设置后来收紧了）按设置算。所以 Kumi 会话这里总有值，
// 委派出去的子 Agent 跑在同一个会话下，读到的也是它——不会因为子 Agent 自己开着 Solo 而放宽。
import { repo } from "../db/data-source.ts";
import { Runs, Sessions, Workspaces } from "../db/entities.ts";
import { capApprovalMode, effectiveApprovalMode, isApprovalMode, type ApprovalMode } from "../../shared/approval-mode.ts";
import { assistantSettingsOf, kumiPermissionsOf } from "../../shared/assistant.ts";
import { runOf } from "./run-context.ts";
import { rootRunOf } from "./run-tree.ts";

/** 这个工作空间 Kumi 的 id 与「权限与执行」里的确认方式（上限）；没建过 Kumi 时 null */
export async function kumiApprovalCap(workspaceId: string): Promise<{ agentId: string; cap: ApprovalMode } | null> {
  const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  const s = assistantSettingsOf(ws?.settings);
  return s ? { agentId: s.agentId, cap: kumiPermissionsOf(s.permissions).approval } : null;
}

/**
 * 会话设置的确认方式；没设置（跟随 Agent）或读不到时为 null。
 * Kumi 会话：按「权限与执行」收紧，总有值——会话设了按会话（不超过上限）；没设时跟这条委派链顶层运行的 Agent：
 * Kumi 自己 = 上限；@ 点名的 Agent = 它自己的设置（不超过上限）。子 Agent 跟顶层，不看自己的 Solo（runId 给出时）。
 */
export async function sessionApprovalMode(workspaceId: string, sessionId: string, runId?: string): Promise<ApprovalMode | null> {
  try {
    const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, approvalMode: true, agentId: true } });
    if (!row) return null;
    const own = isApprovalMode(row.approvalMode) ? (row.approvalMode as ApprovalMode) : null;
    const kumi = await kumiApprovalCap(workspaceId);
    if (kumi && kumi.agentId === row.agentId) {
      if (own) return capApprovalMode(own, kumi.cap);
      const head = runId ? runOf(rootRunOf(runId))?.agent : undefined;
      if (head && head.id !== kumi.agentId) return capApprovalMode(effectiveApprovalMode(null, head.data ?? {}), kumi.cap);
      return kumi.cap;
    }
    return own;
  } catch {
    return null;
  }
}

/** 这次运行所在会话设置的确认方式（运行行的 sessionId；子运行的运行行挂在父会话下） */
export async function runApprovalMode(workspaceId: string, runId: string): Promise<ApprovalMode | null> {
  try {
    const run = await repo(Runs).findOne({ where: { id: runId, workspaceId }, select: { id: true, sessionId: true } });
    return run ? sessionApprovalMode(workspaceId, run.sessionId, runId) : null;
  } catch {
    return null;
  }
}

/**
 * 这次运行在无人值守的会话里：自动规则建的会话（kind = automation，本体 P1 N6），或外部 AI 客户端经 Kumi 的 MCP 服务发起的会话
 * （source = mcp，MCP 服务端设计 §7.7、§10）。确认方式固定「始终询问」，Solo、免确认名单都不放行。
 */
export async function runIsAutomation(workspaceId: string, runId: string): Promise<boolean> {
  try {
    const run = await repo(Runs).findOne({ where: { id: runId, workspaceId }, select: { id: true, sessionId: true } });
    if (!run) return false;
    const row = await repo(Sessions).findOne({ where: { id: run.sessionId, workspaceId }, select: { id: true, kind: true, source: true } });
    return row?.kind === "automation" || row?.source === "mcp";
  } catch {
    return false;
  }
}
