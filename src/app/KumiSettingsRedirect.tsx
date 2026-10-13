import { useEffect } from "react";
import { replaceRoute } from "./useRoute";
import type { Route } from "./routes";
import { isKumiConfig } from "../../shared/assistant.ts";
import type { AgentConfig, Bootstrap } from "../../shared/types";

/**
 * Kumi 只在「工作空间设置 → Kumi 助手」里配置（一致性审查附录 A-1）：#/agents/<Kumi> 不打开普通 Agent 编辑器，
 * 就地换成「Kumi 助手」（tab=quality 时去质量页签）。不留历史，后退不会回到编辑器。
 */
export function isKumiAgentId(data: Pick<Bootstrap, "assistant" | "resources">, agentId: string): boolean {
  if (data.assistant?.agentId && agentId === data.assistant.agentId) return true;
  return isKumiConfig(data.resources.find((r) => r.kind === "agent" && r.id === agentId)?.data as Partial<AgentConfig> | undefined);
}

export const kumiSettingsRoute = (tab?: string): Route => (tab === "quality" ? { name: "settings", tab: "assistant", quality: { tab: "overview" } } : { name: "settings", tab: "assistant" });

export function KumiSettingsRedirect({ tab }: { tab?: string }) {
  useEffect(() => {
    replaceRoute(kumiSettingsRoute(tab));
  }, [tab]);
  return null;
}
