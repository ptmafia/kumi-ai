import type { AgentConfig, Resource } from "../../shared/types";
import { t } from "@/lib/i18n";

/** 模型标签（基线 §2）：演示模式 → "演示模型"；否则依次取 Agent 覆盖的模型名、连接的默认模型、"模型未配置"。 */
export function agentModelLabel(agent: Resource<AgentConfig>, resources: Resource[]): string {
  const d = agent.data ?? ({} as AgentConfig);
  if (d.providerId === "demo") return t("演示模型");
  const provider = resources.find((r) => r.kind === "provider" && r.id === d.providerId);
  return d.model || (provider?.data as { model?: string } | undefined)?.model || t("模型未配置");
}

export function agentCapabilities(agent: Resource<AgentConfig>) {
  const d = (agent.data ?? {}) as Partial<AgentConfig>;
  return { skills: d.skillIds?.length ?? 0, tools: d.toolIds?.length ?? 0, mcps: d.mcpIds?.length ?? 0, integrations: d.integrationIds?.length ?? 0 };
}

export const isDemoAgent = (agent: Resource<AgentConfig>) => agent.data?.providerId === "demo";
