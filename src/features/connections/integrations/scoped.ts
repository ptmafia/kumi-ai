/**
 * 「限定使用它的 Agent」（单一主助手设计 §4.4、计划 S1-4）：集成发布后 Kumi 就能用（按发起人的权限），不再有「绑定到 Agent」这一步。
 * 这里只读列出范围里勾了这个集成的专用 Agent（AgentConfig.integrationIds）；Kumi 与内置的 Agent 不列（hiddenIds）。改在 Agent 的设置里。
 */
import type { AgentConfig, Resource } from "../../../../shared/types";

export function scopedAgents(resources: Resource[], integrationId: string, hiddenIds: string[] = []): { id: string; name: string }[] {
  return resources
    .filter((r) => r.kind === "agent" && !hiddenIds.includes(r.id) && (r.data as Partial<AgentConfig> | undefined)?.system !== "kumi")
    .filter((r) => ((r.data as Partial<AgentConfig> | undefined)?.integrationIds ?? []).includes(integrationId))
    .map((r) => ({ id: r.id, name: r.name }));
}
