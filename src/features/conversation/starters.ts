/**
 * 空会话的开场问题（走查 K-17）：会话还没有消息时，把 Agent 的开场问题列出来，点了填进输入框（与首页一致）。
 * 原应用搭建 Agent、原集成搭建 Agent都带开场问题；查看者发不了消息、归档的会话不能发，就不给。纯函数，node 测试直接加载。
 */
import type { AgentConfig, Resource } from "../../../shared/types";

export function emptySessionStarters(agent: Pick<Resource<AgentConfig>, "data"> | undefined, o: { canEdit: boolean; archived: boolean }): string[] {
  if (!agent || !o.canEdit || o.archived) return [];
  return (agent.data?.starters ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 4);
}
