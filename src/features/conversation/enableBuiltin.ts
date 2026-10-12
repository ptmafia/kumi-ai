/**
 * 输入框 `/` 里没开启的内置技能的「去开启」：首页与会话页同一份。
 * - 要改 Agent 开关（允许创建技能 / 允许创建系统集成 / 沙箱工具 / 交互卡片）：有这个 Agent 编辑权限的人 → Agent 编辑页「能力」；
 * - 要开应用发布：工作空间所有者 → 设置「应用发布」；执行服务由平台开通，工作空间改不了，不给按钮（原因里写联系平台管理员）；
 * 其余人只看原因，不给按钮。
 */
import type { AgentConfig, Bootstrap, Resource } from "../../../shared/types";
import type { BuiltinEnv } from "../../../shared/builtin-skills.ts";
import type { Route } from "@/app/routes";
import { canEdit, isOwner } from "@/app/permissions";
import type { SlashCommand } from "./slash";

/** 能不能改这个 Agent 的配置：工作空间编辑者以上，且对它有编辑权限（与确认方式、编辑页同一条规则） */
export const canEditAgent = (role: Bootstrap["workspace"]["role"], agent: Resource<AgentConfig> | undefined): boolean =>
  canEdit(role) && !!agent && (agent.permission === undefined || agent.permission === "edit" || agent.permission === "manage");

/** 「去开启 / 去设置」要去的地方；没有权限时 undefined（只显示原因） */
export function enableRouteFor(c: SlashCommand, o: { agent: Resource<AgentConfig> | undefined; role: Bootstrap["workspace"]["role"]; env: BuiltinEnv }): Route | undefined {
  if (!c.lock || !o.agent) return undefined;
  if (c.lock.need === "workspace") return isOwner(o.role) && o.env.sandbox ? { name: "settings", tab: "publish" } : undefined;
  return canEditAgent(o.role, o.agent) ? { name: "agent", agentId: o.agent.id, tab: "capabilities" } : undefined;
}
