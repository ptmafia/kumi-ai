/**
 * Agent 的发布 / 改回草稿（统一规范）。纯函数，node 测试直接加载。
 * 实际行为：草稿只有对它有编辑权限的人（含管理权限与工作空间所有者）能用它开始会话——Agent 默认全员可编辑，编辑者之间能一起调试；
 * 只能查看它的人（查看者、只用不建的成员）只看到、只能用已发布的。首页 / 搜索 / 列表的入口与服务端 POST /sessions 一致。委派给它的子 Agent 调用、已有的会话不受状态影响。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { publishMissing } from "../../../shared/agent-publish.ts";
import { t } from "@/lib/i18n";

export function publishBlockers(agent: Pick<Resource<AgentConfig>, "name" | "data">, resources: Resource[], o: { dirty: boolean }): string[] {
  if (o.dirty) return [t("有未保存的更改：先保存再发布")];
  return publishMissing(agent.name, agent.data, new Set(resources.filter((r) => r.kind === "provider").map((r) => r.id))).map((s) => t(s));
}

/** 改回草稿的影响：有几个 Agent 把它当子 Agent（这些委派不受影响，确认框里写明） */
export function unpublishImpact(agent: Pick<Resource, "id">, resources: Resource[]): { parents: number } {
  return { parents: resources.filter((r) => r.kind === "agent" && r.id !== agent.id && ((r.data as AgentConfig)?.subAgentIds ?? []).includes(agent.id)).length };
}

/** 我能不能用它开始会话：已发布的看得到就能；草稿要对它有编辑权限（edit / manage） */
export const canStartWith = (agent: Pick<Resource<AgentConfig>, "data" | "permission">): boolean =>
  agent.data?.status === "ready" || agent.permission === "edit" || agent.permission === "manage";
