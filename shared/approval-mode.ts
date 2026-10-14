// 会话的确认方式（docs/superpowers/specs/2026-10-08-composer-design.md §2「确认方式」）：作用于这个会话，覆盖 Agent 的
// soloMode / sandboxConfirm；没设置（null）时跟随 Agent。前端底栏与服务端审批共用这份判定。
//   ask      逐次确认：需要确认的工具都问，沙箱里的 bash / write / edit 也问（相当于 sandboxConfirm 打开）
//   sandbox  沙箱内自动：沙箱工具自动执行，其余需要确认的工具照常问
//   solo     全自动 Solo：与 Agent 打开 Solo 模式相同（自动放行并留痕、系统提示词带 Solo 一节）
import type { AgentConfig } from "./types";

export const APPROVAL_MODES = ["ask", "sandbox", "solo"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const isApprovalMode = (v: unknown): v is ApprovalMode => typeof v === "string" && (APPROVAL_MODES as readonly string[]).includes(v);

/** 实际生效的确认方式：会话设置优先（不认识的值按没设置处理），否则按 Agent 的 Solo / 沙箱确认开关推出来 */
export function effectiveApprovalMode(mode: string | null | undefined, cfg: Partial<Pick<AgentConfig, "soloMode" | "sandboxConfirm">>): ApprovalMode {
  if (isApprovalMode(mode)) return mode;
  return cfg.soloMode === true ? "solo" : cfg.sandboxConfirm === true ? "ask" : "sandbox";
}

/** 宽松程度：ask < sandbox < solo（Kumi 会话的确认方式不能比所有者在「权限与执行」里设的更宽松） */
export const APPROVAL_RANK: Record<ApprovalMode, number> = { ask: 0, sandbox: 1, solo: 2 };

/** mode 比上限宽松时收紧到上限；没有上限原样返回 */
export function capApprovalMode(mode: ApprovalMode, cap: ApprovalMode | null | undefined): ApprovalMode {
  return cap && APPROVAL_RANK[mode] > APPROVAL_RANK[cap] ? cap : mode;
}

/** 不超过上限的档位（界面只列这些，更宽松的不显示） */
export const approvalModesUpTo = (cap: ApprovalMode | null | undefined): ApprovalMode[] => APPROVAL_MODES.filter((m) => !cap || APPROVAL_RANK[m] <= APPROVAL_RANK[cap]);
