/**
 * 本体页「去问问题」「让 Kumi 完善」与「可以这样问」的落点（单一主助手设计 §4.4，计划 S1-4）：回首页（首页直接和 Kumi 说话），
 * 把问题 / 意图放进首页输入框；第一条消息发出时才建会话（不先在侧栏冒出空会话）。不点名 Agent：发布后的本体 Kumi 都能用。
 * 纯函数部分（kumiLanding）node 测试直接加载。
 */
import { workspaceId } from "@/api";
import type { Route } from "@/app/routes";
import { go } from "@/app/useRoute";
import { draftKey, saveDraft } from "@/features/conversation/drafts";

export function kumiLanding(ws: string, text: string): { route: Route; draft: { key: string; text: string } | null } {
  const v = text.trim();
  return { route: { name: "home" }, draft: v ? { key: draftKey(ws, "home"), text: v } : null };
}

/** 打开 Kumi 新会话，输入框里填好 text */
export function askKumi(text: string): void {
  const landing = kumiLanding(workspaceId, text);
  if (landing.draft) saveDraft(landing.draft.key, landing.draft.text);
  go(landing.route);
}
