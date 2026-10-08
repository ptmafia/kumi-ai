// 交互卡片的可用性（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.1）：编译工具、拼系统提示词、提供内置技能三处共用。
//
// | 运行                         | show_card | ask_user                         |
// | 会话（conversation）、调试    | 有        | 有，除非 Solo 生效                |
// | API Key 发起（ctx.apiKeyId）  | 无        | 无（没有 Kumi 界面）               |
// | 应用发起（kind=app）、外部（api）| 无      | 无（应用自己负责界面）              |
// | 评估（kind=eval）             | 有        | 记录模式（存在，但立即返回「没人回答」）|
// Agent 关了「交互卡片」（interactiveUi === false）时两者都没有。写操作的预览不受这些影响（确认卡一律显示）。
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import type { Context } from "../store";
import type { AgentConfig } from "../../shared/types";

export type UiAvailability = {
  showCard: boolean;
  /** on：有人可答；record：评估运行，记录但不等人；off：不提供 */
  askUser: "on" | "record" | "off";
};

const NONE: UiAvailability = { showCard: false, askUser: "off" };

export async function uiAvailability(
  tc: { ctx: Context; sessionId: string; agentId: string },
  cfg: Pick<AgentConfig, "interactiveUi" | "soloMode">,
  o: { solo?: boolean } = {},
): Promise<UiAvailability> {
  if (cfg.interactiveUi === false) return NONE;
  if (tc.ctx.apiKeyId) return NONE;
  const row = tc.sessionId
    ? await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } })
    : null;
  const kind = row?.kind ?? "conversation";
  if (kind === "api" || kind === "app") return NONE;
  if (kind === "eval") return { showCard: true, askUser: "record" };
  return { showCard: true, askUser: o.solo || cfg.soloMode === true ? "off" : "on" };
}
