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
