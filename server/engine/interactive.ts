// 交互卡片的可用性（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.1）：编译工具、拼系统提示词、提供内置技能三处共用。
//
// | 运行                                       | show_card | ask_user                               |
// | 会话（conversation）、调试                   | 有        | 有，除非 Solo 生效                       |
// | Solo 生效（会话确认方式 = 全自动，或 Agent /    | 有        | 无（没人能回答）                          |
// |   委派链顶层 Agent 开了 Solo）                |           |                                        |
// | API Key 发起（ctx.apiKeyId）                 | 无        | 无（没有 Kumi 界面）                      |
// | 应用发起（kind=app）、外部（api）              | 无        | 无（应用自己负责界面）                     |
// | 评估（kind=eval）                            | 有        | 记录模式（存在，但立即返回「没人回答」）     |
// Agent 关了「交互卡片」（interactiveUi === false）时两者都没有。写操作的预览不受这些影响（确认卡一律显示）。
// noOneToAnswer：这次运行没有人能回答问题（Solo、API Key、应用 / 外部发起）——系统提示词加一段「按合理假设继续并写明假设」，
// 与 Agent 开不开交互卡片无关。
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { resource, type Context } from "../store";
import { rootRunOf } from "./run-tree";
import { runOf } from "./run-context";
import { isApprovalMode } from "../../shared/approval-mode.ts";
import type { AgentConfig } from "../../shared/types";

export type UiAvailability = {
  showCard: boolean;
  /** on：有人可答；record：评估运行，记录但不等人；off：不提供 */
  askUser: "on" | "record" | "off";
  noOneToAnswer: boolean;
};

/** 没有人能回答问题时加进系统提示词的一段（中文写，模型按用户语言回复） */
// i18n-ignore：给模型看的固定段落
export const NO_ONE_TO_ANSWER_PROMPT = "\n## 没有人能回答问题\n这次运行没有人能回答问题。需要的信息不全时，按最合理的假设继续，不要停下来提问；在最终回复的末尾用「我做的假设」列出每条假设和依据。\n";

export async function uiAvailability(
  tc: { ctx: Context; sessionId: string; agentId: string; runId?: string },
  cfg: Pick<AgentConfig, "interactiveUi" | "soloMode">,
  o: { runId?: string } = {},
): Promise<UiAvailability> {
  const row = tc.sessionId
    ? await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true, approvalMode: true } })
    : null;
  const kind = row?.kind ?? "conversation";
  const off = cfg.interactiveUi === false;
  if (tc.ctx.apiKeyId || kind === "api" || kind === "app") return { showCard: false, askUser: "off", noOneToAnswer: true };
  if (kind === "eval") return { showCard: !off, askUser: off ? "off" : "record", noOneToAnswer: false };
  // Solo：会话设置了确认方式就以它为准（整条委派链一致）；没设置看 Agent 与委派链顶层 Agent 的 Solo 开关
  let solo: boolean;
  if (isApprovalMode(row?.approvalMode)) solo = row!.approvalMode === "solo";
  else {
    solo = cfg.soloMode === true;
    const runId = o.runId ?? tc.runId;
    const root = runId ? rootRunOf(runId) : undefined;
    const rootAgentId = root && root !== runId ? runOf(root)?.agent.id : undefined;
    if (!solo && rootAgentId)
      try {
        solo = ((await resource(tc.ctx, rootAgentId, "agent")).data as AgentConfig).soloMode === true;
      } catch {
        /* 读不到就按不是 Solo */
      }
  }
  if (solo) return { showCard: !off, askUser: "off", noOneToAnswer: true };
  return { showCard: !off, askUser: off ? "off" : "on", noOneToAnswer: false };
}
