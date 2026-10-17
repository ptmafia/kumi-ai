import type { AgentConfig, Resource } from "../../shared/types";
import { t } from "@/lib/i18n";

/**
 * 模型标签（基线 §2）：演示模式 → "演示模型"；否则写模型连接的名称（人话，不写服务商给的模型名——乔布斯评审 P0-2「界面不露供应商名」），
 * 连接不在了写"模型未配置"。Kumi 返回空串：它用哪条连接按「Kumi 助手」设置与工作空间默认现算，行上的 providerId 不算数。
 */
export function agentModelLabel(agent: Resource<AgentConfig>, resources: Resource[]): string {
  const d = agent.data ?? ({} as AgentConfig);
  if (d.system === "kumi") return "";
  if (d.providerId === "demo") return t("演示模型");
  const provider = resources.find((r) => r.kind === "provider" && r.id === d.providerId);
  return provider?.name || t("模型未配置");
}

export function agentCapabilities(agent: Resource<AgentConfig>) {
  const d = (agent.data ?? {}) as Partial<AgentConfig>;
  return { skills: d.skillIds?.length ?? 0, tools: d.toolIds?.length ?? 0, mcps: d.mcpIds?.length ?? 0, integrations: d.integrationIds?.length ?? 0, ontologies: d.ontology?.ids?.length ?? 0 };
}

type OntologySummaryData = { layer?: "core" | "scenario"; v?: number };
/**
 * 会话页头小卡片里的一行「本体：大促复盘 v3 · 公共本体 v7 · 实时查询」：绑定的本体（场景在前）与版本；只绑了场景时补上它依赖的公共本体；
 * 没发布的写「未发布」（运行时不提供）。没有绑定返回 null。资源表里是本体摘要（server/resource-summary.ts）。
 */
export function agentOntologyLine(agent: Resource<AgentConfig>, resources: Resource[]): string | null {
  const ids = agent.data?.ontology?.ids ?? [];
  if (!ids.length) return null;
  const all = resources.filter((r) => r.kind === "ontology");
  const bound = ids.map((id) => all.find((r) => r.id === id)).filter((r): r is Resource => !!r);
  if (!bound.length) return null;
  const label = (r: Resource) => {
    const v = (r.data as OntologySummaryData | undefined)?.v ?? 0;
    return v ? `${r.name} v${v}` : t("{name}（未发布）", { name: r.name });
  };
  const layer = (r: Resource) => (r.data as OntologySummaryData | undefined)?.layer;
  const parts = [...bound.filter((r) => layer(r) === "scenario"), ...bound.filter((r) => layer(r) !== "scenario")].map(label);
  const core = all.find((r) => layer(r) === "core");
  if (core && !bound.includes(core) && ((core.data as OntologySummaryData | undefined)?.v ?? 0) > 0) parts.push(label(core));
  return t("本体：{list}", { list: [...parts, t("实时查询")].join(" · ") });
}

export const isDemoAgent = (agent: Resource<AgentConfig>) => agent.data?.providerId === "demo";
