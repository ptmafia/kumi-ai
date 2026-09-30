import type { Resource } from "../../../shared/types";

const key = (ws: string) => `pi-last-agent:${ws}`;
export function readLastAgent(ws: string): string | null {
  try {
    return localStorage.getItem(key(ws));
  } catch {
    return null;
  }
}
export function writeLastAgent(ws: string, id: string) {
  try {
    localStorage.setItem(key(ws), id);
  } catch {
    // 无痕模式等场景写不进去就算了
  }
}

/** 首页默认选中的 Agent（spec §6）：?agent= 参数 → 上次用过的（按工作空间记）→ 第一个"就绪"的 → 第一个。 */
export function pickAgent(agents: Resource[], opts: { routeAgentId?: string; lastAgentId?: string | null }): Resource | undefined {
  const byId = (id?: string | null) => (id ? agents.find((x) => x.id === id) : undefined);
  return byId(opts.routeAgentId) ?? byId(opts.lastAgentId) ?? agents.find((x) => (x.data as { status?: string })?.status === "ready") ?? agents[0];
}
