/**
 * 打开集成构建助手（走查 K-17）：不先建会话——和首页一样，选中助手、把预填的话放进首页输入框，第一条消息发出时才建会话，
 * 侧栏不再先冒出一个空的「新会话」。首页空状态下显示助手的开场问题。纯函数，node 测试直接加载。
 */
import type { Route } from "@/app/routes";
import { draftKey } from "@/features/conversation/drafts";

export function assistantLanding(workspaceId: string, agentId: string, prefill?: string): { route: Route; draft: { key: string; text: string } | null } {
  return { route: { name: "home", agentId }, draft: prefill ? { key: draftKey(workspaceId, "home"), text: prefill } : null };
}

/**
 * 内置助手第一次用时才建：建好后请外壳重新拉一次 bootstrap，首页才认得这个 Agent（HomePage 等它出现在列表里再选上）。
 * 事件名与 src/app/AccountDialog.tsx 的 REFRESH_EVENT 相同（useBootstrap 监听）。
 */
export const refreshAgentList = () => window.dispatchEvent(new Event("kumi:refresh-bootstrap"));
