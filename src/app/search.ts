import type { Bootstrap, Resource, Session } from "../../shared/types";

export type SearchResult = { sessions: Session[]; agents: Resource[] };

/** 全局搜索（spec §5.2）：纯前端，数据来自 bootstrap。 */
export function searchEverything(
  data: Pick<Bootstrap, "sessions" | "resources">,
  query: string,
): SearchResult {
  const q = query.trim().toLowerCase();
  const agents = data.resources.filter((r) => r.kind === "agent");
  if (!q)
    return {
      sessions: data.sessions.filter((s) => !s.archived).slice(0, 5),
      agents: agents.slice(0, 6),
    };
  const sessions = data.sessions
    .filter((s) => s.name.toLowerCase().includes(q))
    .sort((a, b) => a.archived - b.archived || b.updatedAt - a.updatedAt)
    .slice(0, 8);
  const matchedAgents = agents
    .filter((a) => `${a.name} ${(a.data as any)?.description ?? ""}`.toLowerCase().includes(q))
    .slice(0, 6);
  return { sessions, agents: matchedAgents };
}

/** ⌘K / Ctrl+K 打开搜索：两种都认（Mac 上习惯 ⌘，其他系统 Ctrl）；带 Shift / Alt 的组合留给浏览器与输入法 */
export type ShortcutEvent = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean };
/** 焦点在可输入的地方（输入框、文本框、下拉、可编辑区域）时不抢：那里的 ⌘K 可能是编辑器自己的快捷键（插入链接等） */
export type ShortcutTarget = { tagName?: string; isContentEditable?: boolean } | null;
export function isSearchShortcut(e: ShortcutEvent, target: ShortcutTarget): boolean {
  if (e.isComposing || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return false;
  if (!target) return true;
  return !target.isContentEditable && !/^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName ?? "");
}
/** 快捷键的写法：给 aria-keyshortcuts 与按钮上的提示用；Mac 写 ⌘K，其他系统写 Ctrl K */
export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
export const searchShortcut = (mac = isMacPlatform()) => (mac ? { aria: "Meta+K", hint: "⌘K" } : { aria: "Control+K", hint: "Ctrl K" });
