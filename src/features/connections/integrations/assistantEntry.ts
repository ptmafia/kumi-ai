/**
 * 打开集成构建助手（走查 K-17）：不先建会话——和首页一样，选中助手、把预填的话放进首页输入框，第一条消息发出时才建会话，
 * 侧栏不再先冒出一个空的「新会话」。首页空状态下显示助手的开场问题。纯函数，node 测试直接加载。
 */
import type { Route } from "@/app/routes";
import { draftKey } from "@/features/conversation/drafts";

export function assistantLanding(workspaceId: string, agentId: string, prefill?: string): { route: Route; draft: { key: string; text: string } | null } {
  return { route: { name: "home", agentId }, draft: prefill ? { key: draftKey(workspaceId, "home"), text: prefill } : null };
}
