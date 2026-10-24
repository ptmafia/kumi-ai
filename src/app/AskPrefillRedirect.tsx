import { useEffect } from "react";
import { workspaceId } from "@/api";
import { draftKey, loadDraft, saveDraft } from "@/features/conversation/drafts";
import { skipOnboardingLanding } from "@/features/onboarding/useOnboardingLanding";
import type { Route } from "./routes";
import { replaceRoute } from "./useRoute";

/**
 * 带着问题落到首页（#/?ask=<问题>，帮助站「问 Kumi」）：问题放进首页草稿、地址换回 #/（不留历史），首页照常打开，
 * 输入框里就是这句——不自动发送，确认后自己发；第一次进工作空间也不先换到「开始使用 Kumi」（下次打开页面照常）。已有没发出去的草稿时接在后面另起一行（和 composerBus 一样），已经有这句就不重复。
 * ask 已在 routes.ts 的 cleanAsk 里清洗、限长。
 */
export function askLanding(ws: string, r: { ask: string; agentId?: string }, existing: string): { route: Route; draft: { key: string; text: string } } {
  const before = existing.replace(/\s+$/, "");
  const text = !before.trim() ? r.ask : before.includes(r.ask) ? before : `${before}\n${r.ask}`;
  return { route: r.agentId ? { name: "home", agentId: r.agentId } : { name: "home" }, draft: { key: draftKey(ws, "home"), text } };
}

export function AskPrefillRedirect({ ask, agentId }: { ask: string; agentId?: string }) {
  useEffect(() => {
    const key = draftKey(workspaceId, "home");
    const landing = askLanding(workspaceId, { ask, agentId }, loadDraft(key));
    saveDraft(landing.draft.key, landing.draft.text);
    // 第一次进这个工作空间也先停在首页：不然会被换到「开始使用 Kumi」，带来的问题看不到
    skipOnboardingLanding(workspaceId);
    replaceRoute(landing.route);
  }, [ask, agentId]);
  return null;
}
